/** Catalogue des tâches planifiées (US-120) : noms, libellés, cadences attendues. Séparé de jobs.ts (pur) car il lit la configuration des services qui, eux, écrivent des battements. */
import { executionWatchEveryMs } from "@/lib/services/execution-alerts";
import { syncIntervalHours } from "@/lib/llm-registry/config";
import { OPS_WATCH_EVERY_MS, type JobDef } from "./jobs";

type Env = Record<string, string | undefined>;
/** Cadences lues dans la configuration au moment de l'appel (EXECUTION_WATCH_MINUTES, LLM_SYNC_INTERVAL_HOURS). */
export function jobsCatalog(env: Env = process.env): JobDef[] {
  const watch = executionWatchEveryMs(env.EXECUTION_WATCH_MINUTES);
  return [
    { name: "scheduler", label: "Planificateur des lectures et revues", everyMs: 15 * 60_000, enabled: true, critical: true },
    { name: "execution-watch", label: "Surveillance d'exécution (détection)", everyMs: watch, enabled: true, critical: true },
    { name: "execution-notify", label: "Surveillance d'exécution (relances d'e-mail)", everyMs: watch, enabled: true, critical: false },
    { name: "execution-drift", label: "Surveillance d'exécution (dérive PriceLabs)", everyMs: watch, enabled: true, critical: false },
    { name: "llm-sync", label: "Synchronisation du registre des modèles LLM", everyMs: 60 * 60_000, enabled: syncIntervalHours(env) > 0, critical: false },
    { name: "retention", label: "Conservation des données personnelles (RGPD)", everyMs: 60 * 60_000, enabled: true, critical: false },
    { name: "ops-watch", label: "Surveillance d'exploitation", everyMs: OPS_WATCH_EVERY_MS, enabled: true, critical: false },
  ];
}
