/**
 * Relevés des plateformes d'un logement (US-054) : import (sans conserver le fichier), comparaison avec les réservations, remboursements
 * aux voyageurs et montants que la source ne transmet pas, confirmés par une personne. L'attestation du rapprochement n'est plus saisie :
 * elle est calculée à chaque lecture.
 */
import { and, eq } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { todayISO } from "@/lib/dates";
import { euro } from "@/lib/format";
import type { Snap } from "@/lib/reservations/nights";
import { coveredByOther, lineBasis, lineStillHolds, sourceBasis, sourceStillEmpty, sourceValues, STATEMENT_SOURCE, statementExternalId, stillReplaces, taxStillValid, type Confirmation, type ConfirmationEffect, type ConfirmationKind, type Replaced } from "@/lib/statements/confirmations";
import { compareStatements, computedState, RECONCILIATION_SOURCE, type Comparison, type StoredStatement } from "@/lib/statements/compare";
import { listingsOf, MAX_STATEMENT_BYTES, STATEMENT_CHANNEL_LABEL, STATEMENT_TOO_LARGE } from "@/lib/statements/labels";
import { isBookingCollection } from "@/lib/statements/match";
import { parseStatement } from "@/lib/statements/parse";
import { StatementError, type StatementChannel, type StatementLine } from "@/lib/statements/types";
import { PortfolioError, type PortfolioActor } from "./portfolio";
import { lockProperty, type IngestTx } from "./reservation-ingest";
import { releaseReplaced, settleTakeovers, snapOf, writeNights } from "./reservations-store";

const { properties, reservations, statementImports, guestRefunds, statementConfirmations, activationValidations: av } = schema;
type Ex = Pick<typeof db, "select">;

export const MAX_STATEMENT_LINES = 5000;

export type RefundView = {
  externalId: string; channel: string; reference: string; amountCents: number; confirmedByName: string; createdAt: string;
  /** Part déduite ; null sans réservation de cet identifiant. */
  appliedCents: number | null; reservationStatus: string | null; grossRoomCents: number | null;
};
export type ConfirmationView = {
  id: string; channel: string; reference: string; kind: ConfirmationKind; taxCents: number; lineAmountCents: number; confirmedByName: string; createdAt: string; effect: ConfirmationEffect;
  /** Sa ligne ne figure pas dans le relevé actuellement importé (export d'une autre période). */
  lineAbsent: boolean;
  /** Fiche « Direct » déclarée être ce même séjour ; `aside` : elle est toujours hors des calculs. Montant en centimes (hébergement et ménage). */
  replaced: { externalId: string; amountCents: number; aside: boolean } | null;
};
export type StatementsView = { statements: StoredStatement[]; comparison: Comparison; refunds: RefundView[]; confirmations: ConfirmationView[] };

const confirmationsOf = (ex: Ex, tenantId: string, propertyId: string) => ex.select().from(statementConfirmations).where(and(eq(statementConfirmations.tenantId, tenantId), eq(statementConfirmations.propertyId, propertyId))).orderBy(statementConfirmations.createdAt);

async function loadStatements(ex: Ex, tenantId: string, propertyId: string): Promise<StoredStatement[]> {
  const rows = await ex.select().from(statementImports).where(and(eq(statementImports.tenantId, tenantId), eq(statementImports.propertyId, propertyId))).orderBy(statementImports.channel);
  return rows.map((r) => ({ channel: r.channel as StatementChannel, lines: r.lines, ignored: r.ignored, asOf: todayISO(r.importedAt), importedByName: r.importedByName, importedAt: r.importedAt.toISOString() }));
}

/** Relevés importés et leur comparaison avec l'état actuel des réservations. */
export async function loadComparison(ex: Ex, tenantId: string, propertyId: string): Promise<{ statements: StoredStatement[]; comparison: Comparison }> {
  const statements = await loadStatements(ex, tenantId, propertyId);
  const [p] = await ex.select({ c: properties.bookingCollection }).from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  const rows = statements.length ? await ex.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId))) : [];
  const confirmations = statements.length ? (await confirmationsOf(ex, tenantId, propertyId)) as Confirmation[] : [];
  return { statements, comparison: compareStatements({ reservations: rows, statements, bookingCollection: isBookingCollection(p?.c) ? p.c : null, confirmations }) };
}

export async function getStatements(tenantId: string, propertyId: string): Promise<StatementsView> {
  const [p] = await db.select({ id: properties.id }).from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
  const [loaded, refunds, applied, confirmed] = await Promise.all([
    loadComparison(db, tenantId, propertyId),
    db.select().from(guestRefunds).where(and(eq(guestRefunds.tenantId, tenantId), eq(guestRefunds.propertyId, propertyId))).orderBy(guestRefunds.createdAt),
    db.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId))),
    confirmationsOf(db, tenantId, propertyId),
  ]);
  const byExt = new Map(applied.map((a) => [a.externalId, a]));
  const confirmations = confirmed.map((c) => { const k = c as Confirmation; const lineAbsent = !loaded.statements.find((x) => x.channel === c.channel)?.lines.some((l) => l.reference === c.reference); return { id: c.id, channel: c.channel, reference: c.reference, kind: k.kind, taxCents: c.taxCents, lineAmountCents: c.lineAmountCents, confirmedByName: c.confirmedByName, createdAt: c.createdAt.toISOString(), effect: k.kind === "ADDED" ? addedEffect(byExt.get(c.externalId)) : effectOf(k, byExt.get(c.externalId)), lineAbsent, replaced: replacedView(k, k.replaced ? byExt.get(k.replaced.externalId) : undefined) }; });
  return { ...loaded, confirmations, refunds: refunds.map((r) => { const a = byExt.get(r.externalId); return { externalId: r.externalId, channel: r.channel, reference: r.reference, amountCents: r.amountCents, appliedCents: a?.refundCents ?? null, reservationStatus: a?.status ?? null, grossRoomCents: a?.grossRoomCents ?? null, confirmedByName: r.confirmedByName, createdAt: r.createdAt.toISOString() }; }) };
}

/** Ce que fait aujourd'hui une confirmation enregistrée. */
function effectOf(c: Confirmation, r: typeof reservations.$inferSelect | undefined): ConfirmationEffect {
  if (!r) return "NO_RESERVATION";
  if (c.kind === "TAX") return taxStillValid(c, r) ? "APPLIED" : "SOURCE_CHANGED";
  if (r.amountsFromStatement) return "APPLIED";
  return sourceStillEmpty(c, r) ? "OVERLAP" : "SOURCE_CHANGED";
}
/** Un ajout n'a de réservation que tant que la source ne dit rien du séjour. */
const addedEffect = (r: typeof reservations.$inferSelect | undefined): ConfirmationEffect => (r ? "APPLIED" : "OVERLAP");

const replacedView = (c: Confirmation, r: typeof reservations.$inferSelect | undefined) =>
  c.replaced ? { externalId: c.replaced.externalId, amountCents: c.replaced.grossRoomCents + (c.replaced.cleaningCents ?? 0), aside: !!r && stillReplaces(c, r) && r.status === "DUPLICATE" } : null;

/** Retire des confirmations : une réservation reprise retrouve les montants de la source, une réservation ajoutée disparaît, une fiche écartée revient. */
async function dropConfirmations(tx: IngestTx, tenantId: string, propertyId: string, gone: (typeof statementConfirmations.$inferSelect)[]) {
  for (const c of gone) {
    await tx.delete(statementConfirmations).where(eq(statementConfirmations.id, c.id));
    const [r] = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId), eq(reservations.externalId, c.externalId)));
    if (r && c.kind === "ADDED" && r.source === STATEMENT_SOURCE) await tx.delete(reservations).where(eq(reservations.id, r.id));
    if (!r || c.kind !== "AMOUNTS") continue;
    let back: Partial<typeof reservations.$inferInsert>;
    if (r.amountsFromStatement) back = sourceValues(c as Confirmation);
    else {
      // reprise suspendue sans chevauchement (même référence ailleurs) : la réservation retrouve le statut de la source
      if (r.status !== "DUPLICATE" || r.grossRoomCents !== 0) continue;
      const all = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
      if (coveredByOther({ ...r, platformRef: null }, all)) continue;
      back = { status: c.sourceStatus };
    }
    await tx.update(reservations).set(back).where(eq(reservations.id, r.id));
    await rewrite(tx, tenantId, propertyId, r.externalId);
  }
  // une fois les montants de la source revenus, les fiches écartées reviennent
  for (const c of gone) await releaseReplaced(tx, tenantId, propertyId, c as Confirmation);
  // des nuits peuvent s'être libérées
  if (gone.length > 0) await settleTakeovers(tx, tenantId, propertyId);
}

/**
 * Une confirmation ne survit ni au retrait de son relevé (`lines` null), ni à un nouvel import qui montre sa ligne changée (dates, montants,
 * annulation, anomalie). Un export qui ne contient pas cette ligne (autre période) ne dit rien d'elle : elle est gardée.
 */
async function pruneConfirmations(tx: IngestTx, tenantId: string, propertyId: string, channel: string, lines: StatementLine[] | null) {
  const all = await confirmationsOf(tx, tenantId, propertyId);
  const changed = (c: Confirmation) => lines === null || lines.some((l) => l.reference === c.reference && !lineStillHolds(c, l));
  const gone = all.filter((c) => c.channel === channel && changed(c as Confirmation));
  await dropConfirmations(tx, tenantId, propertyId, gone);
  return gone.map((c) => ({ reference: c.reference, kind: c.kind, taxCents: c.taxCents, ...(c.replaced ? { replaced: c.replaced } : {}) }));
}

/** Verrou du logement (même ordre que l'ingestion), puis vérifie qu'il est à la personne et n'est pas une démonstration. */
async function owned(tx: IngestTx, u: PortfolioActor, propertyId: string) {
  await lockProperty(tx, propertyId);
  const [p] = await tx.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, u.tenantId))).for("update");
  if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
  if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne se rapproche pas de relevés.");
  return p;
}

/** Trace du rapprochement calculé après un changement fait par une personne ; marque aussi que l'ancienne saisie manuelle ne compte plus. */
async function record(tx: IngestTx, u: PortfolioActor, propertyId: string) {
  const { statements, comparison } = await loadComparison(tx, u.tenantId, propertyId);
  const s = computedState(statements, comparison);
  const payload = { auto: true, status: s.status, sampleSize: s.sampleSize, maxGapPct: s.maxGapPct, gaps: s.computed!.gaps, unknown: s.computed!.unknown, missing: s.computed!.missing, source: statements.length ? RECONCILIATION_SOURCE(s.computed!.channels) : "Aucun relevé importé" };
  await tx.insert(av).values({ id: newId("val"), tenantId: u.tenantId, propertyId, kind: "RECONCILIATION", fingerprint: null, payload, validatedBy: u.id, validatedByName: u.name, note: null, createdAt: new Date() });
  return payload;
}

export type ImportResult = { channel: StatementChannel; lines: number; otherListings: number; /** Confirmations retirées parce que leur ligne a changé. */ confirmationsRemoved: number };

/** Lecture et contrôles d'un relevé, sans rien écrire : refus de fond (fichier illisible, annonces à choisir, trop de lignes). L'écran les affiche aussitôt, avant de confier l'enregistrement à une tâche. */
export function prepareStatement(text: string, listings: string[]) {
  if (!text.trim()) throw new PortfolioError("INVALID", "Choisissez le fichier CSV du relevé.");
  if (text.includes("\u0000")) throw new PortfolioError("INVALID", "Fichier illisible : exportez le relevé au format CSV.");
  if (Buffer.byteLength(text) > MAX_STATEMENT_BYTES) throw new PortfolioError("INVALID", STATEMENT_TOO_LARGE);
  let parsed;
  try { parsed = parseStatement(text); } catch (e) { if (e instanceof StatementError) throw new PortfolioError("INVALID", e.message); throw e; }
  const names = listingsOf(parsed.lines).map((l) => l.name);
  let lines: StatementLine[] = parsed.lines;
  const ignored = { ...parsed.ignored };
  if (names.length > 1) {
    const chosen = new Set(listings.filter((l) => names.includes(l)));
    if (chosen.size === 0) throw new PortfolioError("INVALID", `Ce fichier couvre plusieurs annonces : cochez celle de ce logement (${names.join(" ; ")}).`);
    lines = parsed.lines.filter((l) => l.listing !== null && chosen.has(l.listing));
    const unnamed = parsed.lines.filter((l) => l.listing === null).length, others = parsed.lines.length - lines.length - unnamed;
    if (others > 0) ignored["réservations d'autres annonces"] = others;
    if (unnamed > 0) ignored["réservations sans nom d'annonce"] = unnamed;
  }
  if (lines.length === 0) throw new PortfolioError("INVALID", "Aucune réservation dans ce fichier.");
  if (lines.length > MAX_STATEMENT_LINES) throw new PortfolioError("INVALID", `Plus de ${MAX_STATEMENT_LINES} réservations : exportez une période plus courte.`);
  return { parsed, lines, ignored };
}

/** Lit un relevé et remplace celui du même canal. Un fichier couvrant plusieurs annonces exige de choisir celles du logement. */
export async function importStatement(u: PortfolioActor, propertyId: string, text: string, listings: string[]): Promise<ImportResult> {
  const { parsed, lines, ignored } = prepareStatement(text, listings);
  const label = STATEMENT_CHANNEL_LABEL[parsed.channel];
  const removed = await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const values = { lines, ignored, importedBy: u.id, importedByName: u.name, importedAt: new Date() };
    await tx.insert(statementImports).values({ id: newId("stm"), tenantId: u.tenantId, propertyId: p.id, channel: parsed.channel, ...values })
      .onConflictDoUpdate({ target: [statementImports.propertyId, statementImports.channel], set: values });
    const dropped = await pruneConfirmations(tx, u.tenantId, p.id, parsed.channel, lines);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_imported", entity: "Property", entityId: p.id, summary: `${u.name} importe un relevé ${label} pour ${p.name} (${lines.length} réservations)${dropped.length ? ` ; ${dropped.length} confirmation${dropped.length > 1 ? "s" : ""} retirée${dropped.length > 1 ? "s" : ""}, leur ligne ayant changé` : ""}.`, payload: { channel: parsed.channel, lines: lines.length, ...(dropped.length ? { confirmationsRemoved: dropped } : {}), reconciliation: state } });
    return dropped.length;
  });
  return { channel: parsed.channel, lines: lines.length, otherListings: parsed.lines.length - lines.length, confirmationsRemoved: removed };
}

export async function removeStatement(u: PortfolioActor, propertyId: string, channel: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const gone = await tx.delete(statementImports).where(and(eq(statementImports.tenantId, u.tenantId), eq(statementImports.propertyId, p.id), eq(statementImports.channel, channel))).returning({ channel: statementImports.channel });
    if (gone.length === 0) throw new PortfolioError("NOT_FOUND", "Relevé introuvable.");
    const dropped = await pruneConfirmations(tx, u.tenantId, p.id, channel, null);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_removed", entity: "Property", entityId: p.id, summary: `${u.name} retire le relevé ${STATEMENT_CHANNEL_LABEL[channel as StatementChannel]} de ${p.name}${dropped.length ? ` et ${dropped.length} confirmation${dropped.length > 1 ? "s" : ""} qui en dépendai${dropped.length > 1 ? "ent" : "t"}` : ""}.`, payload: { channel, ...(dropped.length ? { confirmationsRemoved: dropped } : {}), reconciliation: state } });
  });
}

/** Réécrit les nuits d'une réservation après l'ajout ou le retrait de son remboursement. */
async function rewrite(tx: IngestTx, tenantId: string, propertyId: string, externalId: string) {
  const [r] = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId), eq(reservations.externalId, externalId)));
  if (!r) return;
  await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: r.status as Snap["status"] }));
}

/**
 * Confirme un remboursement constaté sur un relevé. Le montant est recalculé ici : s'il diffère de celui que la personne a vu (relevé ou
 * réservations changés entre-temps), rien n'est enregistré. Un écart inférieur à la retenue exige que la personne dise l'avoir vérifié.
 */
export async function confirmRefund(u: PortfolioActor, propertyId: string, channel: string, reference: string, seenAmountCents: number, checked = false): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const { comparison } = await loadComparison(tx, u.tenantId, p.id);
    const row = comparison.rows.find((r) => r.channel === channel && r.reference === reference);
    if (!row || row.refund?.kind !== "TO_CONFIRM" || row.refund.amountCents !== seenAmountCents) throw new PortfolioError("CONFLICT", "Les chiffres ont changé depuis l'affichage : rechargez la page avant de confirmer.");
    if (row.refund.mismatch && !checked) throw new PortfolioError("INVALID", "L'écart est inférieur à la retenue : cochez la case après avoir vérifié qu'il vient bien de ce remboursement.");
    const [r] = await tx.select().from(reservations).where(and(eq(reservations.id, row.id), eq(reservations.tenantId, u.tenantId), eq(reservations.propertyId, p.id)));
    const values = { channel, reference, amountCents: row.refund.amountCents, basisCents: r.grossRoomCents + (r.cleaningCents ?? 0), basisFeesCents: (r.commissionCents ?? 0) + (r.paymentFeeCents ?? 0), confirmedBy: u.id, confirmedByName: u.name, createdAt: new Date() };
    await tx.insert(guestRefunds).values({ id: newId("ref"), tenantId: u.tenantId, propertyId: p.id, externalId: r.externalId, ...values })
      .onConflictDoUpdate({ target: [guestRefunds.propertyId, guestRefunds.externalId], set: values });
    await rewrite(tx, u.tenantId, p.id, r.externalId);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.guest_refund_confirmed", entity: "Property", entityId: p.id, summary: `${u.name} confirme un remboursement de ${euro(values.amountCents, true)} sur la réservation ${reference} de ${p.name}.`, payload: { channel, reference, amountCents: values.amountCents, ...(row.refund.mismatch ? { gapBelowWithheld: true } : {}), reconciliation: state } });
  });
}

export async function removeRefund(u: PortfolioActor, propertyId: string, externalId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const [gone] = await tx.delete(guestRefunds).where(and(eq(guestRefunds.tenantId, u.tenantId), eq(guestRefunds.propertyId, p.id), eq(guestRefunds.externalId, externalId))).returning();
    if (!gone) throw new PortfolioError("NOT_FOUND", "Remboursement introuvable.");
    await rewrite(tx, u.tenantId, p.id, externalId);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.guest_refund_removed", entity: "Property", entityId: p.id, summary: `${u.name} retire le remboursement de ${euro(gone.amountCents, true)} sur la réservation ${gone.reference} de ${p.name}.`, payload: { channel: gone.channel, reference: gone.reference, amountCents: gone.amountCents, reconciliation: state } });
  });
}

/** La ligne et sa réservation telles qu'elles sont maintenant, pour une confirmation. */
async function offered(tx: IngestTx, tenantId: string, propertyId: string, channel: string, reference: string) {
  const { statements, comparison } = await loadComparison(tx, tenantId, propertyId);
  const row = comparison.rows.find((r) => r.channel === channel && r.reference === reference);
  const line = statements.find((x) => x.channel === channel)?.lines.find((l) => l.reference === reference);
  if (!row?.offer || row.offer.kind === "BLOCKED" || !line) return null;
  // aucune réservation pour un séjour à ajouter
  const [r] = await tx.select().from(reservations).where(and(eq(reservations.id, row.id), eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  return { offer: row.offer, line, r };
}

/** Ce que la source dit d'un séjour qu'elle ne transmet pas. */
const NOT_TRANSMITTED = { sourceStatus: "ABSENT", sourceGrossRoomCents: 0, sourceCleaningCents: null, sourceCommissionCents: null, sourcePaymentFeeCents: null, sourceCityTaxCents: null };
const STALE = "Les chiffres ont changé depuis l'affichage : rechargez la page avant de confirmer.";
const UNCHECKED = "Cochez la case après avoir vérifié la réservation sur la plateforme.";

/** Enregistre (ou remplace, à nature égale) la confirmation d'une réservation, avec la ligne et les montants de la source tels qu'ils ont été vus. */
async function saveConfirmation(tx: IngestTx, u: PortfolioActor, propertyId: string, kind: ConfirmationKind, taxCents: number, line: StatementLine, r: typeof reservations.$inferSelect | undefined, replaced: Replaced | null = null) {
  const values = {
    kind, taxCents, ...lineBasis({ ...line, checkIn: line.checkIn!, checkOut: line.checkOut!, amountCents: line.amountCents! }), ...(r ? sourceBasis(r) : NOT_TRANSMITTED),
    replaced, confirmedBy: u.id, confirmedByName: u.name, createdAt: new Date(),
  };
  await tx.insert(statementConfirmations).values({ id: newId("cnf"), tenantId: u.tenantId, propertyId, externalId: r ? r.externalId : statementExternalId(line.channel, line.reference), ...values })
    // une confirmation refaite ne perd pas le lien avec la fiche déjà déclarée : sans lui, celle-ci ne reviendrait plus au retrait
    .onConflictDoUpdate({ target: [statementConfirmations.propertyId, statementConfirmations.externalId, statementConfirmations.kind], set: replaced ? values : { ...values, replaced: undefined } });
}

/**
 * Confirme que la différence entre le montant du relevé et celui de la source est la taxe de séjour. Elle n'est retirée que du côté du relevé,
 * pour la comparaison : le revenu ne change pas. Le montant est recalculé ici et doit être celui que la personne a vu.
 */
export async function confirmTax(u: PortfolioActor, propertyId: string, channel: string, reference: string, seenTaxCents: number, checked: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const found = await offered(tx, u.tenantId, p.id, channel, reference);
    if (!found?.r || found.offer.kind !== "TAX" || found.offer.taxCents !== seenTaxCents) throw new PortfolioError("CONFLICT", STALE);
    if (!checked) throw new PortfolioError("INVALID", UNCHECKED);
    await saveConfirmation(tx, u, p.id, "TAX", seenTaxCents, found.line, found.r);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.booking_tax_confirmed", entity: "Property", entityId: p.id, summary: `${u.name} confirme ${euro(seenTaxCents, true)} de taxe de séjour d'après le relevé sur la réservation ${reference} de ${p.name}.`, payload: { channel, reference, taxCents: seenTaxCents, reconciliation: state } });
  });
}

/**
 * Reprend du relevé les montants d'une réservation que la source donne à 0 €, ou ajoute celle qu'elle ne transmet pas du tout : la personne
 * saisit la taxe de séjour (imposée si le relevé la détaille), le reste du montant devient l'hébergement, la commission et les frais sont ceux
 * du relevé. La réservation sort de l'échantillon. Un séjour qu'une fiche « Direct » occupe aux mêmes dates ne s'ajoute que si la personne a vu
 * cette fiche (`replacing`) et dit qu'il s'agit du même séjour : elle sort alors des calculs.
 */
export async function confirmStatementAmounts(u: PortfolioActor, propertyId: string, channel: string, reference: string, taxCents: number, seenAmountCents: number, checked: boolean, replacing: { externalId: string; amountCents: number; sameStay: boolean } | null = null): Promise<{ added: boolean; replaced: boolean }> {
  return db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const found = await offered(tx, u.tenantId, p.id, channel, reference);
    if (!found || found.offer.kind === "TAX" || found.offer.amountCents !== seenAmountCents || (found.offer.kind === "AMOUNTS" && !found.r)) throw new PortfolioError("CONFLICT", STALE);
    const { offer } = found, added = offer.kind === "ADD";
    const replaced = offer.kind === "ADD" ? offer.replaces : null;
    // la fiche à écarter doit être celle que la personne a vue, au même montant
    if ((replaced?.externalId ?? null) !== (replacing?.externalId ?? null) || (replaced && replacing!.amountCents !== replaced.grossRoomCents + (replaced.cleaningCents ?? 0))) throw new PortfolioError("CONFLICT", STALE);
    if (!Number.isSafeInteger(taxCents) || taxCents < 0 || taxCents >= offer.amountCents) throw new PortfolioError("INVALID", `Saisissez la taxe de séjour : un montant de 0 à moins de ${euro(offer.amountCents, true)}.`);
    if (offer.withheldTaxCents !== null && taxCents !== offer.withheldTaxCents) throw new PortfolioError("CONFLICT", STALE);
    if (!checked) throw new PortfolioError("INVALID", UNCHECKED);
    if (replaced && !replacing!.sameStay) throw new PortfolioError("INVALID", "Cochez la case disant que la fiche « Direct » est ce même séjour.");
    await saveConfirmation(tx, u, p.id, added ? "ADDED" : "AMOUNTS", taxCents, found.line, added ? undefined : found.r, replaced ? { externalId: replaced.externalId, grossRoomCents: replaced.grossRoomCents, cleaningCents: replaced.cleaningCents } : null);
    await settleTakeovers(tx, u.tenantId, p.id);
    // garde-fou : un ajout accepté qui ne compterait rien n'est pas enregistré (la transaction est annulée)
    if (added) {
      const [kept] = await tx.select({ id: reservations.id }).from(reservations).where(and(eq(reservations.tenantId, u.tenantId), eq(reservations.propertyId, p.id), eq(reservations.externalId, statementExternalId(channel, reference)), eq(reservations.status, "CONFIRMED")));
      if (!kept) throw new PortfolioError("CONFLICT", STALE);
    }
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_amounts_confirmed", entity: "Property", entityId: p.id, summary: `${u.name} ${added ? "ajoute d'après le relevé la réservation" : "reprend du relevé les montants de la réservation"} ${reference} de ${p.name} : ${euro(offer.amountCents - taxCents, true)} d'hébergement et ${euro(taxCents, true)} de taxe de séjour${replaced ? `, à la place de la fiche « Direct » ${replaced.externalId} (${euro(replaced.grossRoomCents + (replaced.cleaningCents ?? 0), true)}) déclarée être le même séjour` : ""}.`, payload: { channel, reference, ...(added ? { added } : {}), ...(replaced ? { replaced } : {}), amountCents: offer.amountCents, taxCents, commissionCents: offer.commissionCents, paymentFeeCents: offer.paymentFeeCents, reconciliation: state } });
    return { added, replaced: !!replaced };
  });
}

export async function removeConfirmation(u: PortfolioActor, propertyId: string, confirmationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const gone = (await confirmationsOf(tx, u.tenantId, p.id)).find((c) => c.id === confirmationId);
    if (!gone) throw new PortfolioError("NOT_FOUND", "Confirmation introuvable.");
    await dropConfirmations(tx, u.tenantId, p.id, [gone]);
    const [released] = gone.replaced ? await tx.select({ status: reservations.status }).from(reservations).where(and(eq(reservations.tenantId, u.tenantId), eq(reservations.propertyId, p.id), eq(reservations.externalId, gone.replaced.externalId))) : [];
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_confirmation_removed", entity: "Property", entityId: p.id, summary: `${u.name} retire la confirmation d'après relevé de la réservation ${gone.reference} de ${p.name}${gone.replaced ? ` ; la fiche « Direct » ${gone.replaced.externalId} ${released?.status === "CONFIRMED" ? "compte dans les calculs" : "ne compte pas (annulée, absente ou nuits prises par une autre réservation)"}` : ""}.`, payload: { channel: gone.channel, reference: gone.reference, kind: gone.kind, taxCents: gone.taxCents, ...(gone.replaced ? { replaced: gone.replaced } : {}), reconciliation: state } });
  });
}
