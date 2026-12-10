/**
 * Tâche planifiée de conservation des données personnelles (US-123). Décision de la propriétaire du 10/12/2026 :
 *  - l'identité du voyageur est pseudonymisée 3 ans après la date de départ du séjour (montants, dates, nuits et canal sont conservés) ;
 *  - un compte supprimé est purgé définitivement 30 jours après la demande.
 *
 * RAPPORT À BLANC PAR DÉFAUT : sans RETENTION_MODE=active, un passage compte ce qu'il ferait et ne modifie RIEN. Le rapport (nombres par catégorie, jamais une
 * donnée personnelle) est inscrit dans `retention_runs` et visible de l'exploitant. Un passage actif est idempotent : rejoué, il ne trouve plus rien à faire.
 *
 * Tables en ajout seul (journal d'audit, snapshots immuables, historique des changements de réservation) : cette tâche NE LES MODIFIE JAMAIS (aucun déclencheur
 * n'est levé, aucun droit n'est élargi). Elle les CONTRÔLE : si l'une d'elles porte une clé d'identité de voyageur sur un enregistrement échu, le rapport le signale
 * (catégorie « contrôle »). La parade est en amont (aucune identité n'y est écrite : liste blanche à l'ingestion, pseudonymisation à l'écriture des snapshots, masquage de l'audit)
 * et, pour l'existant, une migration contrôlée et relue (docs/rgpd/politique-de-conservation.md), jamais une désactivation silencieuse de la protection.
 */
import { and, asc, eq, gt, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { todayISO } from "@/lib/dates";
import { maskPii } from "@/lib/privacy/pii";
import { isPseudonym, pseudonym, scrubTravellerPayload } from "@/lib/privacy/pseudonymize";
import { retentionCutoff, retentionMode, TRAVELLER_RETENTION_YEARS, ACCOUNT_DELETION_GRACE_DAYS, type RetentionMode } from "@/lib/privacy/retention";
import { dueDeletions, purgeAccount } from "./account-deletion";

export type CategoryKind = "pseudonymisation" | "purge" | "controle" | "information";
export type CategoryReport = { key: string; label: string; kind: CategoryKind; /** Enregistrements concernés. */ eligible: number; /** Enregistrements effectivement modifiés ou supprimés (toujours 0 en rapport à blanc). */ processed: number };
export type RetentionReport = {
  generatedAt: string; today: string; cutoff: string; retentionYears: number; graceDays: number;
  mode: "REPORT" | "ACTIVE"; /** RETENTION_MODE avait une valeur inconnue : rapport seul. */ modeInvalid: boolean;
  categories: CategoryReport[]; tenantsTouched: number; errors: string[];
};

const PAGE = 500;
const RESIDUE_DAYS = 7;
const CATEGORY_LABEL: Record<string, [string, CategoryKind]> = {
  sejours_echus: ["Séjours partis depuis plus de 3 ans (montants, dates, nuits et canal conservés)", "information"],
  webhook_deliveries: ["Livraisons SuperHote conservées : identité éventuelle dans la charge utile ou l'erreur", "pseudonymisation"],
  statement_imports: ["Relevés importés : libellés de régularisation des séjours échus", "pseudonymisation"],
  releves_bruts_residuels: ["Texte brut d'un relevé resté dans une tâche terminée depuis plus de 7 jours", "purge"],
  inscriptions_echues: ["Inscriptions confirmées ou échues (adresse, nom, mot de passe haché) de plus de 7 jours", "purge"],
  reservation_changes: ["Historique des changements de réservation (ajout seul) : clé d'identité sur un séjour échu", "controle"],
  source_snapshots: ["Snapshots immuables (ajout seul) : clé d'identité sur une lecture échue", "controle"],
  audit_events: ["Journal d'audit (ajout seul) : clé d'identité de voyageur sur un événement échu", "controle"],
  comptes_en_attente: ["Comptes dont la suppression est demandée (délai de grâce en cours)", "information"],
  comptes_a_purger: ["Comptes dont le délai de grâce de 30 jours est écoulé", "purge"],
};
const mk = (key: string, eligible = 0): CategoryReport => ({ key, label: CATEGORY_LABEL[key][0], kind: CATEGORY_LABEL[key][1], eligible, processed: 0 });

// Mêmes noms de clés que `isTravellerKey` (privacy/pii.ts), écrits pour une expression régulière PostgreSQL sur le texte d'un jsonb (« "clé": "valeur" »).
// Une valeur déjà pseudonymisée (ps_…) ou masquée ([…]) n'est pas comptée.
const TRAVELLER_KEYS = "guest|traveler|traveller|voyageur|customer";
const TRAVELLER_SUFFIX = "name|email|phone|mobile|address|first_?name|last_?name|full_?name|id_?number|document[a-z_]*";
const OTHER_KEYS = "first_?name|last_?name|full_?name|surname|given_?name|birth[a-z_]*|date_?of_?birth|dob|passport[a-z_]*|national_?id|nationality|private_?notes?|guest_?notes?";
const NOT_NEUTRAL = `(?!ps_[0-9a-f]{24}")(?!\\[)[^"]`;
export const IDENTITY_KEY_REGEX = `"((${TRAVELLER_KEYS})(_?(${TRAVELLER_SUFFIX}))?|${OTHER_KEYS})"\\s*:\\s*("${NOT_NEUTRAL}|\\{\\s*"[^"]*"\\s*:\\s*"${NOT_NEUTRAL})`;

async function countProtected(table: "reservation_changes" | "source_snapshots" | "audit_events", cutoff: string): Promise<number> {
  const col = { reservation_changes: sql`(coalesce(before, '{}'::jsonb)::text || ' ' || after::text)`, source_snapshots: sql`coalesce(payload, '{}'::jsonb)::text`, audit_events: sql`coalesce(payload, '{}'::jsonb)::text` }[table];
  const age = { reservation_changes: sql`left(after->>'checkOut', 10) <= ${cutoff}`, source_snapshots: sql`observed_at < (${cutoff}::date + 1)`, audit_events: sql`created_at < (${cutoff}::date + 1)` }[table];
  // enregistrements portant au moins une clé d'identité dont la valeur n'est ni un pseudonyme ni un masque
  const r: any = await db.execute(sql`select count(*)::int as n from ${sql.raw(table)}
    where ${age} and ${col} ~* ${IDENTITY_KEY_REGEX}`);
  return Number((r.rows ?? r)[0]?.n ?? 0);
}

type TenantCounts = Map<string, Record<string, number>>;
const bump = (m: TenantCounts, tenant: string, key: string) => { const c = m.get(tenant) ?? {}; c[key] = (c[key] ?? 0) + 1; m.set(tenant, c); };

/**
 * Un passage. `mode` « REPORT » : compte seulement. « ACTIVE » : pseudonymise, purge. `onHeartbeat` : appelé entre deux catégories (battement de cœur du passage).
 * N'écrit jamais `retention_runs` lui-même : voir `runRetention`.
 */
export async function applyRetention(now: Date, mode: RetentionMode, opts: { modeInvalid?: boolean; secret?: string | undefined; onHeartbeat?: () => Promise<void> } = {}): Promise<RetentionReport> {
  const today = todayISO(now), cutoff = retentionCutoff(today), active = mode === "active";
  const secret = opts.secret ?? process.env.APP_SECRET;
  if (active && (!secret || secret.length < 16)) throw new Error("APP_SECRET manquant ou trop court : pseudonymisation impossible, rien n'a été modifié.");
  const beat = async () => { await opts.onHeartbeat?.(); };
  const cats: CategoryReport[] = [], errors: string[] = [], touched: TenantCounts = new Map();
  const step = async (key: string, fn: (c: CategoryReport) => Promise<void>) => {
    const c = mk(key);
    try { await fn(c); } catch (e) { errors.push(`${key} : ${e instanceof Error ? maskPii(e.message) : "erreur inconnue"}`); }
    cats.push(c); await beat();
  };

  await step("sejours_echus", async (c) => {
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(schema.reservations).where(lte(schema.reservations.checkOut, cutoff)))[0].n);
  });

  await step("webhook_deliveries", async (c) => {
    const d = schema.webhookDeliveries;
    const ageOk = sql`coalesce(left(${d.payload}->>'checkout', 10), to_char(${d.receivedAt} at time zone 'UTC', 'YYYY-MM-DD')) <= ${cutoff}`;
    for (let last = "";;) {
      const rows = await db.select({ id: d.id, tenantId: d.tenantId, payload: d.payload, error: d.error }).from(d).where(and(gt(d.id, last), ageOk)).orderBy(asc(d.id)).limit(PAGE);
      if (!rows.length) break;
      for (const r of rows) {
        const p = scrubTravellerPayload(r.payload, { secret, maskText: true });
        const err = r.error ? maskPii(r.error) : r.error;
        if (p.changed === 0 && err === r.error) continue;
        c.eligible++;
        if (active) { await db.update(d).set({ payload: p.value, error: err }).where(eq(d.id, r.id)); c.processed++; bump(touched, r.tenantId, "webhook_deliveries"); }
      }
      last = rows[rows.length - 1].id;
    }
  });

  await step("statement_imports", async (c) => {
    const s = schema.statementImports;
    for (const r of await db.select({ id: s.id, tenantId: s.tenantId, lines: s.lines }).from(s)) {
      let dirty = false;
      const lines = r.lines.map((l) => {
        if (!l.checkOut || l.checkOut > cutoff || !l.adjustments?.length) return l;
        const adj = l.adjustments.map((a) => (isPseudonym(a.label) || !a.label ? a : (dirty = true, { ...a, label: active ? pseudonym(a.label, "text", secret!) : a.label })));
        return { ...l, adjustments: adj };
      });
      if (!dirty) continue;
      c.eligible++;
      if (active) { await db.update(s).set({ lines }).where(eq(s.id, r.id)); c.processed++; bump(touched, r.tenantId, "statement_imports"); }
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

  for (const t of ["reservation_changes", "source_snapshots", "audit_events"] as const) await step(t, async (c) => { c.eligible = await countProtected(t, cutoff); });

  await step("comptes_en_attente", async (c) => {
    c.eligible = Number((await db.select({ n: sql<number>`count(*)::int` }).from(schema.accountDeletions).where(and(sql`cancelled_at is null`, sql`purged_at is null`, gt(schema.accountDeletions.purgeAt, now))))[0].n);
  });
  await step("comptes_a_purger", async (c) => {
    const due = await dueDeletions(now);
    c.eligible = due.length;
    if (!active) return;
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

  return { generatedAt: now.toISOString(), today, cutoff, retentionYears: TRAVELLER_RETENTION_YEARS, graceDays: ACCOUNT_DELETION_GRACE_DAYS, mode: active ? "ACTIVE" : "REPORT", modeInvalid: !!opts.modeInvalid, categories: cats, tenantsTouched: touched.size, errors };
}

/** Un passage complet, consigné dans `retention_runs` (début, battement de cœur, fin, rapport). Ne lève jamais : l'échec est inscrit dans la ligne. */
export async function runRetention(now = new Date(), opts: { mode?: RetentionMode; runId?: string; secret?: string } = {}): Promise<{ id: string; ok: boolean; report: RetentionReport | null }> {
  const m = opts.mode ? { mode: opts.mode, invalid: false } : retentionMode();
  const id = opts.runId ?? newId("ret");
  const R = schema.retentionRuns;
  if (!opts.runId) await db.insert(R).values({ id, startedAt: now, heartbeatAt: now, mode: m.mode === "active" ? "ACTIVE" : "REPORT" });
  const beat = async () => { await db.update(R).set({ heartbeatAt: new Date() }).where(eq(R.id, id)); };
  try {
    const report = await applyRetention(now, m.mode, { modeInvalid: m.invalid, onHeartbeat: beat, secret: opts.secret });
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

/** Appelée à chaque tour du planificateur (toutes les 15 minutes) : ne fait quelque chose qu'une fois par jour. Faux si rien n'était dû. */
export async function runRetentionIfDue(now = new Date()): Promise<boolean> {
  const m = retentionMode();
  const runId = await claimRetentionRun(now, m.mode);
  if (!runId) return false;
  await runRetention(now, { mode: m.mode, runId });
  return true;
}

/** Derniers passages, pour l'écran de l'exploitant. `stale` : le dernier passage est plus ancien que deux intervalles (le planificateur ne tourne plus ?). */
export async function latestRetentionRuns(limit = 5, now = new Date()): Promise<{ runs: (typeof schema.retentionRuns.$inferSelect)[]; stale: boolean }> {
  const runs = await db.select().from(schema.retentionRuns).orderBy(sql`${schema.retentionRuns.startedAt} desc`).limit(limit);
  const last = runs[0];
  return { runs, stale: !last || +now - +last.startedAt > 2 * RETENTION_INTERVAL_HOURS * 3_600_000 };
}
