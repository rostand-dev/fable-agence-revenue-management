import { describe, expect, it } from "vitest";
import { availability, fmtSpan, jobHealth, LATE_AFTER_CADENCES, MAX_RUN_MS, MIN_SLOTS, SLO_TARGET, slotRange, SLOT_MS, type BeatSummary, type JobDef } from "./jobs";

const MIN = 60_000;
const NOW = new Date("2026-12-10T12:00:00Z");
const ago = (ms: number) => new Date(+NOW - ms);
const def = (o: Partial<JobDef> = {}): JobDef => ({ name: "scheduler", label: "Planificateur", everyMs: 15 * MIN, enabled: true, critical: true, ...o });
const beat = (o: Partial<BeatSummary> = {}): BeatSummary => ({ lastOkAt: null, lastFinished: null, runningSince: null, ...o });
const LONG_AGO = ago(30 * 24 * 60 * MIN);

describe("retard d'une tâche planifiée (US-120)", () => {
  it("à l'heure : dernier passage réussi dans les 2 cadences", () => {
    const h = jobHealth(def(), beat({ lastOkAt: ago(10 * MIN) }), NOW, LONG_AGO);
    expect(h.state).toBe("ok"); expect(h.ageMs).toBe(10 * MIN); expect(h.lateByMs).toBe(0);
  });
  it("le seuil est « plus de 2 cadences » : à 30 min exactement la tâche n'est pas en retard, à 31 min elle l'est", () => {
    expect(LATE_AFTER_CADENCES).toBe(2);
    expect(jobHealth(def(), beat({ lastOkAt: ago(30 * MIN) }), NOW, LONG_AGO).state).toBe("ok");
    const late = jobHealth(def(), beat({ lastOkAt: ago(31 * MIN) }), NOW, LONG_AGO);
    expect(late.state).toBe("late"); expect(late.lateByMs).toBe(16 * MIN);
  });
  it("entre une et deux cadences : pas d'alerte, mais le dépassement est chiffré", () => {
    const h = jobHealth(def(), beat({ lastOkAt: ago(20 * MIN) }), NOW, LONG_AGO);
    expect(h.state).toBe("ok"); expect(h.lateByMs).toBe(5 * MIN);
  });
  it("un passage en erreur ne compte pas : seul le dernier passage réussi fait foi", () => {
    const h = jobHealth(def(), beat({ lastOkAt: ago(45 * MIN), lastFinished: { at: ago(MIN), ok: false, durationMs: 20, error: "boum" } }), NOW, LONG_AGO);
    expect(h.state).toBe("late"); expect(h.lastFinished?.ok).toBe(false);
  });
  it("un passage long en cours prouve que la tâche tourne, jusqu'à MAX_RUN_MS", () => {
    expect(jobHealth(def(), beat({ lastOkAt: ago(50 * MIN), runningSince: ago(20 * MIN) }), NOW, LONG_AGO).state).toBe("running");
    expect(jobHealth(def(), beat({ lastOkAt: ago(50 * MIN), runningSince: ago(MAX_RUN_MS + MIN) }), NOW, LONG_AGO).state).toBe("late");
  });
  it("après un démarrage récent, le décompte repart du démarrage (pas de fausse alerte)", () => {
    const booted = ago(2 * MIN);
    expect(jobHealth(def(), beat({ lastOkAt: ago(5 * 60 * MIN) }), NOW, booted)).toMatchObject({ state: "waiting", ageMs: 2 * MIN });
    expect(jobHealth(def(), beat(), NOW, booted).state).toBe("waiting");
    // jamais de passage réussi et démarrage ancien : en retard
    expect(jobHealth(def(), beat(), NOW, ago(40 * MIN)).state).toBe("late");
  });
  it("une tâche désactivée n'est jamais en retard", () => {
    const h = jobHealth(def({ enabled: false }), beat(), NOW, LONG_AGO);
    expect(h).toMatchObject({ state: "disabled", ageMs: null, lateByMs: 0 });
  });
  it("durées lisibles", () => {
    expect([fmtSpan(45_000), fmtSpan(5 * MIN), fmtSpan(125 * MIN), fmtSpan(3 * 60 * MIN + 5 * MIN), fmtSpan(52 * 60 * MIN)]).toEqual(["45 s", "5 min", "2 h 05", "3 h 05", "2 j 4 h"]);
  });
});

describe("disponibilité mesurée (US-120)", () => {
  it("sans battement : aucune mesure", () => {
    const a = availability(NOW, 7 * 86_400_000, null, 0);
    expect(a).toMatchObject({ ratio: null, slots: 0 });
  });
  it("trop peu de créneaux : « mesure en cours », pas un pourcentage trompeur", () => {
    const first = ago(60 * MIN);
    const a = availability(NOW, 7 * 86_400_000, first, 6);
    expect(a.slots).toBeLessThan(MIN_SLOTS); expect(a.ratio).toBeNull();
  });
  it("calcule le taux sur la période réellement mesurée, depuis le premier battement", () => {
    const first = ago(10 * 24 * 60 * MIN);
    const r = slotRange(NOW, 7 * 86_400_000, first)!;
    const slots = r.to - r.from + 1;
    expect(slots).toBe(7 * 144);
    const a = availability(NOW, 7 * 86_400_000, first, slots - 5);
    expect(a.ratio).toBeCloseTo(1 - 5 / slots, 6);
    expect(a.downMinutes).toBe(5 * SLOT_MS / MIN);
    // 7 jours à 99,5 % : 50,4 minutes tolérées
    expect(a.budgetMinutes).toBeCloseTo(50.4, 1);
    expect(a.ratio! >= SLO_TARGET).toBe(true);
    expect(availability(NOW, 7 * 86_400_000, first, slots - 10).ratio! >= SLO_TARGET).toBe(false);
  });
  it("une période plus courte que la fenêtre n'est pas présentée comme la fenêtre entière", () => {
    const first = ago(3 * 60 * MIN);
    const a = availability(NOW, 30 * 86_400_000, first, 18);
    expect(a.measuredMs).toBeLessThanOrEqual(3 * 60 * MIN); expect(a.slots).toBeGreaterThanOrEqual(17); expect(a.slots).toBeLessThanOrEqual(18);
    expect(a.ratio).not.toBeNull();
  });
  it("ne dépasse jamais 100 %", () => {
    expect(availability(NOW, 7 * 86_400_000, ago(86_400_000), 100_000).ratio).toBe(1);
  });
});
