import { ensureMigrated } from "@/db";
import { runDue } from "@/lib/services/scheduler";
import { executionWatchEveryMs, runExecutionSlowTick, runExecutionWatchTick } from "@/lib/services/execution-alerts";
import { startJobs } from "@/lib/services/jobs";
import { ensureDemoAccount } from "@/lib/services/demo-account";
import { installLogMasking } from "@/lib/privacy/pii";
import { runLlmSyncIfDue, runObservedSuspension } from "@/lib/llm-registry/job";

/** Démarrage du serveur : migrations, puis planification interne — lectures et revues de chaque logement à son rythme. */
export async function start() {
  // US-034 : avant tout autre journal, pour qu'aucune donnée personnelle (e-mail, téléphone, IBAN, carte, secret) n'atteigne les logs du serveur
  installLogMasking();
  if (!process.env.DATABASE_URL) return;
  try { await ensureMigrated(); } catch (e) { console.error("[démarrage] migrations en échec", e); return; }
  // Preview uniquement (DEMO_ACCOUNT_ENABLED + domaine autorisé) ; un échec ne doit jamais empêcher le démarrage.
  try { await ensureDemoAccount(); } catch (e) { console.error("[compte démo] échec", e); }
  // tâches en arrière-plan lancées depuis l'écran : reprise de celles qu'un arrêt du serveur a interrompues, puis entretien régulier
  startJobs();
  const tick = () => runDue().catch((e) => console.error("[planificateur]", e));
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
  // Registre LLM (prix et disponibilité des modèles) : une passe au démarrage puis un contrôle horaire ; ne synchronise que si la dernière passe est assez ancienne (LLM_SYNC_INTERVAL_HOURS, 0 = désactivé).
  const llmSync = () => runLlmSyncIfDue().then(() => runObservedSuspension()).catch((e) => console.error("[registre LLM]", e));
  setTimeout(llmSync, 45_000);
  setInterval(llmSync, 60 * 60_000);
}
