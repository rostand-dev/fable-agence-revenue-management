/**
 * Battement de cœur des tâches planifiées (US-120) : chaque passage enregistre son début, sa fin, sa durée, son résultat et son erreur (table job_heartbeats).
 * `trackJob` enveloppe un passage ; il ne change ni sa valeur de retour ni ses erreurs (relancées telles quelles), et une base qui refuse l'écriture du battement
 * ne fait jamais échouer la tâche (l'incident est journalisé). Les lignes sont purgées au-delà de HEARTBEAT_RETENTION_DAYS (purgeHeartbeats).
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { maskPii } from "@/lib/privacy/pii";
import { availability, MAX_RUN_MS, SLOT_MS, slotRange, type Availability, type BeatSummary } from "./jobs";
import { log, withLogContext } from "./logger";

const { jobHeartbeats } = schema;
/** Conservation des battements : assez pour la disponibilité sur 30 jours (SLO) plus une marge. */
export const HEARTBEAT_RETENTION_DAYS = 35;
/** Battement qui sert de mesure de disponibilité : la surveillance d'exploitation, une fois toutes les 5 minutes. */
export const SLO_BEAT_JOB = "ops-watch";

const ERROR_MAX = 500;
const errorText = (e: unknown): string => maskPii(e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, ERROR_MAX);
/** Résumé chiffré du passage : uniquement des nombres, booléens et textes courts, à plat (jamais d'objet métier ni de donnée personnelle). */
function summarize(r: unknown): Record<string, unknown> | null {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r as Record<string, unknown>)) if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 80)) out[k] = v;
  return Object.keys(out).length ? out : null;
}

/**
 * Exécute un passage de la tâche `job`, avec son battement et son contexte de journal (`job`, `jobId`).
 * L'erreur éventuelle est enregistrée puis relancée : l'appelant garde sa gestion d'erreur.
 */
export async function trackJob<T>(job: string, fn: () => Promise<T>): Promise<T> {
  const id = newId("hb"), started = new Date(), t0 = performance.now();
  return withLogContext({ job, jobId: id }, async () => {
    let recorded = true;
    try { await db.insert(jobHeartbeats).values({ id, job, startedAt: started, status: "RUNNING" }); }
    catch (e) { recorded = false; log.error("battement non enregistré", { err: e }); }
    const finish = async (status: "OK" | "ERROR", patch: { result?: Record<string, unknown> | null; error?: string }) => {
      if (!recorded) return;
      try { await db.update(jobHeartbeats).set({ status, finishedAt: new Date(), durationMs: Math.round(performance.now() - t0), result: patch.result ?? null, error: patch.error ?? null }).where(eq(jobHeartbeats.id, id)); }
      catch (e) { log.error("fin de battement non enregistrée", { err: e }); }
    };
    try {
      const result = await fn();
      await finish("OK", { result: summarize(result) });
      log.info("passage terminé", { durationMs: performance.now() - t0, result: summarize(result) ?? undefined });
      return result;
    } catch (e) {
      await finish("ERROR", { error: errorText(e) });
      log.error("passage en échec", { durationMs: performance.now() - t0, err: e });
      throw e;
    }
  });
}

/** Au démarrage : les passages restés « en cours » d'un processus disparu sont clos en erreur (le serveur s'est arrêté pendant leur exécution). */
export async function closeInterruptedRuns(bootedAt: Date): Promise<number> {
  const rows = await db.update(jobHeartbeats).set({ status: "ERROR", finishedAt: bootedAt, error: "Interrompu : le serveur s'est arrêté pendant ce passage." })
    .where(and(eq(jobHeartbeats.status, "RUNNING"), lt(jobHeartbeats.startedAt, bootedAt))).returning({ id: jobHeartbeats.id });
  return rows.length;
}

/** Supprime les battements plus vieux que la conservation. Renvoie leur nombre. */
export async function purgeHeartbeats(now = new Date()): Promise<number> {
  const rows = await db.delete(jobHeartbeats).where(lt(jobHeartbeats.startedAt, new Date(+now - HEARTBEAT_RETENTION_DAYS * 86_400_000))).returning({ id: jobHeartbeats.id });
  return rows.length;
}

/** Dernier passage réussi, dernier passage terminé et passage en cours de chaque tâche, d'après les battements des 3 derniers jours. */
export async function beatSummaries(now = new Date()): Promise<Map<string, BeatSummary>> {
  const since = new Date(+now - 3 * 86_400_000), runCut = new Date(+now - MAX_RUN_MS);
  const [agg, last] = await Promise.all([
    db.select({
      job: jobHeartbeats.job,
      lastOk: sql<Date | null>`max(${jobHeartbeats.finishedAt}) filter (where ${jobHeartbeats.status} = 'OK')`.mapWith((v) => (v ? new Date(v) : null)),
      running: sql<Date | null>`max(${jobHeartbeats.startedAt}) filter (where ${jobHeartbeats.status} = 'RUNNING' and ${jobHeartbeats.startedAt} > ${runCut})`.mapWith((v) => (v ? new Date(v) : null)),
    }).from(jobHeartbeats).where(gte(jobHeartbeats.startedAt, since)).groupBy(jobHeartbeats.job),
    db.selectDistinctOn([jobHeartbeats.job], { job: jobHeartbeats.job, at: jobHeartbeats.finishedAt, status: jobHeartbeats.status, durationMs: jobHeartbeats.durationMs, error: jobHeartbeats.error })
      .from(jobHeartbeats).where(and(gte(jobHeartbeats.startedAt, since), sql`${jobHeartbeats.status} <> 'RUNNING'`)).orderBy(jobHeartbeats.job, sql`${jobHeartbeats.startedAt} desc`),
  ]);
  const out = new Map<string, BeatSummary>();
  for (const a of agg) out.set(a.job, { lastOkAt: a.lastOk, runningSince: a.running, lastFinished: null });
  for (const l of last) {
    const cur = out.get(l.job) ?? { lastOkAt: null, runningSince: null, lastFinished: null };
    cur.lastFinished = l.at ? { at: l.at, ok: l.status === "OK", durationMs: l.durationMs, error: l.error } : null;
    out.set(l.job, cur);
  }
  return out;
}

/** Disponibilité mesurée sur `windowMs` d'après les battements de la surveillance d'exploitation (voir lib/observability/jobs.ts : créneaux de 10 minutes). */
export async function measuredAvailability(windowMs: number, now = new Date()): Promise<Availability> {
  const [first] = await db.select({ at: sql<Date | null>`min(${jobHeartbeats.startedAt})`.mapWith((v) => (v ? new Date(v) : null)) }).from(jobHeartbeats).where(eq(jobHeartbeats.job, SLO_BEAT_JOB));
  const range = slotRange(now, windowMs, first?.at ?? null);
  if (!range) return availability(now, windowMs, first?.at ?? null, 0);
  const [r] = await db.select({ n: sql<number>`count(distinct floor(extract(epoch from ${jobHeartbeats.startedAt}) * 1000 / ${SLOT_MS}))::int` }).from(jobHeartbeats)
    .where(and(eq(jobHeartbeats.job, SLO_BEAT_JOB), eq(jobHeartbeats.status, "OK"), gte(jobHeartbeats.startedAt, new Date(range.from * SLOT_MS)), lt(jobHeartbeats.startedAt, new Date((range.to + 1) * SLOT_MS))));
  return availability(now, windowMs, first?.at ?? null, r?.n ?? 0);
}
