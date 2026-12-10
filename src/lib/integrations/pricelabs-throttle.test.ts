import { afterEach, describe, expect, it, vi } from "vitest";
import { createThrottle, DEFAULT_CALLS_PER_MINUTE, laneKey, maxCallsPerMinute, resetMaxCallsWarning, ThrottleError } from "./pricelabs-throttle";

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
    await Promise.all([1, 2, 3, 4].map((n) => th.acquire("k", { maxWaitMs: 0 }).then(() => order.push(n))));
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

describe("createThrottle : file d'attente bornée, priorités, 429, voies", () => {
  it("maxWaitMs : une attente trop longue échoue avec une erreur claire, sans bloquer les appels suivants", async () => {
    const c = clock(), th = createThrottle({ max: () => 1, now: c.now, sleep: c.sleep });
    await th.acquire("k");
    await expect(th.acquire("k", { maxWaitMs: 5_000 })).rejects.toMatchObject({ name: "ThrottleError", code: "SATURATED", message: expect.stringContaining("File d'attente PriceLabs saturée") });
    await th.acquire("k", { maxWaitMs: 70_000 }); // la voie fonctionne toujours
  });
  it("les écritures passent avant les lectures de fond déjà en attente", async () => {
    const c = clock(), th = createThrottle({ max: () => 1, now: c.now, sleep: c.sleep }), order: string[] = [];
    await th.acquire("k");
    await Promise.all([th.acquire("k", { maxWaitMs: 0 }).then(() => order.push("lecture 1")), th.acquire("k", { maxWaitMs: 0 }).then(() => order.push("lecture 2")), th.acquire("k", { priority: "write", maxWaitMs: 0 }).then(() => order.push("écriture"))]);
    expect(order).toEqual(["écriture", "lecture 1", "lecture 2"]);
  });
  it("AbortSignal : l'appel en attente est annulé, les autres passent", async () => {
    const c = clock(), th = createThrottle({ max: () => 1, now: c.now, sleep: c.sleep });
    await th.acquire("k");
    const ctrl = new AbortController(), p = th.acquire("k", { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ code: "ABORTED" });
    await expect(th.acquire("k", { signal: ctrl.signal })).rejects.toBeInstanceOf(ThrottleError);
    await th.acquire("k");
  });
  it("penalize (429) : la voie attend jusqu'au délai demandé, même sous le plafond", async () => {
    const c = clock(), th = createThrottle({ max: () => 50, now: c.now, sleep: c.sleep });
    await th.acquire("k");
    th.penalize("k", 12_000);
    await th.acquire("k");
    expect(c.waits).toEqual([12_000]);
    th.penalize("k", 10 * 60_000); // plafonné : la file ne reste pas bloquée des minutes
    await th.acquire("k");
    expect(c.waits[1]).toBeLessThanOrEqual(30_000);
  });
  it("la clé API n'est pas stockée en clair et les voies vides sont retirées", async () => {
    const c = clock(), store = new Map(), th = createThrottle({ max: () => 5, now: c.now, sleep: c.sleep, store });
    await th.acquire("clé-secrète-a"); await th.acquire("clé-secrète-b");
    expect([...store.keys()]).toEqual([laneKey("clé-secrète-a"), laneKey("clé-secrète-b")]);
    expect([...store.keys()].join("")).not.toContain("secrète");
    c.advance(61_000);
    await th.acquire("clé-secrète-c");
    expect(store.size).toBe(1);
  });
  it("PRICELABS_MAX_CALLS_PER_MINUTE invalide : avertissement unique", () => {
    resetMaxCallsWarning();
    const warn = vi.fn();
    expect(maxCallsPerMinute("abc", warn)).toBe(DEFAULT_CALLS_PER_MINUTE);
    expect(maxCallsPerMinute("999", warn)).toBe(DEFAULT_CALLS_PER_MINUTE);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("PRICELABS_MAX_CALLS_PER_MINUTE");
    maxCallsPerMinute("", warn); maxCallsPerMinute(undefined, warn);
    expect(warn).toHaveBeenCalledTimes(1); // absent ou vide : défaut sans bruit
    resetMaxCallsWarning();
  });
});

describe("état partagé entre instrumentation et pages serveur", () => {
  afterEach(() => { delete (globalThis as any).__nsPlLanes; vi.unstubAllEnvs(); });
  it("deux chargements du module partagent le même compteur", async () => {
    vi.stubEnv("PRICELABS_MAX_CALLS_PER_MINUTE", "2");
    delete (globalThis as any).__nsPlLanes;
    vi.resetModules();
    const a = await import("./pricelabs-throttle");
    vi.resetModules();
    const b = await import("./pricelabs-throttle");
    expect(a).not.toBe(b);
    expect(a.pricelabsThrottle).not.toBe(b.pricelabsThrottle);
    await a.pricelabsThrottle.acquire("cle");
    await b.pricelabsThrottle.acquire("cle");
    // le troisième appel, par l'une ou l'autre copie, doit attendre : le plafond de 2 est commun
    await expect(b.pricelabsThrottle.acquire("cle", { maxWaitMs: 30 })).rejects.toMatchObject({ code: "SATURATED" });
    await expect(a.pricelabsThrottle.acquire("cle", { maxWaitMs: 30 })).rejects.toMatchObject({ code: "SATURATED" });
  });
});

describe("plRequest : file saturée, annulation, 429", () => {
  afterEach(() => { delete (globalThis as any).__nsPlLanes; vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it("file saturée : PriceLabsError claire ; annulation : PriceLabsError « annulé » ; 429 avec Retry-After : la voie est ralentie", async () => {
    vi.stubEnv("PRICELABS_MAX_CALLS_PER_MINUTE", "1");
    vi.stubEnv("PRICELABS_API_BASE", "http://127.0.0.1:1/v1");
    delete (globalThis as any).__nsPlLanes;
    vi.resetModules();
    const { plRequest, PriceLabsError } = await import("./pricelabs");
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await plRequest("cle-x", "/listings");
    const full = await plRequest("cle-x", "/listings", { maxWaitMs: 20 }).catch((e) => e);
    expect(full).toBeInstanceOf(PriceLabsError);
    expect(full.message).toContain("File d'attente PriceLabs saturée");
    const ctrl = new AbortController(), p = plRequest("cle-x", "/listings", { signal: ctrl.signal, maxWaitMs: 0 }).catch((e) => e);
    ctrl.abort();
    expect((await p).message).toContain("annulé");
    expect(fetchMock).toHaveBeenCalledTimes(1); // rien n'est parti au-delà du plafond
    // 429 avec Retry-After : l'appel suivant attend le délai demandé (la voie est pénalisée), vérifié sur une autre clé non saturée
    vi.stubEnv("PRICELABS_MAX_CALLS_PER_MINUTE", "50");
    fetchMock.mockImplementationOnce(async () => new Response("{}", { status: 429, headers: { "retry-after": "20" } }));
    const t0 = Date.now();
    await expect(plRequest("cle-y", "/listings", { maxWaitMs: 50 }, 0)).rejects.toBeInstanceOf(PriceLabsError);
    const next = await plRequest("cle-y", "/listings", { maxWaitMs: 50 }).catch((e) => e);
    expect(next.message).toContain("saturée");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
