import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { jobsMaxConcurrency, jobsTimeoutSeconds } from "../jobs/config";
import { isActive, JOB_ALREADY, JOB_STEPS, type JobStatus, type JobType, type JobView } from "../jobs/types";
import { can, denyMessage, normalizeRole, type Permission } from "../rbac";
import { DecisionError } from "./decisions";
import { PortfolioError } from "./portfolio";
import { SyncError, syncPriceLabs } from "./pricelabs-sync";
import { draftReport, ReportError } from "./reports";
import { runDailyReview } from "./review";
import { importStatement } from "./statements";
import { syncSuperhote } from "./superhote-sync";
import { MAX_STATEMENT_BYTES, STATEMENT_CHANNEL_LABEL } from "../statements/labels";
import { log, withLogContext } from "../observability/logger";

const { backgroundJobs, users, properties } = schema;
type Job = typeof backgroundJobs.$inferSelect;

/**
 * Tâches en arrière-plan : le bouton enregistre une ligne et répond ; le processus Node qui a reçu la demande l'exécute (même mécanisme que la planification),
 * dans la limite de JOBS_MAX_CONCURRENCY tâches en parallèle sur tout le serveur. Une tâche interrompue (processus arrêté) est reprise ; une tâche qui ne change
 * plus d'étape depuis JOBS_TIMEOUT_SECONDS est déclarée en échec. Une seule tâche active par type et par logement (index unique de la table).
 */

/** Identifiant de ce démarrage du serveur : distingue les tâches que ce processus exécute de celles d'un processus disparu. */
/** Sans signe de vie depuis ce délai, la tâche d'un processus est considérée comme abandonnée. */
const HEARTBEAT_MS = 10_000, STALE_MS = 30_000;
/** Une tâche interrompue n'est reprise que ce nombre de fois : au-delà, elle s'arrête en échec plutôt que de tourner en boucle. */
const MAX_ATTEMPTS = 3;
/** Une fin de tâche jamais montrée n'est plus annoncée passé ce délai (le journal et les pages disent déjà le résultat). */
const UNSEEN_KEEP_MS = 24 * 3600_000;

const g = globalThis as unknown as { __nsJobsWorker?: string; __nsJobsRunning?: Set<string>; __nsJobsTimers?: boolean; __nsJobsPumping?: boolean; __nsJobsAgain?: boolean };
/** Sur globalThis comme le reste : l'instrumentation et les actions serveur peuvent charger le module deux fois, et doivent se reconnaître comme un seul processus. */
const worker = () => (g.__nsJobsWorker ??= newId("wrk"));
const running = () => (g.__nsJobsRunning ??= new Set<string>());

const isUnique = (e: unknown) => { const x = e as { code?: string; cause?: { code?: string } }; return x?.code === "23505" || x?.cause?.code === "23505"; };

export type JobInput = { tenantId: string; userId: string; propertyId: string | null; type: JobType; input?: Record<string, unknown> };

/** Libellé de la tâche, fixé au lancement : « Lecture PriceLabs · Châtillon ». */
const TITLE: Record<JobType, string> = { REVIEW: "Revue des logements", SUPERHOTE_SYNC: "Lecture SuperHote", PRICELABS_SYNC: "Lecture PriceLabs", REPORT: "Rapport mensuel", STATEMENT_IMPORT: "Import de relevé" };

/**
 * Enregistre la tâche et la met en route. Refusée (`reason`) si la même tâche est déjà active pour ce logement, ou si le logement n'est pas à ce propriétaire.
 * Ne lit rien d'externe : la réponse est immédiate.
 */
export async function enqueue(j: JobInput): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  let label = TITLE[j.type];
  if (j.type !== "REVIEW" && !j.propertyId) return { ok: false, reason: "Logement introuvable." };
  if (j.propertyId) {
    const [p] = await db.select({ name: properties.name }).from(properties).where(and(eq(properties.id, j.propertyId), eq(properties.tenantId, j.tenantId)));
    if (!p) return { ok: false, reason: "Logement introuvable." };
    label += ` · ${p.name}`;
  }
  const id = newId("job");
  // un rapport est unique par mois : deux mois d'un même logement peuvent se préparer en parallèle
  const scope = j.type === "REPORT" ? String(j.input?.month ?? "") : "";
  try {
    await db.insert(backgroundJobs).values({ id, scope, tenantId: j.tenantId, propertyId: j.propertyId, userId: j.userId, type: j.type, label, steps: JOB_STEPS[j.type], input: j.input ?? null });
  } catch (e) {
    if (isUnique(e)) {
      // la tâche active peut venir d'un autre membre du même propriétaire : son panneau ne la montre pas, on dit qui l'a lancée
      const [act] = await db.select({ by: users.name, at: backgroundJobs.createdAt, mine: sql<boolean>`${backgroundJobs.userId} = ${j.userId}` }).from(backgroundJobs).innerJoin(users, eq(users.id, backgroundJobs.userId))
        .where(and(eq(backgroundJobs.tenantId, j.tenantId), eq(backgroundJobs.type, j.type), eq(backgroundJobs.scope, scope), j.propertyId ? eq(backgroundJobs.propertyId, j.propertyId) : isNull(backgroundJobs.propertyId), inArray(backgroundJobs.status, ["QUEUED", "RUNNING"]))).limit(1);
      const who = act && !act.mine ? ` (lancée par ${act.by})` : "";
      return { ok: false, reason: `${JOB_ALREADY[j.type]}${who}${act?.mine ? " : suivez sa progression dans le panneau des tâches" : ""}.` };
    }
    throw e;
  }
  void pump();
  return { ok: true, id };
}

/** Lance les tâches en attente tant qu'il reste de la place (JOBS_MAX_CONCURRENCY sur tout le serveur). Sans effet si un passage est déjà en cours. */
export async function pump(): Promise<void> {
  // une demande arrivée pendant un passage ne doit pas être perdue : le passage en cours recommence
  if (g.__nsJobsPumping) { g.__nsJobsAgain = true; return; }
  g.__nsJobsPumping = true;
  try {
    for (;;) {
      g.__nsJobsAgain = false;
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(backgroundJobs).where(eq(backgroundJobs.status, "RUNNING"));
      // une tâche déclarée en échec pour délai peut tourner encore dans ce processus : elle occupe toujours sa place
      const room = jobsMaxConcurrency() - Math.max(n, running().size);
      if (room <= 0) { if (g.__nsJobsAgain) continue; return; }
      const queued = await db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(eq(backgroundJobs.status, "QUEUED")).orderBy(backgroundJobs.createdAt).limit(room);
      if (queued.length === 0) { if (g.__nsJobsAgain) continue; return; }
      let started = 0;
      for (const { id } of queued) {
        // réservation atomique : un seul processus obtient la tâche
        const [job] = await db.update(backgroundJobs).set({ status: "RUNNING", workerId: worker(), attempts: sql`${backgroundJobs.attempts} + 1`, startedAt: new Date(), stepAt: new Date(), heartbeatAt: new Date(), stepIndex: -1 })
          .where(and(eq(backgroundJobs.id, id), eq(backgroundJobs.status, "QUEUED"))).returning();
        if (!job) continue;
        started++;
        running().add(job.id);
        void execute(job).finally(() => { running().delete(job.id); void pump(); });
      }
      if (started === 0 && !g.__nsJobsAgain) return;
    }
  } catch (e) { console.error("[tâches]", e instanceof Error ? e.message : e); }
  finally { g.__nsJobsPumping = false; }
}

const known = (e: unknown) => e instanceof SyncError || e instanceof ReportError || e instanceof PortfolioError || e instanceof DecisionError;

/** Exécute une tâche réservée et enregistre son issue. Les mises à jour ne valent que tant que la tâche est « en cours » : une tâche déjà déclarée en échec n'est pas ressuscitée. */
function execute(job: Job): Promise<void> {
  // US-120 : tout ce que la tâche journalise (y compris les console.error des services) porte son type, son identifiant et son espace
  return withLogContext({ job: `tâche:${job.type}`, jobId: job.id, tenantId: job.tenantId }, () => executeJob(job));
}
async function executeJob(job: Job): Promise<void> {
  const started = performance.now();
  const mine = and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, "RUNNING"), eq(backgroundJobs.workerId, worker()));
  const step = async (i: number) => { await db.update(backgroundJobs).set({ stepIndex: i, stepAt: new Date(), heartbeatAt: new Date() }).where(mine); };
  let message: string, isError = false;
  try {
    message = await run(job, step);
  } catch (e) {
    isError = true;
    if (known(e)) message = (e as Error).message;
    else {
      // le message d'une requête en échec recopie ses paramètres (lignes de relevé, noms) : seule sa cause est journalisée
      console.error("[tâches]", job.type, e instanceof Error ? (e.cause instanceof Error ? e.cause.message : "query" in e ? e.name : e.message) : e);
      message = "Erreur technique : rien n'a été modifié.";
    }
  }
  // le texte d'un relevé ne reste pas en base une fois la tâche terminée
  await db.update(backgroundJobs).set({ status: isError ? "FAILED" : "SUCCEEDED", message, isError, finishedAt: new Date(), input: null, stepIndex: isError ? job.stepIndex : job.steps.length - 1 }).where(mine);
  log[isError ? "warn" : "info"](isError ? "tâche en échec" : "tâche terminée", { durationMs: performance.now() - started, attempts: job.attempts });
}

async function run(job: Job, step: (i: number) => Promise<void>): Promise<string> {
  const [u] = await db.select().from(users).where(and(eq(users.id, job.userId), eq(users.tenantId, job.tenantId)));
  if (!u) throw new SyncError("Le compte qui a lancé cette tâche n'existe plus.");
  // le droit est revérifié : le rôle a pu changer depuis la mise en file (le rapport contrôle le sien lui-même)
  const need: Partial<Record<JobType, Permission>> = { REVIEW: "decision.decide", SUPERHOTE_SYNC: "property.manage", PRICELABS_SYNC: "property.manage", STATEMENT_IMPORT: "property.manage" };
  const perm = need[job.type as JobType];
  if (perm && !can(normalizeRole(u.role), perm)) throw new SyncError(denyMessage(normalizeRole(u.role), perm));
  const input = (job.input ?? {}) as Record<string, unknown>;
  const pid = job.propertyId ?? "";
  switch (job.type as JobType) {
    case "REVIEW": {
      await step(0);
      await runDailyReview(job.tenantId, "MANUAL");
      return "Revue terminée.";
    }
    case "SUPERHOTE_SYNC": {
      await step(0);
      const r = await syncSuperhote(job.tenantId, pid);
      await step(1);
      await runDailyReview(job.tenantId, "MANUAL");
      return `Lecture terminée : ${r.reservations} réservations et ${r.nights} nuits de calendrier lues. Revue relancée.`;
    }
    case "PRICELABS_SYNC": {
      await step(0);
      const r = await syncPriceLabs(job.tenantId, pid);
      await step(1);
      await runDailyReview(job.tenantId, "MANUAL");
      return `Lecture terminée : ${r.days} jours de grille, ${r.reservations} réservations. Revue relancée.`;
    }
    case "REPORT": {
      await step(0);
      await draftReport({ id: u.id, name: u.name, tenantId: u.tenantId, role: normalizeRole(u.role) }, pid, String(input.month ?? ""), { replaceEdits: input.replaceEdits === true });
      return "Rapport préparé : relisez-le puis certifiez-le.";
    }
    case "STATEMENT_IMPORT": {
      await step(0);
      const text = typeof input.text === "string" ? input.text : "";
      if (Buffer.byteLength(text) > MAX_STATEMENT_BYTES) throw new PortfolioError("INVALID", "Fichier trop volumineux.");
      const listings = Array.isArray(input.listings) ? input.listings.map(String) : [];
      const r = await importStatement({ id: u.id, name: u.name, tenantId: u.tenantId }, pid, text, listings);
      const n = r.confirmationsRemoved;
      return `Relevé ${STATEMENT_CHANNEL_LABEL[r.channel]} importé : ${r.lines} réservation${r.lines > 1 ? "s" : ""} lue${r.lines > 1 ? "s" : ""}.${n ? ` ${n} confirmation${n > 1 ? "s" : ""} retirée${n > 1 ? "s" : ""} : ${n > 1 ? "leurs lignes ont" : "sa ligne a"} changé.` : ""}`;
    }
  }
}

/**
 * Entretien, appelé toutes les quelques secondes : reprend les tâches d'un processus disparu (sans signe de vie), arrête en échec celles qui ne changent plus d'étape
 * depuis JOBS_TIMEOUT_SECONDS ou qui ont déjà été reprises trop souvent, puis relance la file.
 */
export async function sweep(now = new Date()): Promise<void> {
  try {
    // signe de vie des tâches de ce processus
    const mine = [...running()];
    if (mine.length) await db.update(backgroundJobs).set({ heartbeatAt: now }).where(and(inArray(backgroundJobs.id, mine), eq(backgroundJobs.status, "RUNNING"), eq(backgroundJobs.workerId, worker())));
    const gone = and(eq(backgroundJobs.status, "RUNNING"), or(isNull(backgroundJobs.heartbeatAt), lt(backgroundJobs.heartbeatAt, new Date(+now - STALE_MS))), or(isNull(backgroundJobs.workerId), sql`${backgroundJobs.workerId} <> ${worker()}`));
    // trop de reprises : arrêt en échec
    await db.update(backgroundJobs).set({ status: "FAILED", isError: true, message: "Interrompue à plusieurs reprises (le serveur s'est arrêté pendant son exécution). Relancez-la.", finishedAt: now, input: null })
      .where(and(gone, sql`${backgroundJobs.attempts} >= ${MAX_ATTEMPTS}`));
    // reprise : la tâche repart de son début (les lectures et revues sont rejouables)
    await db.update(backgroundJobs).set({ status: "QUEUED", workerId: null, heartbeatAt: null, stepIndex: -1 }).where(gone);
    // étape bloquée trop longtemps
    await db.update(backgroundJobs).set({ status: "FAILED", isError: true, message: "Cette tâche n'a plus avancé depuis trop longtemps : elle a été arrêtée. Rien n'a été modifié de façon partielle côté service externe ; relancez-la.", finishedAt: now, input: null })
      .where(and(eq(backgroundJobs.status, "RUNNING"), lt(backgroundJobs.stepAt, new Date(+now - jobsTimeoutSeconds() * 1000))));
  } catch (e) { console.error("[tâches]", e instanceof Error ? e.message : e); }
  await pump();
}

/** Démarrage du serveur : entretien régulier et signe de vie. Appelé une fois (instrumentation). */
export function startJobs(): void {
  if (g.__nsJobsTimers) return;
  g.__nsJobsTimers = true;
  void sweep();
  setInterval(() => { void sweep(); }, HEARTBEAT_MS).unref?.();
}

const view = (j: Pick<Job, "id" | "type" | "label" | "status" | "steps" | "stepIndex" | "message" | "isError">): JobView => ({ id: j.id, type: j.type as JobType, label: j.label, status: j.status as JobStatus, steps: j.steps, stepIndex: j.stepIndex, message: j.message, isError: j.isError });

/** Tâches de cette personne : en cours, et terminées dont la fin n'a pas encore été montrée. */
export async function jobsFor(tenantId: string, userId: string, now = new Date()): Promise<JobView[]> {
  // colonnes de la vue seulement : le texte d'un relevé (`input`) ne quitte pas la base à chaque affichage
  const rows = await db.select({ id: backgroundJobs.id, type: backgroundJobs.type, label: backgroundJobs.label, status: backgroundJobs.status, steps: backgroundJobs.steps, stepIndex: backgroundJobs.stepIndex, message: backgroundJobs.message, isError: backgroundJobs.isError }).from(backgroundJobs).where(and(eq(backgroundJobs.tenantId, tenantId), eq(backgroundJobs.userId, userId),
    or(inArray(backgroundJobs.status, ["QUEUED", "RUNNING"]), and(isNotNull(backgroundJobs.finishedAt), isNull(backgroundJobs.seenAt), gte(backgroundJobs.finishedAt, new Date(+now - UNSEEN_KEEP_MS))))))
    .orderBy(desc(backgroundJobs.createdAt)).limit(20);
  return rows.map(view);
}

/** La fin de ces tâches a été montrée : elle ne sera plus annoncée, sur aucun appareil. Seules celles de cette personne et terminées sont touchées. */
export async function markSeen(tenantId: string, userId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.update(backgroundJobs).set({ seenAt: new Date() }).where(and(eq(backgroundJobs.tenantId, tenantId), eq(backgroundJobs.userId, userId), inArray(backgroundJobs.id, ids.slice(0, 50)), inArray(backgroundJobs.status, ["SUCCEEDED", "FAILED"])));
}

export { isActive };
