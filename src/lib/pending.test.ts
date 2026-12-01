import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFormTarget, isSubmitter, PENDING_DELAY_MS, scheduleReveal, submitState } from "./pending";

describe("affichage de l'état « en cours »", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("n'affiche rien avant 300 ms, puis affiche", () => {
    const reveal = vi.fn();
    scheduleReveal(reveal);
    expect(PENDING_DELAY_MS).toBe(300);
    vi.advanceTimersByTime(PENDING_DELAY_MS - 1);
    expect(reveal).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("n'affiche jamais rien si l'action finit avant", () => {
    const reveal = vi.fn();
    const cancel = scheduleReveal(reveal);
    vi.advanceTimersByTime(100);
    cancel();
    vi.advanceTimersByTime(1_000);
    expect(reveal).not.toHaveBeenCalled();
  });
});

describe("bouton qui a lancé l'envoi", () => {
  const data = (v: string) => { const fd = new FormData(); fd.set("intent", v); return fd; };

  it("personne n'est en cours sans envoi", () => {
    expect(isSubmitter({ pending: false, submitter: null, id: "a" })).toBe(false);
  });
  it("départage deux boutons nommés par la valeur envoyée", () => {
    expect(isSubmitter({ pending: true, name: "intent", value: "save", data: data("save"), submitter: "a", id: "b" })).toBe(true);
    expect(isSubmitter({ pending: true, name: "intent", value: "certify", data: data("save"), submitter: "a", id: "b" })).toBe(false);
  });
  it("sinon par l'identifiant du bouton cliqué ; envoi sans bouton connu : tout bouton du formulaire", () => {
    expect(isSubmitter({ pending: true, submitter: "a", id: "a" })).toBe(true);
    expect(isSubmitter({ pending: true, submitter: "a", id: "b" })).toBe(false);
    expect(isSubmitter({ pending: true, submitter: null, id: "b" })).toBe(true);
  });
});

describe("état d'un bouton d'envoi", () => {
  const base = { mine: false, shown: false, busy: false, hold: false, disabled: false };

  it("est bloqué dès le clic, sans changer d'aspect avant 300 ms", () => {
    expect(submitState({ ...base, mine: true, busy: true })).toEqual({ blocked: true, pending: true, hold: false, spinning: false });
  });
  it("anime l'icône après 300 ms", () => {
    expect(submitState({ ...base, mine: true, shown: true, busy: true }).spinning).toBe(true);
  });
  it("un voisin verrouillé garde son aspect pendant 300 ms, puis paraît indisponible", () => {
    expect(submitState({ ...base, busy: true, hold: true })).toMatchObject({ blocked: true, pending: false, hold: true });
    expect(submitState({ ...base, busy: true })).toMatchObject({ blocked: true, pending: false, hold: false });
  });
  it("un vrai refus reste grisé, même pendant le délai", () => {
    expect(submitState({ ...base, busy: true, hold: true, disabled: true })).toMatchObject({ blocked: true, hold: false });
  });
});

describe("adresse visée par un formulaire de filtres", () => {
  it("remplace les paramètres, garde l'ancre", () => {
    expect(getFormTarget("/historique?ancien=1#journal", [["du", "2026-01-01"], ["type", ""]])).toBe("/historique?du=2026-01-01&type=#journal");
  });
  it("encode les valeurs et ignore les fichiers", () => {
    expect(getFormTarget("/rapports", [["q", "a b&c"], ["f", new Blob() as unknown as File]])).toBe("/rapports?q=a+b%26c");
  });
});
