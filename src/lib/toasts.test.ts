import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const charger = async () => { vi.resetModules(); return import("./toasts"); };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const textes = (t: Awaited<ReturnType<typeof charger>>) => t.getToasts().map((x) => x.text);

describe("notifications éphémères", () => {
  it("dure 5 s, 8 s avec un geste", async () => {
    const t = await charger();
    t.toast({ text: "simple" });
    t.toast({ text: "avec geste", action: { label: "Annuler", run: () => {} } });
    vi.advanceTimersByTime(t.TOAST_MS - 1);
    expect(textes(t)).toEqual(["simple", "avec geste"]);
    vi.advanceTimersByTime(1);
    expect(textes(t)).toEqual(["avec geste"]);
    vi.advanceTimersByTime(t.TOAST_ACTION_MS - t.TOAST_MS);
    expect(textes(t)).toEqual([]);
  });

  it("retire les propositions « Réessayer » quand un autre envoi part, sans toucher au reste", async () => {
    const t = await charger();
    t.toast({ text: "enregistré" });
    t.toast({ kind: "error", text: "coupure", action: { label: "Réessayer", run: () => {} }, retry: true });
    t.toast({ text: "à annuler", action: { label: "Annuler", run: () => {} } });
    t.dismissRetries();
    expect(textes(t)).toEqual(["enregistré", "à annuler"]);
  });

  it("en empile trois au plus : la plus ancienne part", async () => {
    const t = await charger();
    for (const x of ["un", "deux", "trois", "quatre"]) t.toast({ text: x });
    expect(textes(t)).toEqual(["deux", "trois", "quatre"]);
  });

  it("remplace la même notification au lieu de la répéter, et repart pour sa durée", async () => {
    const t = await charger();
    t.toast({ text: "Réglage enregistré." });
    vi.advanceTimersByTime(4_000);
    t.toast({ text: "Réglage enregistré." });
    vi.advanceTimersByTime(4_000);
    expect(textes(t)).toEqual(["Réglage enregistré."]);
    t.toast({ kind: "error", text: "Réglage enregistré." });
    expect(t.getToasts()).toHaveLength(2);
  });

  it("se met en pause au survol ou au focus, puis reprend le temps restant", async () => {
    const t = await charger();
    t.toast({ text: "un" });
    vi.advanceTimersByTime(2_000);
    t.setToastsPaused(true);
    vi.advanceTimersByTime(60_000);
    t.toast({ text: "pendant la pause" });
    vi.advanceTimersByTime(60_000);
    expect(textes(t)).toEqual(["un", "pendant la pause"]);
    t.setToastsPaused(false);
    vi.advanceTimersByTime(2_999);
    expect(textes(t)).toEqual(["un", "pendant la pause"]);
    vi.advanceTimersByTime(1);
    expect(textes(t)).toEqual(["pendant la pause"]);
    vi.advanceTimersByTime(2_000);
    expect(textes(t)).toEqual([]);
  });

  it("laisse un temps de lecture après une pause prise au dernier instant", async () => {
    const t = await charger();
    t.toast({ text: "un" });
    vi.advanceTimersByTime(4_990);
    t.setToastsPaused(true);
    t.setToastsPaused(false);
    vi.advanceTimersByTime(1_000);
    expect(textes(t)).toEqual(["un"]);
  });

  it("se ferme à la demande et prévient les abonnés", async () => {
    const t = await charger();
    const vus: number[] = [];
    t.subscribeToasts(() => vus.push(t.getToasts().length));
    const id = t.toast({ text: "un" });
    t.dismissToast(id);
    t.dismissToast(id);
    expect(vus).toEqual([1, 0]);
  });
});
