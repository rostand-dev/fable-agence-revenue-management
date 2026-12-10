/**
 * Résumé de santé de /api/health (US-120) : base, migrations, tâches planifiées, file d'ingestion, intégrations en échec répété, alertes ouvertes.
 * Compteurs et états seulement : ni nom de propriétaire ou de logement, ni message d'erreur, ni secret (la route est ouverte sans session).
 * Mis en cache 5 secondes par processus : le HEALTHCHECK Docker (30 s), Coolify et la CI interrogent la route souvent, et le résumé ne doit rien coûter.
 */
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { listPlatformAlerts } from "@/lib/services/platform-alerts";
import { type JobState } from "./jobs";
import { overallLevel } from "./ops-rules";
import { collectSnapshot } from "./snapshot";

export type HealthSummary = {
  level: "ok" | "warning" | "critical";
  jobs: { name: string; state: JobState; everySeconds: number; lastOkAgeSeconds: number | null; lateBySeconds: number }[];
  ingestionQueue: { pending: number; abandoned: number };
  integrations: { superhote: { failingProperties: number }; pricelabs: { failingProperties: number } };
  openAlerts: number;
};
export type MigrationsStatus = { upToDate: boolean; applied: number; expected: number };

let journalCount: number | null = null;
/** Nombre de migrations du dépôt (drizzle/meta/_journal.json), lu une fois. */
function expectedMigrations(): number {
  if (journalCount === null) journalCount = (JSON.parse(fs.readFileSync(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;
  return journalCount;
}
export async function migrationsStatus(): Promise<MigrationsStatus> {
  const r = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
  const applied = Number(((r as unknown as { rows?: { n: number }[] }).rows ?? (r as unknown as { n: number }[]))[0]?.n ?? 0), expected = expectedMigrations();
  return { upToDate: applied >= expected, applied, expected };
}

export async function computeSummary(now = new Date()): Promise<HealthSummary> {
  const [s, alerts] = await Promise.all([collectSnapshot(now), listPlatformAlerts(0)]);
  return {
    level: overallLevel(s, alerts.open),
    jobs: s.jobs.map((j) => ({ name: j.name, state: j.state, everySeconds: Math.round(j.everyMs / 1000), lastOkAgeSeconds: j.lastOkAt ? Math.round((+now - +j.lastOkAt) / 1000) : null, lateBySeconds: Math.round(j.lateByMs / 1000) })),
    ingestionQueue: s.ingestion,
    integrations: { superhote: { failingProperties: s.failing.superhote }, pricelabs: { failingProperties: s.failing.pricelabs } },
    openAlerts: alerts.open.length,
  };
}

const TTL_MS = 5000;
const g = globalThis as unknown as { __nsHealthCache?: { at: number; value: { migrations: MigrationsStatus; summary: HealthSummary | null } } };
/** Migrations et résumé, mis en cache. Une erreur du résumé ne rend pas l'instance « malade » : `summary` vaut alors null. */
export async function healthDetails(now = Date.now()): Promise<{ migrations: MigrationsStatus; summary: HealthSummary | null }> {
  const c = g.__nsHealthCache;
  if (c && now - c.at < TTL_MS) return c.value;
  const [migrations, summary] = await Promise.all([migrationsStatus(), computeSummary(new Date(now)).catch(() => null)]);
  const value = { migrations, summary };
  g.__nsHealthCache = { at: now, value };
  return value;
}
