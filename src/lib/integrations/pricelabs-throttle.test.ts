import { describe, expect, it } from "vitest";
import { createThrottle, DEFAULT_CALLS_PER_MINUTE, maxCallsPerMinute } from "./pricelabs-throttle";

/** Horloge simulée : `sleep` fait avancer le temps, aucune vraie attente. */
function clock() {
  let t = 1_000_000;
  const waits: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { waits.push(ms); t += ms; }, advance: (ms: number) => { t += ms; }, waits };
}

describe("maxCallsPerMinute : réglage PRICELABS_MAX_CALLS_PER_MINUTE", () => {
  it("absent, vide ou invalide : 50 par défaut (marge sous les 60 de PriceLabs)", () => {
    for (const v of [undefined, "", "  ", "abc", "-3", "1.5", "601", "12 appels"]) expect(maxCallsPerMinute(v), String(v)).toBe(DEFAULT_CALLS_PER_MINUTE);
    expect(DEFAULT_CALLS_PER_MINUTE).toBeLessThan(60);
  });
  it("valeur entière de 1 à 600 prise telle quelle ; 0 supprime le plafond côté application", () => {
    expect(maxCallsPerMinute("1")).toBe(1);
    expect(maxCallsPerMinute(" 30 ")).toBe(30);
    expect(maxCallsPerMinute("600")).toBe(600);
    expect(maxCallsPerMinute("0")).toBe(0);
  });
});

describe("createThrottle : fenêtre glissante d'une minute par clé", () => {
  it("laisse passer sans attendre jusqu'au plafond, puis étale les appels suivants", async () => {
    const c = clock(), th = createThrottle({ max: () => 5, now: c.now, sleep: c.sleep });
    for (let i = 0; i < 5; i++) await th.acquire("k");
    expect(c.waits).toEqual([]); // cinq appels dans la minute : aucune attente
    await th.acquire("k"); // le sixième attend que le premier ait une minute
    expect(c.waits).toHaveLength(1);
    expect(c.waits[0]).toBeGreaterThanOrEqual(59_000);
    expect(c.waits[0]).toBeLessThanOrEqual(60_000);
  });
  it("jamais plus de `max` appels dans une fenêtre glissante de 60 s, même sur 200 appels d'affilée", async () => {
    const c = clock(), th = createThrottle({ max: () => 60, now: c.now, sleep: c.sleep }), stamps: number[] = [];
    for (let i = 0; i < 200; i++) { await th.acquire("k"); stamps.push(c.now()); }
    let worst = 0;
    for (let i = 0, j = 0; i < stamps.length; i++) { while (stamps[i] - stamps[j] >= 60_000) j++; worst = Math.max(worst, i - j + 1); }
    expect(worst).toBeLessThanOrEqual(60);
    // 200 appels à 60 par minute : au moins 3 minutes (trois fenêtres pleines puis le reste)
    expect(stamps[199] - stamps[0]).toBeGreaterThanOrEqual(3 * 60_000 - 1000);
  });
  it("chaque clé a son propre plafond : une clé saturée ne ralentit pas une autre", async () => {
    const c = clock(), th = createThrottle({ max: () => 2, now: c.now, sleep: c.sleep });
    await th.acquire("a"); await th.acquire("a");
    await th.acquire("b"); await th.acquire("b");
    expect(c.waits).toEqual([]);
  });
  it("les appels arrivés ensemble partent dans l'ordre d'arrivée", async () => {
    const c = clock(), th = createThrottle({ max: () => 1, now: c.now, sleep: c.sleep }), order: number[] = [];
    await Promise.all([1, 2, 3, 4].map((n) => th.acquire("k").then(() => order.push(n))));
    expect(order).toEqual([1, 2, 3, 4]);
  });
  it("après une minute sans appel, tout le plafond est de nouveau disponible", async () => {
    const c = clock(), th = createThrottle({ max: () => 3, now: c.now, sleep: c.sleep });
    for (let i = 0; i < 3; i++) await th.acquire("k");
    c.advance(60_000);
    for (let i = 0; i < 3; i++) await th.acquire("k");
    expect(c.waits).toEqual([]);
  });
  it("plafond 0 : aucune limite côté application", async () => {
    const c = clock(), th = createThrottle({ max: () => 0, now: c.now, sleep: c.sleep });
    for (let i = 0; i < 500; i++) await th.acquire("k");
    expect(c.waits).toEqual([]);
  });
  it("le plafond est relu à chaque appel (réglage modifié en cours de route)", async () => {
    const c = clock(); let max = 1;
    const th = createThrottle({ max: () => max, now: c.now, sleep: c.sleep });
    await th.acquire("k");
    max = 10;
    await th.acquire("k"); await th.acquire("k");
    expect(c.waits).toEqual([]);
  });
});
