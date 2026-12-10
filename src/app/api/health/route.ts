import { sql } from "drizzle-orm";
import { db, ensureMigrated } from "@/db";
import { isolationStatus, rlsRequired } from "@/db/tenant";
import { healthDetails } from "@/lib/observability/health";

export const dynamic = "force-dynamic";

/** Commit déployé (APP_COMMIT, sinon SOURCE_COMMIT de Coolify) : la CI s'en sert pour savoir que la Preview a fini de se mettre à jour. Absent = null. */
const deployedCommit = () => (process.env.APP_COMMIT || process.env.SOURCE_COMMIT || "").trim() || null;
/**
 * Contrôle de santé, ouvert sans session (HEALTHCHECK Docker, Coolify, CI Preview). Champs historiques inchangés : `status`, `tenantIsolation`, `commit`, code 503 si la base
 * ou l'isolation exigée manque. US-120 y ajoute `database`, `migrations` et `summary` (tâches planifiées, file d'ingestion, intégrations en échec répété, alertes ouvertes) :
 * des compteurs, sans détail par propriétaire. Un retard de tâche ou une alerte n'abaisse PAS le code HTTP (un conteneur déclaré « unhealthy » serait retiré de Traefik) :
 * `summary.level` le dit (ok, warning, critical) et les alertes d'exploitation préviennent l'exploitant. Détail dans docs/observabilite.md.
 */
export async function GET() {
  try {
    await ensureMigrated(); await db.execute(sql`select 1`);
    const tenantIsolation = await isolationStatus();
    // isolation exigée (TENANT_RLS=on) mais absente : l'instance ne doit pas être déclarée saine
    if (rlsRequired() && tenantIsolation !== "enforced") return Response.json({ status: "degraded", tenantIsolation }, { status: 503 });
    const { migrations, summary } = await healthDetails().catch(() => ({ migrations: null, summary: null }));
    return Response.json({ status: "ok", tenantIsolation, commit: deployedCommit(), database: "ok", migrations, summary });
  } catch { return Response.json({ status: "degraded" }, { status: 503 }); }
}
