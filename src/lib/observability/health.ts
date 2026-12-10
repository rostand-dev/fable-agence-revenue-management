/**
 * Santé de la plateforme (US-120). /api/health est ouvert sans session : il n'expose que `summary.level` (ok, warning, critical). Le détail (tâches, file d'ingestion, intégrations,
 * alertes, migrations appliquées/attendues) n'est lu que par l'écran exploitant /parametres/sante (collectSnapshot, migrationsStatus), derrière la session et LLM_ADMIN_EMAILS.
 * Niveau et isolation sont mis en cache 5 secondes par processus : le HEALTHCHECK Docker (30 s), Coolify et la CI interrogent la route souvent, et elle ne doit rien coûter.
 */
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { isolationStatus } from "@/db/tenant";
import { listPlatformAlerts } from "@/lib/services/platform-alerts";
import { type JobState } from "./jobs";
import { overallLevel } from "./ops-rules";
import { collectSnapshot } from "./snapshot";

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

export type HealthLevel = "ok" | "warning" | "critical";

/** Niveau global (tâches en retard, file d'ingestion, intégrations, alertes ouvertes) : la seule donnée de santé « détaillée » que /api/health rend publique. */
export async function computeLevel(now = new Date()): Promise<HealthLevel> {
  const [s, alerts] = await Promise.all([collectSnapshot(now), listPlatformAlerts(0)]);
  return overallLevel(s, alerts.open);
}

const TTL_MS = 5000;
type Cached<T> = { at: number; value: Promise<T> };
const g = globalThis as unknown as { __nsHealthLevel?: Cached<HealthLevel | null>; __nsIsolation?: Cached<string> };
/**
 * Garde la PROMESSE (pas la valeur) pendant TTL_MS : une rafale de sondes (HEALTHCHECK, Coolify, CI, un client malveillant) partage un seul calcul en cours au lieu d'en lancer un par requête
 * (anti-ruée). Un échec n'est pas gardé : l'appel suivant recalcule.
 */
function cachedPromise<T>(slot: "__nsHealthLevel" | "__nsIsolation", compute: () => Promise<T>, now: number): Promise<T> {
  const c = g[slot] as Cached<T> | undefined;
  if (c && now - c.at < TTL_MS) return c.value;
  const value = compute();
  const entry: Cached<T> = { at: now, value };
  (g as Record<string, unknown>)[slot] = entry;
  value.catch(() => { if ((g as Record<string, unknown>)[slot] === entry) (g as Record<string, unknown>)[slot] = undefined; });
  return value;
}

/** Niveau de santé pour /api/health, en cache de 5 secondes par processus. Une erreur ne rend pas l'instance « malade » : le niveau vaut alors null. */
export const healthLevel = (now = Date.now()): Promise<HealthLevel | null> =>
  cachedPromise("__nsHealthLevel", () => computeLevel(new Date(now)).catch(() => null), now);
/** Statut d'isolation entre propriétaires (requête en base), en cache de 5 secondes par processus. */
export const cachedIsolationStatus = (now = Date.now()): Promise<string> => cachedPromise("__nsIsolation", () => isolationStatus(), now);
/** Vide les deux caches (tests). */
export const resetHealthCache = (): void => { g.__nsHealthLevel = undefined; g.__nsIsolation = undefined; };
