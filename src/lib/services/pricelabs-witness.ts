import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "../audit/log";
import { userActor, type AuditType } from "../audit/types";
import { todayISO, type ISODate } from "../dates";
import { euro } from "../format";
import { checkPreconditions } from "../integrations/pricelabs-preconditions";
import { priceLabsWriterFor, pricelabsWriteEnabled } from "../integrations/pricelabs-write";
import type { RemoteOverride } from "../integrations/pricelabs-write-port";
import { chooseWitnessDate, completeSteps, noWitnessDateMessage, WITNESS_REASON, WITNESS_STEP_LABEL, WITNESS_BLOCKED_ROLLBACK_HINT, WITNESS_STUCK_MS, witnessBlock, witnessDates, witnessParameters, witnessPlan, witnessVerdict, type WitnessStatus, type WitnessStep } from "../integrations/pricelabs-witness";
import { can, denyMessage, PERMISSION_LABEL, ROLE_LABEL, type Role } from "../rbac";
import { flagFor } from "./flags";
import { raiseAlert } from "./execution-alerts";
import { readRemoteState, rollbackPriceLabsWrite, sendPriceLabsWrite, targetOf, WriteError, writesOfWitness, type PreparedWrite, type RemoteState, type Target } from "./pricelabs-write";

/**
 * Écriture témoin (épic 9) : un prix daté ÉGAL au prix déjà envoyé à SuperHote (`user_price`, dernier prix synchronisé) pour la date, posé sur une date lointaine et libre, relu, puis retiré. Elle prouve, sans effet commercial,
 * que toute la chaîne d'écriture fonctionne sur un vrai compte avant d'ouvrir le verrou pour de vrai.
 *
 * Elle emprunte EXACTEMENT le chemin des vraies écritures : mêmes garde-fous (verrou d'environnement, coupe-circuit, drapeau, droit d'exécuter, logement réel), mêmes préconditions
 * (US-091), même journal `external_writes` (idempotence par clé `<témoin>:APPLY`, instantanés avant/après et empreintes, reçu : US-090/092), même retour arrière (US-093).
 * Tout est « échouer fermé » : si la lecture préalable échoue, aucun appel d'écriture n'est fait ; si l'écriture n'est pas confirmée par la relecture, le témoin n'est pas vérifié.
 * Un seul témoin à la fois par logement (index unique de la base). Aucune clé API dans la ligne, le journal ni l'audit.
 */
const { writeWitnesses, properties, calendarDays, reservationNights, integrations } = schema;
export type Witness = typeof writeWitnesses.$inferSelect;
type Actor = { id: string; name: string; tenantId: string; role: Role };
type Prop = typeof properties.$inferSelect;

/** Refus ou échec lisible, affiché tel quel. `kind` : de quel ordre est le refus. */
export class WitnessError extends Error { constructor(message: string, readonly kind: "FORBIDDEN" | "REFUSED" | "CONFLICT" | "NOT_FOUND" | "VALIDATION" = "REFUSED") { super(message); } }

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Paris" });
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

async function loadProperty(tenantId: string, propertyId: string): Promise<Prop> {
  const [p] = await db.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  if (!p) throw new WitnessError("Logement introuvable.", "NOT_FOUND");
  return p;
}

/** Coupe-circuit, drapeau et verrou lus À CHAQUE appel : c'est ce qu'on rappelle juste avant chaque envoi. */
async function currentBlock(tenantId: string, p: Prop): Promise<string | null> {
  const [ig] = await db.select().from(integrations).where(and(eq(integrations.tenantId, tenantId), eq(integrations.provider, "pricelabs")));
  return witnessBlock({ isDemo: p.isDemo, killSwitch: !!ig?.killSwitch, flagOff: (await flagFor(tenantId, "write.api", { propertyId: p.id, provider: "pricelabs" })).reason });
}

/** Droit d'exécuter une écriture PriceLabs (`action.execute.api`) : un refus est consigné au journal d'audit (famille « Accès ») puis levé. */
async function requireExecute(actor: Actor, propertyId: string) {
  if (can(actor.role, "action.execute.api")) return;
  try { await recordAudit(db, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "access.denied", entity: "Property", entityId: propertyId.slice(0, 64), summary: `${actor.name} (${ROLE_LABEL[actor.role]}) : tentative refusée — ${PERMISSION_LABEL["action.execute.api"]}.`, payload: { permission: "action.execute.api", role: actor.role } }); }
  catch (e) { console.error("[rbac] refus non consigné", (e as Error).message); }
  throw new WitnessError(denyMessage(actor.role, "action.execute.api"), "FORBIDDEN");
}

const AUDIT_OF: Record<WitnessStatus, AuditType> = { RUNNING: "witness.started", VERIFIED: "witness.verified", REVERT_FAILED: "witness.failed", FAILED: "witness.failed", REFUSED: "witness.refused", INTERRUPTED: "witness.failed" };
const SUMMARY_OF: Record<WitnessStatus, string> = {
  RUNNING: "lancée", VERIFIED: "vérifiée : prix daté écrit, relu, retiré et relu", REVERT_FAILED: "écrite mais NON retirée : le prix daté est à supprimer dans PriceLabs",
  FAILED: "en échec", REFUSED: "refusée : rien n'a été écrit", INTERRUPTED: "interrompue",
};

/** Ce qui est consigné à l'audit (append-only) : reçus et empreintes, jamais de clé. Les empreintes de l'écran se comparent à celles de l'audit. */
function auditPayload(w: { id: string; witnessDate: string | null; priceCents: number | null; adapter: string | null }, steps: WitnessStep[]) {
  const s = (id: string) => steps.find((x) => x.id === id);
  return {
    witnessId: w.id, date: w.witnessDate, priceCents: w.priceCents, adapter: w.adapter,
    applyReceipt: s("WRITE")?.receipt?.[0] ?? null, rollbackReceipt: s("ROLLBACK")?.receipt ?? null,
    beforeHash: s("WRITE")?.beforeHash ?? null, afterHash: s("READBACK")?.afterHash ?? null, rollbackAfterHash: s("ROLLBACK")?.afterHash ?? null,
    writeIds: [...(s("WRITE")?.writeIds ?? []), ...(s("ROLLBACK")?.writeIds ?? [])],
    steps: steps.map((x) => ({ id: x.id, status: x.status, at: x.at })),
  };
}

/** Témoin resté « en cours » depuis trop longtemps : le processus s'est arrêté. Il ne bloque plus les suivants. */
async function releaseStale(tenantId: string, propertyId: string) {
  await db.update(writeWitnesses).set({ status: "INTERRUPTED", finishedAt: new Date(), updatedAt: new Date(), error: "Le témoin est resté « en cours » sans réponse : le serveur s'est probablement arrêté. Vérifiez dans PriceLabs qu'aucun prix daté de NuitSignal ne reste sur la date choisie." })
    .where(and(eq(writeWitnesses.tenantId, tenantId), eq(writeWitnesses.propertyId, propertyId), eq(writeWitnesses.status, "RUNNING"), lt(writeWitnesses.updatedAt, new Date(Date.now() - WITNESS_STUCK_MS))));
}

/**
 * Lance l'écriture témoin d'un logement. `confirmed` : la personne a confirmé dans la fenêtre de confirmation (sans cela : refus, rien n'est lu ni écrit).
 * Rend la ligne finale du témoin ; une erreur `WitnessError` est un refus AVANT tout appel (droit, verrou, coupe-circuit, drapeau, démonstration, confirmation, témoin déjà en cours).
 */
export async function startWitness(actor: Actor, propertyId: string, opts: { confirmed: boolean }): Promise<Witness> {
  const p = await loadProperty(actor.tenantId, propertyId);
  await requireExecute(actor, p.id);
  const refuse = async (message: string, kind: WitnessError["kind"] = "REFUSED"): Promise<never> => {
    await recordAudit(db, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "witness.refused", entity: "Property", entityId: p.id, summary: `Écriture témoin refusée pour « ${p.name} » : ${clip(message, 300)}`, payload: { reason: clip(message, 500) } }).catch(() => {}); // la consignation ne masque pas le refus lisible
    throw new WitnessError(message, kind);
  };
  const blocked = await currentBlock(actor.tenantId, p);
  if (blocked) return refuse(blocked);
  let target: Target;
  try { target = targetOf(p); } catch (e) { return refuse(e instanceof WriteError ? e.message : "Écriture impossible sur ce logement."); }
  if (!opts.confirmed) throw new WitnessError("Confirmation explicite requise : relisez la fenêtre de confirmation puis confirmez le lancement. Rien n'a été lu ni écrit.", "VALIDATION");

  // un seul témoin à la fois par logement : la base refuse un second « en cours »
  await releaseStale(actor.tenantId, p.id);
  const id = newId("wit");
  const [row] = await db.insert(writeWitnesses).values({ id, tenantId: actor.tenantId, propertyId: p.id, status: "RUNNING", listingId: target.listingId, keyHint: p.pricelabs?.keyHint ?? null, startedBy: actor.id }).onConflictDoNothing().returning();
  if (!row) throw new WitnessError("Un témoin est déjà en cours pour ce logement : attendez sa fin (quelques secondes) avant d'en lancer un autre.", "CONFLICT");
  await recordAudit(db, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "witness.started", entity: "Property", entityId: p.id, summary: `Écriture témoin lancée pour « ${p.name} » par ${actor.name}.`, payload: { witnessId: id } }).catch(() => {});
  return runWitness(actor, p, target, id);
}

/** Les étapes sont conservées au fil de l'eau : un arrêt brutal laisse voir où l'on en était (et la mise à jour sert de battement de cœur). */
async function saveSteps(id: string, steps: WitnessStep[], patch: Partial<typeof writeWitnesses.$inferInsert> = {}) {
  try { await db.update(writeWitnesses).set({ steps, updatedAt: new Date(), ...patch }).where(eq(writeWitnesses.id, id)); } catch (e) { console.error("[témoin] étape non consignée", (e as Error).message); }
}

/**
 * Clôture la ligne du témoin : ne met à jour que s'il est encore « en cours » ou « interrompu ». Un statut terminal (vérifié, échec, refusé, retrait en échec) n'est jamais écrasé,
 * par exemple par un témoin déclaré interrompu puis terminé par le processus d'origine, ou par un retrait relancé en parallèle. Rend la ligne mise à jour, ou null si elle était déjà terminale.
 */
export async function settleWitnessRow(tx: Pick<typeof db, "update">, id: string, set: Partial<typeof writeWitnesses.$inferInsert>): Promise<Witness | null> {
  const [r] = await tx.update(writeWitnesses).set(set).where(and(eq(writeWitnesses.id, id), inArray(writeWitnesses.status, ["RUNNING", "INTERRUPTED"]))).returning();
  return r ?? null;
}

async function runWitness(actor: Actor, p: Prop, target: Target, id: string): Promise<Witness> {
  const steps: WitnessStep[] = [];
  const meta: { date: ISODate | null; priceCents: number | null; adapter: string | null } = { date: null, priceCents: null, adapter: null };
  const push = async (s: WitnessStep, patch: Partial<typeof writeWitnesses.$inferInsert> = {}) => { steps.push(s); await saveSteps(id, steps, patch); };
  const blk: { msg: string | null } = { msg: null }; // dernier refus du coupe-circuit, du drapeau ou du verrou levé juste avant un envoi
  const recheck = async () => { const again = await currentBlock(actor.tenantId, p); if (again) { blk.msg = again; throw new WriteError(again); } };
  const heartbeat = () => saveSteps(id, steps); // la mise à jour de la ligne sert de battement (ne lève jamais)
  const finish = async (error: string | null = null): Promise<Witness> => {
    const done = completeSteps(steps), status = witnessVerdict(done) as WitnessStatus, now = new Date();
    const failed = done.find((s) => s.status === "FAILED");
    const w = await db.transaction(async (tx) => {
      const r = await settleWitnessRow(tx, id, { status, steps: done, finishedAt: now, updatedAt: now, ...(status === "VERIFIED" ? { verifiedAt: now } : {}), error: status === "VERIFIED" ? null : clip(error ?? failed?.detail ?? "Écriture témoin non vérifiée.", 1000), witnessDate: meta.date, priceCents: meta.priceCents, adapter: meta.adapter });
      if (r) await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: AUDIT_OF[status], entity: "Property", entityId: p.id, summary: `Écriture témoin ${SUMMARY_OF[status]} (« ${p.name} »${meta.date ? `, ${meta.date}` : ""}).`, payload: auditPayload({ id, witnessDate: meta.date, priceCents: meta.priceCents, adapter: meta.adapter }, done) });
      return r;
    });
    // statut déjà terminal : on rend la ligne telle qu'elle est, sans audit ni alerte
    if (!w) return (await db.select().from(writeWitnesses).where(eq(writeWitnesses.id, id)))[0];
    if (status === "REVERT_FAILED") await raiseAlert({ tenantId: actor.tenantId, propertyId: p.id, writeId: id, kind: "ROLLBACK_FAILED", dedupeKey: `WITNESS:${id}`, title: `Écriture témoin : le prix daté du ${meta.date} n'a pas pu être retiré`, detail: `${failed?.detail ?? "Retrait impossible."} Le prix daté est égal au prix envoyé à SuperHote (ce qui part vers SuperHote ne change pas), mais il fige la date : supprimez-le dans PriceLabs ou relancez le retrait depuis la fiche du logement.` });
    return w;
  };

  // 1. PRÉCONDITION : relire l'état réel (US-091). Une lecture qui échoue arrête tout : aucun appel d'écriture n'est tenté.
  let before: RemoteState;
  try { before = await readRemoteState(target, witnessDates(todayISO()), undefined, "write"); }
  catch (e) {
    const m = e instanceof WriteError ? e.message : "Lecture de l'état PriceLabs impossible.";
    await push({ id: "PRECONDITION", label: WITNESS_STEP_LABEL.PRECONDITION, status: "FAILED", at: new Date().toISOString(), detail: `${m} Aucun appel d'écriture n'a été fait.` });
    return finish();
  }
  const dates = witnessDates(todayISO());
  const [localRows, nights] = await Promise.all([
    db.select({ date: calendarDays.date, state: calendarDays.state }).from(calendarDays).where(and(eq(calendarDays.propertyId, p.id), inArray(calendarDays.date, dates))),
    db.select({ night: reservationNights.night }).from(reservationNights).where(and(eq(reservationNights.propertyId, p.id), inArray(reservationNights.night, dates))),
  ]);
  const { chosen, verdicts } = chooseWitnessDate({ today: todayISO(), local: Object.fromEntries(localRows.map((r) => [r.date, { state: r.state }])), reservedNights: nights.map((n) => n.night), remotePrices: before.prices, sentPrices: before.sentPrices, remoteOverrides: before.overrides, limits: { minCents: before.limits.minCents, maxCents: before.limits.maxCents } });
  const readAt = before.readAt;
  if (!chosen) {
    await push({ id: "PRECONDITION", label: WITNESS_STEP_LABEL.PRECONDITION, status: "FAILED", at: readAt, detail: noWitnessDateMessage(verdicts) });
    return finish();
  }
  meta.date = chosen.date; meta.priceCents = chosen.priceCents;
  const plan = witnessPlan(chosen.date, chosen.priceCents);
  const problems = checkPreconditions({ plan, type: "PRICE_OVERRIDE", parameters: witnessParameters(chosen.date, chosen.priceCents), remote: { limits: before.limits, pushEnabled: before.pushEnabled, prices: before.prices, overrides: before.overrides }, local: { prices: {}, baseCents: p.strategy?.basePriceCents ?? null, minCents: p.strategy?.minPriceCents ?? null } });
  if (problems.length) {
    await push({ id: "PRECONDITION", label: WITNESS_STEP_LABEL.PRECONDITION, status: "FAILED", at: readAt, detail: `Précondition non remplie, rien n'est écrit : ${problems.join(" ; ")}.` }, { witnessDate: chosen.date, priceCents: chosen.priceCents });
    return finish();
  }
  await push({ id: "PRECONDITION", label: WITNESS_STEP_LABEL.PRECONDITION, status: "OK", at: readAt, detail: `Relu à ${hhmm(readAt)} : le ${chosen.date} est libre (ni réservation, ni blocage), absent de tout prix daté, dans la grille relue. Source du prix écrit : prix envoyé à SuperHote (user_price, dernier prix synchronisé) ${euro(chosen.priceCents, true)}${chosen.recommendedCents !== null ? `, à titre d'information le prix recommandé est ${euro(chosen.recommendedCents, true)}` : ""}. Prix daté à écrire : ${euro(chosen.priceCents, true)}, soit exactement le prix déjà envoyé à SuperHote : ce qui part vers SuperHote ne change pas.` }, { witnessDate: chosen.date, priceCents: chosen.priceCents });

  // 2-3. ÉCRITURE puis RELECTURE : le chemin des vraies écritures (journal d'abord, clé d'idempotence, instantanés et empreintes, reçu, relecture comparée)
  const prepared: PreparedWrite = { actionId: null, witnessId: id, tenantId: actor.tenantId, propertyId: p.id, target, plan, before };
  let wrote = false, writeError: string | null = null;
  try {
    // juste avant l'écriture : verrous relus, puis les prix datés de la seule date choisie (un prix daté posé depuis la précondition fait refuser l'écriture : rien n'est envoyé)
    const recheckWrite = async () => {
      await recheck();
      let found: RemoteOverride[];
      try { found = await priceLabsWriterFor(target.apiKey).getOverrides(target.listingId, target.pms, chosen.date, chosen.date, "write"); }
      catch (e) { throw new WriteError(`Prix datés du ${chosen.date} illisibles juste avant l'écriture : ${e instanceof Error ? e.message : "erreur technique"}. Rien n'est écrit.`); }
      if (found.some((o) => o.date === chosen.date)) throw new WriteError(`Un prix daté existe désormais sur le ${chosen.date} chez PriceLabs : l'écriture témoin est refusée pour ne pas y toucher. Rien n'est écrit.`);
    };
    const out = await sendPriceLabsWrite(prepared, { reason: WITNESS_REASON, recheck: recheckWrite, heartbeat });
    wrote = true; meta.adapter = out.adapter;
    const apply = (await writesOfWitness(actor.tenantId, id)).find((r) => r.phase === "APPLY");
    const rc = out.receipt;
    await push({ id: "WRITE", label: WITNESS_STEP_LABEL.WRITE, status: "OK", at: rc.sentAt, detail: `${rc.method} ${rc.endpoint} → ${rc.status} : prix daté du ${chosen.date} à ${euro(chosen.priceCents, true)} (prix envoyé à SuperHote, user_price).`, receipt: [{ method: rc.method, endpoint: rc.endpoint, status: rc.status, sentAt: rc.sentAt, requestHash: rc.requestHash }], beforeHash: out.beforeHash, writeIds: [out.writeId] });
    const o = out.after.overrides.find((x) => x.date === chosen.date);
    await push({ id: "READBACK", label: WITNESS_STEP_LABEL.READBACK, status: "OK", at: out.after.readAt, detail: `Relu à ${hhmm(out.after.readAt)} : prix daté du ${chosen.date} = ${o?.priceCents != null ? euro(o.priceCents, true) : "inconnu"}, identique à celui écrit (le prix envoyé à SuperHote, ${euro(chosen.priceCents, true)}) ; état d'avant ${out.beforeHash.slice(0, 12)}…, état d'après ${out.afterHash.slice(0, 12)}….`, afterHash: out.afterHash, beforeHash: out.beforeHash, writeIds: apply ? [apply.id] : [out.writeId] });
  } catch (e) {
    if (!(e instanceof WriteError)) { console.error("[témoin] erreur technique", e instanceof Error ? e.message : e); }
    const we = e instanceof WriteError ? e : new WriteError("Erreur technique pendant l'écriture témoin.");
    writeError = we.message;
    const apply = (await writesOfWitness(actor.tenantId, id).catch(() => [])).find((r) => r.phase === "APPLY");
    if (apply) meta.adapter = apply.adapter;
    if (we.code === "CONFIRM" && apply) {
      // l'écriture est partie (reçu présent) mais la relecture ne la confirme pas : l'écriture est faite, la preuve ne l'est pas
      wrote = true;
      const r = (apply.receipt ?? {}) as Record<string, any>;
      await push({ id: "WRITE", label: WITNESS_STEP_LABEL.WRITE, status: "OK", at: r.sentAt ?? null, detail: `${r.method ?? "POST"} ${r.endpoint ?? ""} → ${r.status ?? "?"} : envoyée.`, receipt: [{ method: r.method, endpoint: r.endpoint, status: r.status, sentAt: r.sentAt, requestHash: r.requestHash }], beforeHash: apply.stateBeforeHash, writeIds: [apply.id] });
      await push({ id: "READBACK", label: WITNESS_STEP_LABEL.READBACK, status: "FAILED", at: new Date().toISOString(), detail: we.message, afterHash: apply.stateAfterHash, beforeHash: apply.stateBeforeHash, writeIds: [apply.id] });
    } else {
      // refus (verrou, coupe-circuit, 4xx de PriceLabs) ou réponse incertaine : l'écriture n'est pas prouvée
      wrote = !!apply && (we.sent || we.code === "SEND") && apply.status === "SENT";
      await push({ id: "WRITE", label: WITNESS_STEP_LABEL.WRITE, status: "FAILED", at: new Date().toISOString(), detail: we.message, beforeHash: apply?.stateBeforeHash ?? null, writeIds: apply ? [apply.id] : undefined });
    }
  }

  // 4. RETOUR ARRIÈRE : retirer le prix daté par le chemin US-093 (suppression, PriceLabs reprend son calcul), relire. Tenté dès qu'une écriture a pu partir.
  if (wrote) {
    try {
      blk.msg = null;
      const rb = await rollbackPriceLabsWrite(p, actor.tenantId, id, { witness: true, recheck, heartbeat });
      const rows = (await writesOfWitness(actor.tenantId, id)).filter((r) => r.phase === "ROLLBACK");
      const receipts = rows.map((r) => r.receipt as Record<string, any> | null).filter((r): r is Record<string, any> => !!r).map((r) => ({ method: r.method, endpoint: r.endpoint, status: r.status, sentAt: r.sentAt, requestHash: r.requestHash }));
      await push({ id: "ROLLBACK", label: WITNESS_STEP_LABEL.ROLLBACK, status: "OK", at: receipts.at(-1)?.sentAt ?? rb.after.readAt, detail: rb.noop ? `Relu à ${hhmm(rb.after.readAt)} : aucun prix daté sur le ${chosen.date}, rien à retirer.` : `${receipts.map((r) => `${r.method} ${r.endpoint} → ${r.status}`).join(" ; ")} : prix daté du ${chosen.date} supprimé ; relu à ${hhmm(rb.after.readAt)} : plus aucun prix daté, PriceLabs a repris son calcul.`, receipt: receipts, beforeHash: rows[0]?.stateBeforeHash ?? null, afterHash: rows.at(-1)?.stateAfterHash ?? null, writeIds: rows.map((r) => r.id) });
    } catch (e) {
      let m = e instanceof WriteError ? e.message : "Erreur technique pendant le retrait du prix daté.";
      if (!(e instanceof WriteError)) console.error("[témoin] retrait", e instanceof Error ? e.message : e);
      if (blk.msg && e instanceof WriteError && e.message.includes(blk.msg)) m = `${m} ${WITNESS_BLOCKED_ROLLBACK_HINT}`; // retrait bloqué par le coupe-circuit ou le verrou : dire quoi faire
      await push({ id: "ROLLBACK", label: WITNESS_STEP_LABEL.ROLLBACK, status: "FAILED", at: new Date().toISOString(), detail: m, writeIds: e instanceof WriteError && e.writeId ? [e.writeId] : undefined });
    }
  }
  return finish(writeError);
}

/**
 * Retrait d'un prix daté témoin resté en place (retrait en échec, témoin interrompu). Mêmes garde-fous que le lancement, même chemin de retour arrière.
 * Si le retrait réussit et que l'écriture avait été confirmée par la relecture, le témoin devient « vérifié ».
 */
export async function retryWitnessRollback(actor: Actor, witnessId: string): Promise<Witness> {
  const [w] = await db.select().from(writeWitnesses).where(and(eq(writeWitnesses.id, witnessId), eq(writeWitnesses.tenantId, actor.tenantId)));
  if (!w) throw new WitnessError("Témoin introuvable.", "NOT_FOUND");
  const p = await loadProperty(actor.tenantId, w.propertyId);
  await requireExecute(actor, p.id);
  if (w.status !== "REVERT_FAILED" && w.status !== "INTERRUPTED") throw new WitnessError("Ce témoin n'a pas de prix daté à retirer.", "CONFLICT");
  const blocked = await currentBlock(actor.tenantId, p);
  if (blocked) throw new WitnessError(blocked);
  const target = (() => { try { return targetOf(p); } catch (e) { throw new WitnessError(e instanceof WriteError ? e.message : "Écriture impossible sur ce logement."); } })();
  if (!(await writesOfWitness(actor.tenantId, w.id)).some((r) => r.phase === "APPLY")) throw new WitnessError("Aucune écriture n'est consignée pour ce témoin : rien à retirer.", "CONFLICT");
  const recheck = async () => { const again = await currentBlock(actor.tenantId, p); if (again) throw new WriteError(again); };
  const steps = ((w.steps ?? []) as WitnessStep[]).filter((s) => s.id !== "ROLLBACK");
  let rb;
  try { rb = await rollbackPriceLabsWrite(p, actor.tenantId, w.id, { witness: true, recheck }); }
  catch (e) {
    const m = e instanceof WriteError ? e.message : "Erreur technique pendant le retrait du prix daté.";
    steps.push({ id: "ROLLBACK", label: WITNESS_STEP_LABEL.ROLLBACK, status: "FAILED", at: new Date().toISOString(), detail: m });
    await saveSteps(w.id, completeSteps(steps), { status: "REVERT_FAILED", error: clip(m, 1000), finishedAt: new Date() });
    throw new WitnessError(m);
  }
  const rows = (await writesOfWitness(actor.tenantId, w.id)).filter((r) => r.phase === "ROLLBACK");
  const receipts = rows.map((r) => r.receipt as Record<string, any> | null).filter((r): r is Record<string, any> => !!r).map((r) => ({ method: r.method, endpoint: r.endpoint, status: r.status, sentAt: r.sentAt, requestHash: r.requestHash }));
  steps.push({ id: "ROLLBACK", label: WITNESS_STEP_LABEL.ROLLBACK, status: "OK", at: receipts.at(-1)?.sentAt ?? rb.after.readAt, detail: rb.noop ? `Relu à ${hhmm(rb.after.readAt)} : aucun prix daté sur la date, rien à retirer.` : `${receipts.map((r) => `${r.method} ${r.endpoint} → ${r.status}`).join(" ; ")} : prix daté supprimé ; relu : plus aucun prix daté.`, receipt: receipts, beforeHash: rows[0]?.stateBeforeHash ?? null, afterHash: rows.at(-1)?.stateAfterHash ?? null, writeIds: rows.map((r) => r.id) });
  const done = completeSteps(steps), status = witnessVerdict(done) as WitnessStatus, now = new Date();
  const [out] = await db.transaction(async (tx) => {
    const r = await tx.update(writeWitnesses).set({ status, steps: done, finishedAt: now, updatedAt: now, error: status === "VERIFIED" ? null : clip("Le prix daté a été retiré, mais l'écriture n'avait pas été confirmée par la relecture : le témoin n'est pas vérifié.", 1000), ...(status === "VERIFIED" ? { verifiedAt: now } : {}) }).where(eq(writeWitnesses.id, w.id)).returning();
    await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: AUDIT_OF[status], entity: "Property", entityId: p.id, summary: `Écriture témoin : prix daté retiré (« ${p.name} »), témoin ${SUMMARY_OF[status]}.`, payload: auditPayload({ id: w.id, witnessDate: w.witnessDate, priceCents: w.priceCents, adapter: w.adapter }, done) });
    return r;
  });
  await db.update(schema.executionAlerts).set({ status: "RESOLVED", resolvedAt: now, resolution: "Le prix daté de l'écriture témoin a été retiré." }).where(and(eq(schema.executionAlerts.tenantId, actor.tenantId), eq(schema.executionAlerts.dedupeKey, `WITNESS:${w.id}`))).catch(() => {});
  return out;
}

/** Les témoins d'un logement (le plus récent d'abord) : le dernier pour la preuve affichée, les suivants pour l'historique. */
export async function witnessesOf(tenantId: string, propertyId: string, limit = 6): Promise<Witness[]> {
  return db.select().from(writeWitnesses).where(and(eq(writeWitnesses.tenantId, tenantId), eq(writeWitnesses.propertyId, propertyId))).orderBy(desc(writeWitnesses.startedAt)).limit(limit);
}

/**
 * Dernière écriture vérifiée sur le compte du propriétaire : seule compte une vérification complète (écrite, relue, retirée) d'un logement RÉEL
 * dont l'annonce et la clé sont toujours celles du témoin (une clé remplacée ou une annonce changée fait perdre la preuve : elle ne valait que pour ce rattachement).
 */
export async function latestVerifiedWitness(tenantId: string): Promise<{ id: string; verifiedAt: Date; propertyId: string; propertyName: string; date: string | null; adapter: string | null } | null> {
  const rows = await db.select({ w: writeWitnesses, name: properties.name, pl: properties.pricelabs, isDemo: properties.isDemo }).from(writeWitnesses).innerJoin(properties, eq(properties.id, writeWitnesses.propertyId))
    .where(and(eq(writeWitnesses.tenantId, tenantId), eq(writeWitnesses.status, "VERIFIED"))).orderBy(desc(writeWitnesses.verifiedAt)).limit(20);
  for (const r of rows) {
    if (r.isDemo || !r.w.verifiedAt) continue;
    if (!r.pl?.listingId || String(r.pl.listingId) !== r.w.listingId || (r.pl.keyHint ?? null) !== r.w.keyHint) continue;
    return { id: r.w.id, verifiedAt: r.w.verifiedAt, propertyId: r.w.propertyId, propertyName: r.name, date: r.w.witnessDate, adapter: r.w.adapter };
  }
  return null;
}

/** Ce que l'écran de la fiche du logement montre : les témoins, la dernière vérification valable pour le rattachement actuel et ce qui empêche (ou non) d'en lancer un. */
export async function witnessView(tenantId: string, p: Prop) {
  const witnesses = await witnessesOf(tenantId, p.id, 10);
  const pl = p.pricelabs;
  const verified = witnesses.find((w) => w.status === "VERIFIED" && !!pl?.listingId && String(pl.listingId) === w.listingId && (pl.keyHint ?? null) === w.keyHint) ?? null;
  return { witnesses, verified, block: await currentBlock(tenantId, p), gateOpen: pricelabsWriteEnabled() };
}
