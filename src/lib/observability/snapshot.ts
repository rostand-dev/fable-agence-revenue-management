/**
 * Instantané de santé de la plateforme (US-120), en compteurs seuls : jamais de nom de propriétaire, de logement ni de clé.
 * Sert à /api/health (résumé public, sans détail), à l'écran « Santé de la plateforme » et aux alertes d'exploitation (ops-watch.ts).
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { platformIngestionBacklog } from "@/lib/services/ingestion-errors";
import { beatSummaries } from "./heartbeat";
import { count5xx } from "./http-errors";
import { jobsCatalog } from "./catalog";
import { jobHealth, type JobHealth } from "./jobs";
import { OPS_THRESHOLDS } from "./ops-rules";

/** Démarrage de ce processus : les tâches repartent de là pour le calcul du retard (voir jobs.ts). */
const gb = globalThis as unknown as { __nsBootedAt?: Date };
/** Sur globalThis : l'instrumentation et les pages peuvent charger ce module deux fois et doivent se reconnaître comme un seul processus. */
export const bootedAt: Date = (gb.__nsBootedAt ??= new Date());

export type FailingIntegrations = { superhote: number; pricelabs: number };
export type OpsSnapshot = {
  jobs: JobHealth[];
  ingestion: { pending: number; abandoned: number };
  failing: FailingIntegrations;
  http5xx: number;
};

/**
 * Logements dont la dernière lecture est en échec avec au moins INTEGRATION_FAILURE_STREAK échecs consécutifs (série comptée par la planification, cadence.failures).
 * Les logements de démonstration ne comptent pas : ils ne se connectent à rien.
 */
export async function failingIntegrations(): Promise<FailingIntegrations> {
  const n = OPS_THRESHOLDS.integrationFailureStreak;
  const r = await db.execute(sql`select
    count(*) filter (where superhote->'lastSync'->>'ok' = 'false' and coalesce((cadence->'failures'->'sh'->>'n')::int, 0) >= ${n})::int as superhote,
    count(*) filter (where pricelabs->'lastSync'->>'ok' = 'false' and coalesce((cadence->'failures'->'pl'->>'n')::int, 0) >= ${n})::int as pricelabs
    from properties where not is_demo`);
  const row = ((r as unknown as { rows?: Record<string, number>[] }).rows ?? (r as unknown as Record<string, number>[]))[0] ?? {};
  return { superhote: Number(row.superhote ?? 0), pricelabs: Number(row.pricelabs ?? 0) };
}

export async function collectSnapshot(now = new Date(), env: Record<string, string | undefined> = process.env): Promise<OpsSnapshot> {
  const [beats, ingestion, failing] = await Promise.all([beatSummaries(now), platformIngestionBacklog(now), failingIntegrations()]);
  return {
    jobs: jobsCatalog(env).map((d) => jobHealth(d, beats.get(d.name), now, bootedAt)),
    ingestion, failing, http5xx: count5xx(OPS_THRESHOLDS.http5xxWindowMs, now),
  };
}
