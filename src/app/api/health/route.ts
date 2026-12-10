import { sql } from "drizzle-orm";
import { db, ensureMigrated } from "@/db";
import { rlsRequired } from "@/db/tenant";
import { cachedIsolationStatus, healthLevel } from "@/lib/observability/health";

export const dynamic = "force-dynamic";

/** Jamais mis en cache par un intermédiaire (Traefik, CDN, navigateur) : une sonde doit voir l'état du moment. */
const NO_STORE = { "Cache-Control": "no-store" };

/** Commit déployé (APP_COMMIT, sinon SOURCE_COMMIT de Coolify) : la CI s'en sert pour savoir que la Preview a fini de se mettre à jour. Absent = null. */
const deployedCommit = () => (process.env.APP_COMMIT || process.env.SOURCE_COMMIT || "").trim() || null;
/**
 * Contrôle de santé, ouvert sans session (HEALTHCHECK Docker, Coolify, CI Preview). Champs historiques inchangés : `status`, `tenantIsolation`, `commit`, code 503 si la base
 * ou l'isolation exigée manque. US-120 y ajoute `database` et `summary.level` (ok, warning, critical) et rien d'autre : le détail (tâches, file d'ingestion, intégrations, alertes,
 * migrations) est réservé à l'exploitant, dans Paramètres › Santé de la plateforme. Un retard de tâche ou une alerte n'abaisse PAS le code HTTP (un conteneur déclaré « unhealthy »
 * serait retiré de Traefik) : `summary.level` le dit et les alertes d'exploitation préviennent l'exploitant. Détail dans docs/observabilite.md.
 */
export async function GET() {
  try {
    await ensureMigrated(); await db.execute(sql`select 1`);
    const tenantIsolation = await cachedIsolationStatus();
    // isolation exigée (TENANT_RLS=on) mais absente : l'instance ne doit pas être déclarée saine
    if (rlsRequired() && tenantIsolation !== "enforced") return Response.json({ status: "degraded", tenantIsolation }, { status: 503, headers: NO_STORE });
    const level = await healthLevel();
    return Response.json({ status: "ok", tenantIsolation, commit: deployedCommit(), database: "ok", summary: level ? { level } : null }, { headers: NO_STORE });
  } catch { return Response.json({ status: "degraded" }, { status: 503, headers: NO_STORE }); }
}
