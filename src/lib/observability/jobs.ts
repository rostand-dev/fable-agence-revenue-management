/**
 * Tâches planifiées de la plateforme (US-120) : cadence attendue, et calcul du retard à partir des battements de cœur (heartbeat.ts).
 * Fonctions pures : testées sans base (jobs.test.ts).
 *
 * Règle de retard : une tâche est « en retard » quand son dernier passage RÉUSSI a plus de LATE_AFTER_CADENCES cadences (2 par défaut, donc « plus de 2 cadences sans passage réussi »).
 * - Un passage en cours (commencé depuis moins de MAX_RUN_MS) prouve que la tâche tourne : pas de retard, même si le passage est long (revue de nombreux logements).
 * - Après un démarrage du serveur, le décompte repart du démarrage (`bootedAt`) : les tâches ont leurs propres délais de lancement, et un arrêt n'est pas un retard du serveur qui vient de revenir.
 * - Une tâche désactivée par la configuration (LLM_SYNC_INTERVAL_HOURS=0) n'est jamais en retard.
 */
export const LATE_AFTER_CADENCES = 2;
/** Un passage « en cours » depuis plus longtemps est considéré comme mort (plantage) : il ne protège plus la tâche du retard. */
export const MAX_RUN_MS = 60 * 60_000;

export type JobName = "scheduler" | "execution-watch" | "execution-notify" | "execution-drift" | "llm-sync" | "ops-watch" | "retention";
export type JobDef = { name: JobName; label: string; everyMs: number; enabled: boolean; critical: boolean };

/** Cadence de la surveillance d'exploitation : aussi la cadence du battement qui sert de mesure de disponibilité. */
export const OPS_WATCH_EVERY_MS = 5 * 60_000;

/** Ce que les battements disent d'une tâche. */
export type BeatSummary = {
  lastOkAt: Date | null;
  /** Dernier passage terminé (réussi ou non) */
  lastFinished: { at: Date; ok: boolean; durationMs: number | null; error: string | null } | null;
  /** Début du passage en cours le plus récent, s'il y en a un */
  runningSince: Date | null;
};
export type JobState = "ok" | "running" | "waiting" | "late" | "disabled";
export type JobHealth = {
  name: JobName; label: string; everyMs: number; enabled: boolean; critical: boolean; state: JobState;
  lastOkAt: Date | null; lastFinished: BeatSummary["lastFinished"];
  /** Depuis le dernier passage réussi (ou depuis le démarrage du serveur s'il est plus récent) ; null si désactivée */
  ageMs: number | null;
  /** Dépassement de la cadence attendue (0 tant que la tâche n'a pas dépassé une cadence) */
  lateByMs: number;
};

export function jobHealth(def: JobDef, beat: BeatSummary | undefined, now: Date, bootedAt: Date): JobHealth {
  const b = beat ?? { lastOkAt: null, lastFinished: null, runningSince: null };
  const base = { ...def, lastOkAt: b.lastOkAt, lastFinished: b.lastFinished };
  if (!def.enabled) return { ...base, state: "disabled", ageMs: null, lateByMs: 0 };
  const reference = Math.max(+(b.lastOkAt ?? 0), +bootedAt);
  const ageMs = Math.max(0, +now - reference);
  const alive = b.runningSince && +now - +b.runningSince < MAX_RUN_MS;
  const late = ageMs > LATE_AFTER_CADENCES * def.everyMs && !alive;
  const state: JobState = late ? "late" : alive ? "running" : b.lastOkAt && +b.lastOkAt >= +bootedAt ? "ok" : "waiting";
  return { ...base, state, ageMs, lateByMs: Math.max(0, ageMs - def.everyMs) };
}

/** « 12 min », « 3 h 05 », « 2 j 4 h » : durée lisible, arrondie. */
export function fmtSpan(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 120) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, "0")}`;
  return `${Math.floor(h / 24)} j ${h % 24} h`;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Disponibilité mesurée (SLO du blueprint §16.5 : 99,5 %)
// ---------------------------------------------------------------------------------------------------------------------------------------------------
export const SLO_TARGET = 0.995;
/** Fenêtre de mesure : la surveillance d'exploitation bat toutes les 5 minutes ; un créneau de 10 minutes compte comme « disponible » s'il contient au moins un battement réussi (tolère la dérive des minuteries). */
export const SLOT_MS = 10 * 60_000;
/** Mesure fiable seulement à partir de 12 créneaux (2 h) : en dessous, on dit « mesure en cours » plutôt que d'afficher un pourcentage trompeur. */
export const MIN_SLOTS = 12;

export type Availability = { windowMs: number; measuredMs: number; slots: number; covered: number; ratio: number | null; downMinutes: number; budgetMinutes: number };
/** Bornes (indices de créneaux alignés sur l'époque) mesurées pour une fenêtre : du premier créneau complet après `max(maintenant − fenêtre, premier battement)` au dernier créneau écoulé. */
export function slotRange(now: Date, windowMs: number, firstBeat: Date | null): { from: number; to: number } | null {
  if (!firstBeat) return null;
  const start = Math.max(+now - windowMs, +firstBeat);
  const from = Math.ceil(start / SLOT_MS), to = Math.floor(+now / SLOT_MS) - 1;
  return to >= from ? { from, to } : null;
}
export function availability(now: Date, windowMs: number, firstBeat: Date | null, coveredSlots: number): Availability {
  const r = slotRange(now, windowMs, firstBeat);
  const slots = r ? r.to - r.from + 1 : 0, covered = Math.min(coveredSlots, slots);
  return {
    windowMs, measuredMs: slots * SLOT_MS, slots, covered,
    ratio: slots >= MIN_SLOTS ? covered / slots : null,
    downMinutes: ((slots - covered) * SLOT_MS) / 60_000,
    // temps d'indisponibilité que l'objectif tolère sur cette fenêtre
    budgetMinutes: (windowMs * (1 - SLO_TARGET)) / 60_000,
  };
}
