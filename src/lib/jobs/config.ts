/** Réglages des tâches en arrière-plan, lus dans l'environnement (valeur vide, non entière ou hors plage : défaut). */
const intIn = (raw: string | undefined, def: number, min: number, max: number): number => {
  const v = (raw ?? "").trim();
  if (!/^\d+$/.test(v)) return def;
  const n = Number(v);
  return n >= min && n <= max ? n : def;
};

export const JOBS_DEFAULTS = { pollMs: 2000, maxConcurrency: 2, timeoutSeconds: 300 } as const;

/** Intervalle de relecture de l'avancement par l'écran, en millisecondes (250 à 60 000). */
export const jobsPollMs = (env: Record<string, string | undefined> = process.env) => intIn(env.JOBS_POLL_INTERVAL_MS, JOBS_DEFAULTS.pollMs, 250, 60_000);
/** Nombre maximal de tâches qui s'exécutent en même temps sur tout le serveur (1 à 20). */
export const jobsMaxConcurrency = (env: Record<string, string | undefined> = process.env) => intIn(env.JOBS_MAX_CONCURRENCY, JOBS_DEFAULTS.maxConcurrency, 1, 20);
/** Durée sans changement d'étape au-delà de laquelle une tâche est déclarée en échec, en secondes (10 à 86 400). */
export const jobsTimeoutSeconds = (env: Record<string, string | undefined> = process.env) => intIn(env.JOBS_TIMEOUT_SECONDS, JOBS_DEFAULTS.timeoutSeconds, 10, 86_400);
