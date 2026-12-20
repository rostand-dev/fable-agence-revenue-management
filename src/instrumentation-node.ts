import { ensureMigrated } from "@/db";
import { runDue } from "@/lib/services/scheduler";
import { runRetentionTick } from "@/lib/services/retention";
import { executionWatchEveryMs, runExecutionSlowTick, runExecutionWatchTick } from "@/lib/services/execution-alerts";
import { startJobs } from "@/lib/services/jobs";
import { ensureDemoAccount } from "@/lib/services/demo-account";
import { installLogMasking } from "@/lib/privacy/pii";
import { runLlmSyncIfDue, runObservedSuspension } from "@/lib/llm-registry/job";
import { installStructuredConsole, log } from "@/lib/observability/logger";
import { closeInterruptedRuns, trackJob } from "@/lib/observability/heartbeat";
import { record5xx } from "@/lib/observability/http-errors";
import { CLIENT_REQUEST_ID_HEADER, isServerRequestId, REQUEST_ID_HEADER } from "@/lib/observability/request-id";
import { runOpsWatchTick } from "@/lib/observability/ops-watch";
import { bootedAt } from "@/lib/observability/snapshot";
import { OPS_WATCH_EVERY_MS } from "@/lib/observability/jobs";
import { syncIntervalHours } from "@/lib/llm-registry/config";
import { blockingProblems, startupProblems } from "@/lib/startup-checks";
import { purgeOldAttempts } from "@/lib/rate-limit";

/** Erreur serveur rapportée par Next (onRequestError) : journal structuré avec l'identifiant de requête, et compte pour l'alerte de rafale de 5xx. */
export function reportRequestError(err: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }, context: { routerKind: string; routePath: string; routeType: string }) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const id = one(request.headers[REQUEST_ID_HEADER]), clientId = one(request.headers[CLIENT_REQUEST_ID_HEADER]);
  record5xx();
  log.error("erreur serveur", { requestId: isServerRequestId(id) ? id : undefined, clientRequestId: clientId, method: request.method, path: request.path.split("?")[0], routeType: context.routeType, routePath: context.routePath, err });
}

/**
 * NS_BACKGROUND_DISABLED : « 1 » coupe toute la planification interne de CETTE instance (tâches lancées depuis l'écran, planificateur, surveillance d'exécution et de dérive,
 * conservation des données, registre LLM, surveillance d'exploitation). Les migrations et le nettoyage des battements restent faits. Absente, vide ou autre valeur : tout tourne.
 * Sert à une seconde instance sur une base partagée (E2E, playwright.config.ts) : une seule instance fait le travail de fond.
 */
export const backgroundDisabled = (env: string | undefined = process.env.NS_BACKGROUND_DISABLED): boolean => (env ?? "").trim() === "1";

/** Démarrage du serveur : migrations, puis planification interne — lectures et revues de chaque logement à son rythme. */
export async function start() {
  // US-034 : avant tout autre journal, pour qu'aucune donnée personnelle (e-mail, téléphone, IBAN, carte, secret) n'atteigne les logs du serveur
  installLogMasking();
  // US-120 : tout console.* devient une ligne JSON (niveau, horodatage, message, requestId/job…), toujours masquée ; niveau réglé par LOG_LEVEL
  installStructuredConsole();
  log.info("démarrage du serveur", { node: process.version, commit: (process.env.APP_COMMIT || process.env.SOURCE_COMMIT || "").trim() || null, logLevel: process.env.LOG_LEVEL?.trim() || "info" });
  // SEC-004 : configuration dangereuse en production. Une erreur bloquante arrête le démarrage (sauf STARTUP_CHECKS=warn) ; le reste est journalisé.
  const problems = startupProblems();
  for (const p of problems) (p.level === "error" ? log.error : log.warn)(`configuration : ${p.message}`);
  const blocking = blockingProblems(problems);
  if (blocking.length) throw new Error(`Démarrage refusé : ${blocking.map((p) => p.message).join(" ")} (STARTUP_CHECKS=warn lève ce blocage temporairement.)`);
  if (!process.env.DATABASE_URL) return;
  try { await ensureMigrated(); } catch (e) {
    // base absente au démarrage : on retente (attente croissante, plafonnée) au lieu de laisser les tâches planifiées à l'arrêt jusqu'au prochain redémarrage
    console.error("[démarrage] migrations en échec", e);
    scheduleMigrationRetry(1);
    return;
  }
  await startBackgroundOnce();
}

/** Délai avant la nouvelle tentative de migration : 5 s, 10 s, 20 s… plafonné à 1 min (la reprise des tâches ne doit pas attendre longtemps une fois la base revenue). */
export const migrationRetryDelayMs = (attempt: number): number => Math.min(5_000 * 2 ** Math.max(0, attempt - 1), 60_000);

function scheduleMigrationRetry(attempt: number) {
  const t = setTimeout(async () => {
    try { await ensureMigrated(); } catch (e) { console.error(`[démarrage] migrations toujours en échec (tentative ${attempt})`, e); scheduleMigrationRetry(attempt + 1); return; }
    log.info("migrations appliquées après nouvelle tentative", { attempt });
    await startBackgroundOnce();
  }, migrationRetryDelayMs(attempt));
  t.unref?.();
}

let backgroundStarted = false;
/** Une seule fois par processus, et jamais une erreur de démarrage non rattrapée. */
async function startBackgroundOnce() {
  if (backgroundStarted) return;
  backgroundStarted = true;
  try { await startBackground(); } catch (e) { console.error("[démarrage] planification interne en échec", e); }
}

/** Tout ce qui suit des migrations réussies : nettoyage des battements, compte de démo, puis planification interne. */
async function startBackground() {
  try { await closeInterruptedRuns(bootedAt); } catch (e) { console.error("[démarrage] battements non nettoyés", e); }
  // Preview uniquement (DEMO_ACCOUNT_ENABLED + domaine autorisé) ; un échec ne doit jamais empêcher le démarrage.
  try { await ensureDemoAccount(); } catch (e) { console.error("[compte démo] échec", e); }
  if (backgroundDisabled()) { log.info("travail de fond désactivé sur cette instance (NS_BACKGROUND_DISABLED=1)"); return; }
  // tâches en arrière-plan lancées depuis l'écran : reprise de celles qu'un arrêt du serveur a interrompues, puis entretien régulier
  startJobs();
  // US-120 : chaque passage de chaque tâche planifiée laisse un battement (début, fin, durée, résultat, erreur) lu par /api/health, l'écran de santé et les alertes d'exploitation
  const tick = () => trackJob("scheduler", () => runDue()).catch((e) => console.error("[planificateur]", e));
  setTimeout(tick, 20_000);
  setInterval(tick, 15 * 60_000);
  // US-094 : surveillance des alertes d'exécution, tâche à part (cadence EXECUTION_WATCH_MINUTES, 5 min par défaut) : action bloquée > 8 min + cadence ≤ 15 min au pire
  // détection rapide (base seule, verrou propre) ; dérive et relances d'e-mail (appels réseau, budget de 90 s, verrous propres) dans une tâche séparée : elles ne retardent jamais la détection
  const watch = () => { void runExecutionWatchTick(); };
  const watchSlow = () => { void runExecutionSlowTick(); };
  setTimeout(watch, 10_000);
  setInterval(watch, executionWatchEveryMs());
  setTimeout(watchSlow, 12_000);
  setInterval(watchSlow, executionWatchEveryMs());
  // US-123 : conservation des données personnelles, tâche à part du planificateur (battement `retention`) : un contrôle par heure, un vrai passage par jour au plus (verrou en base)
  const retention = () => trackJob("retention", () => runRetentionTick()).catch((e) => console.error("[conservation]", e instanceof Error ? e.message : e));
  setTimeout(retention, 90_000);
  setInterval(retention, 60 * 60_000);
  // tentatives de connexion, de chat et de webhook : les lignes de plus de 24 h ne servent plus (la table grossit à chaque appel non authentifié)
  setInterval(() => { purgeOldAttempts().catch((e) => console.error("[tentatives] purge impossible", e)); }, 60 * 60_000);
  // Registre LLM (prix et disponibilité des modèles) : une passe au démarrage puis un contrôle horaire ; ne synchronise que si la dernière passe est assez ancienne (LLM_SYNC_INTERVAL_HOURS, 0 = désactivé).
  const llmSync = () => (syncIntervalHours() > 0 ? trackJob("llm-sync", () => runLlmSyncIfDue().then(() => runObservedSuspension())) : Promise.resolve()).catch((e) => console.error("[registre LLM]", e));
  setTimeout(llmSync, 45_000);
  setInterval(llmSync, 60 * 60_000);
  // US-120 : surveillance d'exploitation (alertes pour l'exploitant, purge des battements) ; son propre battement sert de mesure de disponibilité
  const ops = () => { void runOpsWatchTick(); };
  setTimeout(ops, 15_000);
  setInterval(ops, OPS_WATCH_EVERY_MS);
}
