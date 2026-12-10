/**
 * Surveillance d'exploitation (US-120) : toutes les 5 minutes (OPS_WATCH_EVERY_MS), évalue l'instantané de santé, ouvre ou résout les alertes d'exploitation,
 * envoie les e-mails en attente et purge les vieux battements. Elle bat elle-même (tâche « ops-watch », mesure de disponibilité).
 * Un seul passage à la fois par serveur ; plusieurs serveurs sans risque (une seule alerte par clé).
 */
import { applyOpsActions, notifyPending, openPlatformAlertKeys } from "@/lib/services/platform-alerts";
import { purgeHeartbeats, trackJob } from "./heartbeat";
import { log } from "./logger";
import { decideOps } from "./ops-rules";
import { collectSnapshot } from "./snapshot";

const g = globalThis as unknown as { __nsOpsWatchBusy?: boolean; __nsOpsPurgedAt?: number };
const PURGE_EVERY_MS = 6 * 3600_000;

export async function runOpsWatch(now = new Date()): Promise<{ opened: number; resolved: number; notified: number; late: number; purged: number }> {
  const snapshot = await collectSnapshot(now);
  const actions = decideOps(snapshot, await openPlatformAlertKeys());
  const { opened, resolved } = await applyOpsActions(actions, now);
  const notified = await notifyPending(now);
  let purged = 0;
  if (!g.__nsOpsPurgedAt || +now - g.__nsOpsPurgedAt >= PURGE_EVERY_MS) { g.__nsOpsPurgedAt = +now; purged = await purgeHeartbeats(now); }
  return { opened, resolved, notified, late: snapshot.jobs.filter((j) => j.state === "late").length, purged };
}

/** Passage planifié : avec battement, verrou local, et jamais d'exception (une erreur est journalisée, le passage suivant réessaie). */
export async function runOpsWatchTick(now = new Date()): Promise<Awaited<ReturnType<typeof runOpsWatch>> | null> {
  if (g.__nsOpsWatchBusy) return null;
  g.__nsOpsWatchBusy = true;
  try { return await trackJob("ops-watch", () => runOpsWatch(now)); }
  catch (e) { log.error("surveillance d'exploitation en échec", { err: e }); return null; }
  finally { g.__nsOpsWatchBusy = false; }
}
