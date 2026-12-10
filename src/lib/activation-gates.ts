import { createHash } from "node:crypto";
import { floorGrid } from "./engine/economics";
import { seasonalFloorGrid } from "./engine/seasons";
import type { EconomicModel } from "./engine/types";

/**
 * Conditions d'activation tirées du blueprint (§6.1, §18.3) : observation d'une durée minimale configurable (14 jours par défaut), floors validés par une personne,
 * échantillon de réservations rapproché. Une information inconnue ne valide jamais une condition.
 */
export const SHADOW_MIN_DAYS_DEFAULT = 14;
export const SHADOW_MIN_DAYS_MAX = 90;
/**
 * Durée minimale d'observation avant activation, en jours : variable ACTIVATION_SHADOW_MIN_DAYS (14 par défaut, de 0 à 90).
 * Une valeur absente, vide, non entière ou hors plage revient à 14 : une faute de frappe ne doit jamais raccourcir l'observation.
 * 0 supprime le délai (la date de lancement doit toujours être connue).
 */
export function shadowMinDays(raw: string | undefined = process.env.ACTIVATION_SHADOW_MIN_DAYS): number {
  const v = (raw ?? "").trim();
  if (!/^\d+$/.test(v)) return SHADOW_MIN_DAYS_DEFAULT;
  const n = Number(v);
  return n <= SHADOW_MIN_DAYS_MAX ? n : SHADOW_MIN_DAYS_DEFAULT;
}
export const RECONCILIATION_MIN_SAMPLE = 10;
export const RECONCILIATION_MAX_GAP_PCT = 1;
export const FLOOR_LOS = [2, 7, 28] as const;
const DAY = 86_400_000;

export type ShadowState = { status: "OK" | "WAITING" | "UNKNOWN"; days: number | null; readyAt: string | null; minDays: number };
/** Durée d'observation écoulée depuis le lancement (`onboarding.completedAt`). */
export function shadowState(completedAt: string | null | undefined, now = Date.now(), minDays = shadowMinDays()): ShadowState {
  const t = completedAt ? Date.parse(completedAt) : NaN;
  if (!Number.isFinite(t)) return { status: "UNKNOWN", days: null, readyAt: null, minDays };
  const days = Math.max(0, Math.floor((now - t) / DAY));
  const readyAt = new Date(t + minDays * DAY).toISOString();
  return { status: now - t >= minDays * DAY ? "OK" : "WAITING", days, readyAt, minDays };
}

/** Empreinte de la grille de planchers (canal × 2/7/28 nuits) : change dès qu'un coût, une commission ou une contribution change. `null` si le modèle est incomplet. */
export function floorFingerprint(m: EconomicModel): string | null {
  try {
    const grid = floorGrid(m, [...FLOOR_LOS]).map((g) => [g.channel, g.nights, g.hardCents, g.strategyCents]).sort((a, b) => (a[0] as string).localeCompare(b[0] as string) || (a[1] as number) - (b[1] as number)); // ordre canonique : ne dépend pas de l'ordre des clés du modèle
    if (!grid.length || grid.some((g) => !Number.isFinite(g[2] as number) || !Number.isFinite(g[3] as number))) return null;
    // Sans saison, l'empreinte reste celle d'avant l'US-052 (les validations existantes restent valables) ; avec saisons, la grille saisonnière entre dans l'empreinte.
    const seasonal = (m.seasons ?? []).length ? seasonalFloorGrid(m, [...FLOOR_LOS]).flatMap((g) => g.seasons.map((s) => { const d = (m.seasons ?? []).find((x) => x.id === s.seasonId)!; return [g.channel, g.nights, s.seasonId, s.strategyCents, d.from, d.to, d.label]; })).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || (a[1] as number) - (b[1] as number) || String(a[2]).localeCompare(String(b[2]))) : null;
    if (seasonal && seasonal.some((x) => !Number.isFinite(x[3] as number))) return null;
    return createHash("sha256").update(JSON.stringify(seasonal ? { grid, seasonal } : grid)).digest("hex").slice(0, 32);
  } catch { return null; }
}

export type FloorsState = { status: "OK" | "NONE" | "STALE" | "INCOMPLETE"; by: string | null; at: string | null };
export type ValidationRow = { fingerprint: string | null; validatedByName: string; createdAt: string };
export function floorsState(latest: ValidationRow | null, currentFingerprint: string | null): FloorsState {
  if (currentFingerprint === null) return { status: "INCOMPLETE", by: null, at: null };
  if (!latest) return { status: "NONE", by: null, at: null };
  return { status: latest.fingerprint === currentFingerprint ? "OK" : "STALE", by: latest.validatedByName, at: latest.createdAt };
}

/** Attestation enregistrée avant l'import des relevés (saisie manuelle, plus proposée depuis US-054) : encore lue tant qu'aucun relevé n'est importé. */
export type ReconciliationInput = { sampleSize: number; maxGapPct: number; source: string; note: string | null };
export type ReconciliationState = {
  /** `NOT_REQUIRED` : logement non pilote sans aucun rapprochement (US-054, lot 3) ; `NONE` reste « exigé mais absent ». */
  status: "OK" | "NONE" | "NOT_REQUIRED" | "TOO_SMALL" | "GAP" | "UNKNOWN"; sampleSize: number | null; maxGapPct: number | null; by: string | null; at: string | null;
  /** Calculé sur les relevés importés (absent : ancienne saisie manuelle). */
  computed?: { gaps: number; unknown: number; channels: string[]; missing?: { channel: string; stays: number }[] };
};
export function reconciliationState(latest: { payload: Partial<ReconciliationInput>; validatedByName: string; createdAt: string } | null): ReconciliationState {
  if (!latest) return { status: "NONE", sampleSize: null, maxGapPct: null, by: null, at: null };
  const { sampleSize, maxGapPct } = latest.payload;
  const base = { sampleSize: sampleSize ?? null, maxGapPct: maxGapPct ?? null, by: latest.validatedByName, at: latest.createdAt };
  if (typeof sampleSize !== "number" || typeof maxGapPct !== "number") return { ...base, status: "NONE" };
  if (sampleSize < RECONCILIATION_MIN_SAMPLE) return { ...base, status: "TOO_SMALL" };
  if (maxGapPct > RECONCILIATION_MAX_GAP_PCT) return { ...base, status: "GAP" };
  return { ...base, status: "OK" };
}

/**
 * Applique le marqueur « logement pilote » (`properties.reconciliation_required`) à l'état du rapprochement. Pour un pilote, l'état est inchangé.
 * Pour un non-pilote, « aucun rapprochement » (`NONE`) devient `NOT_REQUIRED` : ce n'est plus une absence à corriger. Un rapprochement réellement
 * fait (relevés importés, même en écart ou trop petit) garde son état : il reste informatif et son résultat s'affiche comme avant.
 */
export function withReconciliationRequirement(state: ReconciliationState, required: boolean): ReconciliationState {
  return !required && state.status === "NONE" ? { ...state, status: "NOT_REQUIRED" } : state;
}
