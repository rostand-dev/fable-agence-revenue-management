/**
 * Tâche planifiée de conservation des données personnelles (US-123). Décision de la propriétaire du 10/12/2026 :
 *  - l'identité du voyageur est pseudonymisée 3 ans après la date de départ du séjour (montants, dates, nuits et canal sont conservés) ;
 *  - un compte supprimé est purgé définitivement 30 jours après la demande.
 *
 * RAPPORT À BLANC PAR DÉFAUT pour la pseudonymisation des voyageurs : sans RETENTION_MODE=active, un passage compte ce qu'il ferait et ne modifie RIEN de leurs données.
 * La PURGE D'UN COMPTE, elle, est demandée par la personne elle-même : elle ne dépend pas de RETENTION_MODE (échéance atteinte = purge, au passage suivant).
 * Le rapport (nombres par catégorie, jamais une donnée personnelle) est inscrit dans `retention_runs` et visible de l'exploitant. Un passage actif est idempotent.
 *
 * Mémoire et durée bornées : les tables sont lues par pages (clé `id`), avec le filtre en SQL (seules les lignes concernées sont chargées), une transaction par lot ;
 * les livraisons déjà traitées portent un marqueur (`retention_checked_at`) et ne sont plus relues ; les contrôles des tables en ajout seul (expressions régulières,
 * coûteuses) se font par tranches et au plus une fois par semaine. La tâche tourne seule (battement `retention`, instrumentation-node.ts), hors du planificateur
 * des lectures et des revues.
 *
 * Tables en ajout seul (journal d'audit, snapshots immuables, historique des changements de réservation) : cette tâche NE LES MODIFIE JAMAIS (aucun déclencheur
 * n'est levé, aucun droit n'est élargi). Elle les CONTRÔLE : si l'une d'elles porte une clé d'identité de voyageur sur un enregistrement échu, le rapport le signale
 * (catégorie « contrôle »). La parade est en amont (aucune identité n'y est écrite : liste blanche à l'ingestion, pseudonymisation à l'écriture des snapshots, masquage de l'audit)
 * et, pour l'existant, une migration contrôlée et relue (docs/rgpd/politique-de-conservation.md), jamais une désactivation silencieuse de la protection.
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { todayISO } from "@/lib/dates";
import { maskPii } from "@/lib/privacy/pii";
import { isPseudonym, pseudonym, scrubTravellerPayload } from "@/lib/privacy/pseudonymize";
import { retentionCutoff, retentionMode, TRAVELLER_RETENTION_YEARS, ACCOUNT_DELETION_GRACE_DAYS, type RetentionMode } from "@/lib/privacy/retention";
import { dueDeletions, purgeAccount } from "./account-deletion";

export type CategoryKind = "pseudonymisation" | "purge" | "controle" | "information";
export type CategoryReport = {
  key: string; label: string; kind: CategoryKind; /** Enregistrements concernés. */ eligible: number;
  /** Enregistrements effectivement modifiés ou supprimés (0 en rapport à blanc, sauf la purge des comptes qui ne dépend pas du mode). */ processed: number;
  /** Catégories « contrôle » seulement : date du dernier comptage réel (le comptage n'est refait qu'une fois par semaine, la valeur est reprise entre-temps). */ checkedAt?: string;
};
export type RetentionReport = {
  generatedAt: string; today: string; cutoff: string; retentionYears: number; graceDays: number;
  mode: "REPORT" | "ACTIVE"; /** RETENTION_MODE avait une valeur inconnue : rapport seul. */ modeInvalid: boolean;
  categories: CategoryReport[]; tenantsTouched: number; errors: string[];
};

/** Lignes lues par lot (livraisons, relevés : une transaction par lot). */
const PAGE = 500;
const STATEMENT_PAGE = 50;
/** Lignes parcourues par tranche pour les contrôles des tables en ajout seul. */
const CONTROL_SLICE = 20_000;
/** Un contrôle d'ajout seul n'est refait qu'au bout de 7 jours (la valeur de la semaine précédente est reprise). */
export const CONTROL_EVERY_DAYS = 7;
const RESIDUE_DAYS = 7;
/** Invitations d'équipe closes (acceptées, révoquées ou échues) : l'adresse invitée est supprimée 30 jours après. */
const INVITATION_RESIDUE_DAYS = 30;
const CATEGORY_LABEL: Record<string, [string, CategoryKind]> = {
  sejours_echus: ["Séjours partis depuis plus de 3 ans (montants, dates, nuits et canal conservés)", "information"],
  webhook_deliveries: ["Livraisons SuperHote conservées : identité éventuelle dans la charge utile ou l'erreur", "pseudonymisation"],
  statement_imports: ["Relevés importés : libellés de régularisation des séjours échus", "pseudonymisation"],
  releves_bruts_residuels: ["Texte brut d'un relevé resté dans une tâche terminée depuis plus de 7 jours", "purge"],
  invitations_closes: ["Invitations d'équipe acceptées, révoquées ou échues (adresse invitée) de plus de 30 jours", "purge"],
  inscriptions_echues: ["Inscriptions confirmées ou échues (adresse, nom, mot de passe haché) de plus de 7 jours", "purge"],
  reservation_changes: ["Historique des changements de réservation (ajout seul) : clé d'identité sur un séjour échu", "controle"],
  source_snapshots: ["Snapshots immuables (ajout seul) : clé d'identité sur une lecture échue", "controle"],
  audit_events: ["Journal d'audit (ajout seul) : clé d'identité de voyageur sur un événement échu", "controle"],
  comptes_en_attente: ["Comptes dont la suppression est demandée (délai de grâce en cours)", "information"],
  comptes_a_purger: ["Comptes dont le délai de grâce de 30 jours est écoulé (purgés quel que soit RETENTION_MODE)", "purge"],
};
const mk = (key: string, eligible = 0): CategoryReport => ({ key, label: CATEGORY_LABEL[key][0], kind: CATEGORY_LABEL[key][1], eligible, processed: 0 });

// Mêmes noms de clés que `isTravellerKey` (privacy/pii.ts), écrits pour une expression régulière PostgreSQL sur le texte d'un jsonb (« "clé": "valeur" »).
// Une valeur déjà pseudonymisée (ps_…) ou masquée ([…]) n'est pas comptée.
const TRAVELLER_KEYS = "guest|traveler|traveller|voyageur|customer";
const TRAVELLER_SUFFIX = "name|email|phone|mobile|address|first_?name|last_?name|full_?name|id_?number|document[a-z_]*";
const OTHER_KEYS = "first_?name|last_?name|full_?name|surname|given_?name|birth[a-z_]*|date_?of_?birth|dob|passport[a-z_]*|national_?id|nationality|private_?notes?|guest_?notes?";
const NOT_NEUTRAL = `(?!ps_[0-9a-f]{24}")(?!\\[)[^"]`;
export const IDENTITY_KEY_REGEX = `"((${TRAVELLER_KEYS})(_?(${TRAVELLER_SUFFIX}))?|${OTHER_KEYS})"\\s*:\\s*("${NOT_NEUTRAL}|\\{\\s*"[^"]*"\\s*:\\s*"${NOT_NEUTRAL})`;

/** Enregistrements d'une table en ajout seul portant une clé d'identité non neutralisée, comptés par tranches de `CONTROL_SLICE` lignes (clé `id`) : jamais une requête sur toute la table. */
async function countProtected(table: "reservation_changes" | "source_snapshots" | "audit_events", cutoff: string, beat: () => Promise<void>): Promise<number> {
  const col = { reservation_changes: sql`(coalesce(before, '{}'::jsonb)::text || ' ' || after::text)`, source_snapshots: sql`coalesce(payload, '{}'::jsonb)::text`, audit_events: sql`coalesce(payload, '{}'::jsonb)::text` }[table];
  const age = { reservation_changes: sql`left(after->>'checkOut', 10) <= ${cutoff}`, source_snapshots: sql`observed_at < (${cutoff}::date + 1)`, audit_events: sql`created_at < (${cutoff}::date + 1)` }[table];
  let total = 0;
  for (let last = "";;) {
    // enregistrements portant au moins une clé d'identité dont la valeur n'est ni un pseudonyme ni un masque
    const r: any = await db.execute(sql`select count(*) filter (where c ~* ${IDENTITY_KEY_REGEX})::int as n, count(*)::int as seen, max(id) as last
      from (select id, ${col} as c from ${sql.raw(table)} where ${age} and id > ${last} order by id limit ${CONTROL_SLICE}) s`);
    const row = (r.rows ?? r)[0];
    if (!Number(row?.seen)) break;
    total += Number(row.n); last = String(row.last);
    await beat();
    if (Number(row.seen) < CONTROL_SLICE) break;
  }
  return total;
}

type TenantCounts = Map<string, Record<string, number>>;
const bump = (m: TenantCounts, tenant: string, key: string) => { const c = m.get(tenant) ?? {}; c[key] = (c[key] ?? 0) + 1; m.set(tenant, c); };

/**
 * Un passage. `mode` « REPORT » : compte seulement (sauf la purge des comptes dont le délai de grâce est écoulé, qui ne dépend pas du mode). « ACTIVE » : pseudonymise aussi les voyageurs.
 * `onHeartbeat` : appelé entre deux catégories et entre deux lots (battement de cœur du passage). `previous` : derniers comptages des contrôles d'ajout seul (repris pendant 7 jours).
 * N'écrit jamais `retention_runs` lui-même : voir `runRetention`.
 */
export async function applyRetention(now: Date, mode: RetentionMode, opts: { modeInvalid?: boolean; secret?: string | undefined; onHeartbeat?: () => Promise<void>; previous?: Record<string, { eligible: number; checkedAt: string }> } = {}): Promise<RetentionReport> {
  const today = todayISO(now), cutoff = retentionCutoff(today);
  const secret = opts.secret ?? process.env.APP_SECRET;
  const cats: CategoryReport[] = [], errors: string[] = [], touched: TenantCounts = new Map();
  // La pseudonymisation exige le mode actif ET la clé ; sans clé, elle est sautée et l'échec est consigné (la purge des comptes, elle, n'en dépend pas).
  let active = mode === "active";
  if (active && (!secret || secret.length < 16)) { active = false; errors.push("APP_SECRET manquant ou trop court : pseudonymisation impossible, aucune donnée de voyageur n'a été modifiée."); }
  const beat = async () => { await opts.onHeartbeat?.(); };
  const step = async (key: string, fn: (c: CategoryReport) => Promise<void>) => {
    const c = mk(key);
    try { await fn(c); } catch (e) { errors.push(`${key} : ${e instanceof Error ? maskPii(e.message) : "erreur inconnue"}`); }
    cats.push(c); await beat();
  };

  await step("sejours_echus", async (c) => {
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(schema.reservations).where(lte(schema.reservations.checkOut, cutoff)))[0].n);
  });

  // Livraisons : lues par pages d'`id`, une transaction par lot ; les lignes terminées (PROCESSED, IGNORED) et examinées reçoivent un marqueur et ne sont plus relues.
  // En rapport à blanc rien n'est marqué : le passage relit les livraisons échues (par pages, mémoire bornée), c'est le prix du « ne rien modifier ».
  await step("webhook_deliveries", async (c) => {
    const d = schema.webhookDeliveries;
    const ageOk = sql`coalesce(left(${d.payload}->>'checkout', 10), to_char(${d.receivedAt} at time zone 'UTC', 'YYYY-MM-DD')) <= ${cutoff}`;
    for (let last = "";;) {
      const rows = await db.transaction(async (tx) => {
        const q = tx.select({ id: d.id, tenantId: d.tenantId, payload: d.payload, error: d.error, status: d.status }).from(d)
          .where(and(gt(d.id, last), isNull(d.retentionCheckedAt), ageOk)).orderBy(asc(d.id)).limit(PAGE);
        const batch = await (active ? q.for("update", { skipLocked: true }) : q);
        const settled: string[] = [];
        for (const r of batch) {
          const p = scrubTravellerPayload(r.payload, { secret, maskText: true });
          const err = r.error ? maskPii(r.error) : r.error;
          const dirty = p.changed !== 0 || err !== r.error;
          if (dirty) c.eligible++;
          if (!active) continue;
          if (dirty) { await tx.update(d).set({ payload: p.value, error: err }).where(eq(d.id, r.id)); c.processed++; bump(touched, r.tenantId, "webhook_deliveries"); }
          if (r.status === "PROCESSED" || r.status === "IGNORED") settled.push(r.id);
        }
        if (settled.length) await tx.update(d).set({ retentionCheckedAt: now }).where(inArray(d.id, settled));
        return batch;
      });
      if (!rows.length) break;
      last = rows[rows.length - 1].id;
      await beat();
    }
  });

  // Relevés : filtre en SQL (jsonpath) sur les seuls relevés qui ont une ligne échue avec un libellé de régularisation non pseudonymisé ; par pages, une transaction par lot.
  // Un relevé traité ne répond plus au filtre : pas de marqueur nécessaire.
  await step("statement_imports", async (c) => {
    const s = schema.statementImports;
    const concerned = sql`jsonb_path_exists(${s.lines}, '$[*] ? (@.checkOut <= $cut).adjustments[*] ? (@.label != "" && !(@.label like_regex "^ps_[0-9a-f]{24}$"))', jsonb_build_object('cut', ${cutoff}::text))`;
    if (!active) { c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(s).where(concerned))[0].n); return; }
    for (let last = "";;) {
      const rows = await db.transaction(async (tx) => {
        const batch = await tx.select({ id: s.id, tenantId: s.tenantId, lines: s.lines }).from(s).where(and(gt(s.id, last), concerned)).orderBy(asc(s.id)).limit(STATEMENT_PAGE).for("update", { skipLocked: true });
        for (const r of batch) {
          let dirty = false;
          const lines = r.lines.map((l) => {
            if (!l.checkOut || l.checkOut > cutoff || !l.adjustments?.length) return l;
            const adj = l.adjustments.map((a) => (isPseudonym(a.label) || !a.label ? a : (dirty = true, { ...a, label: pseudonym(a.label, "text", secret!) })));
            return { ...l, adjustments: adj };
          });
          if (!dirty) continue;
          c.eligible++;
          await tx.update(s).set({ lines }).where(eq(s.id, r.id)); c.processed++; bump(touched, r.tenantId, "statement_imports");
        }
        return batch;
      });
      if (!rows.length) break;
      last = rows[rows.length - 1].id;
      await beat();
    }
  });

  await step("releves_bruts_residuels", async (c) => {
    const j = schema.backgroundJobs;
    const where = and(isNotNull(j.input), inArray(j.status, ["SUCCEEDED", "FAILED"]), lt(sql`coalesce(${j.finishedAt}, ${j.createdAt})`, new Date(+now - RESIDUE_DAYS * 86_400_000)));
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(j).where(where))[0].n);
    if (active && c.eligible) { const r = await db.update(j).set({ input: null }).where(where).returning({ id: j.id }); c.processed = r.length; }
  });

  await step("inscriptions_echues", async (c) => {
    const s = schema.signupConfirmations, limit = new Date(+now - RESIDUE_DAYS * 86_400_000);
    const where = sql`(${s.usedAt} is not null and ${s.usedAt} < ${limit}) or ${s.expiresAt} < ${limit}`;
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(s).where(where))[0].n);
    if (active && c.eligible) { const r = await db.delete(s).where(where).returning({ id: s.id }); c.processed = r.length; }
  });

  await step("invitations_closes", async (c) => {
    const i = schema.tenantInvitations, limit = new Date(+now - INVITATION_RESIDUE_DAYS * 86_400_000);
    const where = sql`coalesce(${i.acceptedAt}, ${i.revokedAt}, ${i.expiresAt}) < ${limit}`;
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(i).where(where))[0].n);
    if (active && c.eligible) { const r = await db.delete(i).where(where).returning({ id: i.id }); c.processed = r.length; }
  });

  // Contrôles des tables en ajout seul : comptage par tranches, refait au plus une fois par semaine (la valeur précédente est reprise, avec sa date).
  for (const t of ["reservation_changes", "source_snapshots", "audit_events"] as const) await step(t, async (c) => {
    const prev = opts.previous?.[t];
    if (prev && +now - +new Date(prev.checkedAt) < CONTROL_EVERY_DAYS * 86_400_000 && +now >= +new Date(prev.checkedAt)) { c.eligible = prev.eligible; c.checkedAt = prev.checkedAt; return; }
    c.eligible = await countProtected(t, cutoff, beat);
    c.checkedAt = now.toISOString();
  });

  await step("comptes_en_attente", async (c) => {
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(schema.accountDeletions).where(and(sql`cancelled_at is null`, sql`purged_at is null`, gt(schema.accountDeletions.purgeAt, now))))[0].n);
  });
  await step("comptes_a_purger", async (c) => {
    const due = await dueDeletions(now);
    c.eligible = due.length;
    // purge demandée par la personne : indépendante de RETENTION_MODE (seule la pseudonymisation des voyageurs en dépend)
    for (const d of due) {
      try { const r = await purgeAccount(d.id, now); if (r.purged) c.processed++; }
      catch (e) { errors.push(`comptes_a_purger : une purge a échoué (${maskPii(e instanceof Error ? e.message : "erreur inconnue")}) ; elle sera retentée au prochain passage`); }
    }
  });

  // une trace par espace touché : combien de livraisons et de relevés ont été pseudonymisés (aucune donnée personnelle)
  if (active) for (const [tenantId, counts] of touched) {
    try {
      await recordAudit(db, { tenantId, actor: "system", type: "retention.pseudonymized", entity: "Tenant", entityId: tenantId, summary: `Conservation : identités de voyageurs pseudonymisées sur des séjours partis depuis plus de ${TRAVELLER_RETENTION_YEARS} ans (${Object.entries(counts).map(([k, n]) => `${n} ${k === "webhook_deliveries" ? "livraison(s) SuperHote" : "relevé(s)"}`).join(", ")}).`, payload: { cutoff, ...counts } });
    } catch (e) { errors.push(`audit : ${maskPii(e instanceof Error ? e.message : "erreur inconnue")}`); }
  }

  return { generatedAt: now.toISOString(), today, cutoff, retentionYears: TRAVELLER_RETENTION_YEARS, graceDays: ACCOUNT_DELETION_GRACE_DAYS, mode: mode === "active" ? "ACTIVE" : "REPORT", modeInvalid: !!opts.modeInvalid, categories: cats, tenantsTouched: touched.size, errors };
}

/** Derniers comptages des contrôles d'ajout seul, repris par `applyRetention` pendant `CONTROL_EVERY_DAYS` jours (hors passage en cours). */
async function previousControls(currentId: string, now: Date): Promise<Record<string, { eligible: number; checkedAt: string }>> {
  const R = schema.retentionRuns;
  const runs = await db.select({ report: R.report }).from(R).where(and(isNotNull(R.finishedAt), lt(R.startedAt, now), sql`${R.id} <> ${currentId}`, gt(R.startedAt, new Date(+now - CONTROL_EVERY_DAYS * 86_400_000)))).orderBy(desc(R.startedAt)).limit(10);
  const out: Record<string, { eligible: number; checkedAt: string }> = {};
  for (const r of runs) for (const c of ((r.report as RetentionReport | null)?.categories ?? [])) if (c.kind === "controle" && c.checkedAt && !out[c.key]) out[c.key] = { eligible: c.eligible, checkedAt: c.checkedAt };
  return out;
}

/** Un passage complet, consigné dans `retention_runs` (début, battement de cœur, fin, rapport). Ne lève jamais : l'échec est inscrit dans la ligne. */
export async function runRetention(now = new Date(), opts: { mode?: RetentionMode; runId?: string; secret?: string } = {}): Promise<{ id: string; ok: boolean; report: RetentionReport | null }> {
  const m = opts.mode ? { mode: opts.mode, invalid: false } : retentionMode();
  const id = opts.runId ?? newId("ret");
  const R = schema.retentionRuns;
  if (!opts.runId) await db.insert(R).values({ id, startedAt: now, heartbeatAt: now, mode: m.mode === "active" ? "ACTIVE" : "REPORT" });
  const beat = async () => { await db.update(R).set({ heartbeatAt: new Date() }).where(eq(R.id, id)); };
  try {
    const report = await applyRetention(now, m.mode, { modeInvalid: m.invalid, onHeartbeat: beat, secret: opts.secret, previous: await previousControls(id, now) });
    const ok = report.errors.length === 0;
    await db.update(R).set({ finishedAt: new Date(), heartbeatAt: new Date(), ok, report, error: ok ? null : report.errors.join(" | ").slice(0, 2000) }).where(eq(R.id, id));
    const line = report.categories.filter((c) => c.kind !== "information" || c.eligible).map((c) => `${c.key}=${c.eligible}${report.mode === "ACTIVE" ? `/${c.processed}` : ""}`).join(" ");
    console.info(`[conservation] mode=${report.mode.toLowerCase()}${m.invalid ? " (RETENTION_MODE invalide : rapport seul)" : ""} ${line}${report.errors.length ? ` erreurs=${report.errors.length}` : ""}`);
    return { id, ok, report };
  } catch (e) {
    const msg = e instanceof Error ? maskPii(e.message) : "erreur inconnue";
    await db.update(R).set({ finishedAt: new Date(), ok: false, error: msg.slice(0, 2000) }).where(eq(R.id, id)).catch(() => {});
    console.error("[conservation] passage en échec :", msg);
    return { id, ok: false, report: null };
  }
}

/** Intervalle entre deux passages réussis du même mode ; après un échec, nouvel essai au bout d'une heure ; un passage dont le battement de cœur date de moins de 30 minutes est considéré en cours. */
export const RETENTION_INTERVAL_HOURS = 24;
export const RETENTION_RETRY_HOURS = 1;
export const RETENTION_STALE_MINUTES = 30;

/** Prend le droit de lancer un passage (verrou consultatif + insertion conditionnelle) : deux instances du serveur n'en lancent jamais deux. */
export async function claimRetentionRun(now: Date, mode: RetentionMode): Promise<string | null> {
  const id = newId("ret"), at = now.toISOString(), db_mode = mode === "active" ? "ACTIVE" : "REPORT";
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('retention_claim'))`);
    const r: any = await tx.execute(sql`INSERT INTO retention_runs (id, started_at, heartbeat_at, mode) SELECT ${id}, ${at}::timestamptz, ${at}::timestamptz, ${db_mode}
      WHERE NOT EXISTS (SELECT 1 FROM retention_runs WHERE mode = ${db_mode} AND (
            (ok AND started_at > ${at}::timestamptz - make_interval(hours => ${RETENTION_INTERVAL_HOURS}))
         OR (NOT ok AND finished_at IS NOT NULL AND started_at > ${at}::timestamptz - make_interval(hours => ${RETENTION_RETRY_HOURS}))
         OR (finished_at IS NULL AND heartbeat_at > ${at}::timestamptz - make_interval(mins => ${RETENTION_STALE_MINUTES}))))
      RETURNING id`);
    return (r.rows ?? r).length > 0 ? id : null;
  });
}

/**
 * Tâche `retention` (battement de cœur, instrumentation-node.ts) : appelée toutes les heures, indépendamment du planificateur des lectures et des revues ; ne fait quelque chose
 * qu'une fois par jour (verrou et relance après échec : `claimRetentionRun`). Lève une erreur si le passage a échoué, pour que le battement soit marqué en erreur.
 */
export async function runRetentionTick(now = new Date()): Promise<{ ran: number; purged: number; errors: number }> {
  const m = retentionMode();
  const runId = await claimRetentionRun(now, m.mode);
  if (!runId) return { ran: 0, purged: 0, errors: 0 };
  const r = await runRetention(now, { mode: m.mode, runId });
  const errors = r.report ? r.report.errors.length : 1;
  const purged = r.report?.categories.find((c) => c.key === "comptes_a_purger")?.processed ?? 0;
  if (!r.ok) throw new Error(`conservation : passage en échec (${errors} erreur(s), voir retention_runs)`);
  return { ran: 1, purged, errors };
}

/** Derniers passages, pour l'écran de l'exploitant. `stale` : le dernier passage est plus ancien que deux intervalles (le planificateur ne tourne plus ?). */
export async function latestRetentionRuns(limit = 5, now = new Date()): Promise<{ runs: (typeof schema.retentionRuns.$inferSelect)[]; stale: boolean }> {
  const runs = await db.select().from(schema.retentionRuns).orderBy(sql`${schema.retentionRuns.startedAt} desc`).limit(limit);
  const last = runs[0];
  return { runs, stale: !last || +now - +last.startedAt > 2 * RETENTION_INTERVAL_HOURS * 3_600_000 };
}
