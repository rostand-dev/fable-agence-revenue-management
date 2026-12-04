import { describe, expect, it } from "vitest";
import { LlmError } from "../agents/llm";
import type { LlmProvider } from "../agents/gateway";
import { PACE_MAX_RETRIES, PACE_MAX_TOTAL_MS, PACE_MAX_TOTAL_WAIT_MS, paceProvider } from "./bench-pace";

const reply = { text: "{}", inputTokens: 1, outputTokens: 1, truncated: false };
const req = { model: "m", system: "s", user: "u", maxTokens: 10, timeoutMs: 1000 };
/** Horloge et attente simulées : `sleep` avance l'heure sans attendre. */
function clock() { let t = 1_000_000; const slept: number[] = []; return { slept, now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; } }; }
/** Fournisseur dont chaque réponse est dictée : une `Error` est levée, sinon réponse normale. */
const scripted = (steps: (Error | "ok")[]): LlmProvider & { n: () => number } => { let i = 0; return { id: "scripted", n: () => i, async complete() { const s = steps[Math.min(i++, steps.length - 1)]; if (s instanceof Error) throw s; return reply; } }; };
const e429 = (retryAfterMs: number | null = null) => new LlmError("Trop de requêtes vers Agnes AI.", 429, retryAfterMs);

describe("paceProvider : limite de débit (429)", () => {
  it("sans refus : aucun retard, appels directs", async () => {
    const c = clock(), p = paceProvider(scripted(["ok"]), c);
    await p.complete("k", req); await p.complete("k", req);
    expect(c.slept).toEqual([]);
    expect(p.stats()).toEqual({ retries: 0, waitedMs: 0 });
  });

  it("refus avec Retry-After : attend ce délai puis reprend le même appel", async () => {
    const c = clock(), inner = scripted([e429(7000), "ok"]), p = paceProvider(inner, c);
    expect((await p.complete("k", req)).text).toBe("{}");
    expect(c.slept).toEqual([7000]);
    expect(inner.n()).toBe(2);
    expect(p.stats()).toEqual({ retries: 1, waitedMs: 7000 });
  });

  it("refus sans délai donné : 15 s, 30 s puis 60 s ; après un refus, l'intervalle minimal s'impose aux appels suivants", async () => {
    const c = clock(), p = paceProvider(scripted([e429(), e429(), e429(), "ok", "ok"]), c);
    await p.complete("k", req);
    expect(c.slept.filter((x) => x >= 15_000)).toEqual([15_000, 30_000, 60_000]);
    c.slept.length = 0;
    await p.complete("k", req); // l'appel suivant respecte l'intervalle (30 s au plus) : attente > 0 et bornée
    expect(c.slept.length).toBe(1);
    expect(c.slept[0]).toBeGreaterThan(0);
    expect(c.slept[0]).toBeLessThanOrEqual(30_000);
  });

  it("délai demandé démesuré ou nul : ramené entre 1 s et 90 s", async () => {
    const c = clock(), p = paceProvider(scripted([e429(280_000), e429(0), "ok"]), c);
    await p.complete("k", req);
    expect(c.slept.slice(0, 2)).toEqual([90_000, 1000]);
  });

  it("limite qui ne se libère pas : abandon après le nombre de reprises prévu, message clair, statut 429 conservé", async () => {
    const c = clock(), inner = scripted([e429(1000)]), p = paceProvider(inner, c);
    await expect(p.complete("k", req)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("a patienté") });
    expect(inner.n()).toBe(PACE_MAX_RETRIES + 1);
  });

  it("budget d'attente cumulé borné à 5 minutes sur tout le test", async () => {
    const c = clock(), p = paceProvider(scripted([e429(90_000), "ok", e429(90_000), "ok", e429(90_000), "ok", e429(90_000), "ok", e429(90_000)]), c);
    let failed = false;
    for (let i = 0; i < 6 && !failed; i++) { try { await p.complete("k", req); } catch { failed = true; } }
    expect(failed).toBe(true);
    expect(p.stats().waitedMs).toBeLessThanOrEqual(PACE_MAX_TOTAL_WAIT_MS);
  });

  it("autres erreurs (clé refusée, solde épuisé, panne) : aucune reprise, remontent aussitôt", async () => {
    for (const err of [new LlmError("Clé API refusée.", 401), new LlmError("Solde épuisé.", 402), new LlmError("injoignable"), new Error("inattendue")]) {
      const c = clock(), inner = scripted([err, "ok"]);
      await expect(paceProvider(inner, c).complete("k", req)).rejects.toBe(err);
      expect(inner.n()).toBe(1); expect(c.slept).toEqual([]);
    }
  });

  it("intervalle : 4 s après un premier refus (s'applique aussi à la reprise), doublé au refus suivant ; divisé par deux après 3 réussites de suite", async () => {
    const c = clock(), p = paceProvider(scripted([e429(1000), "ok", "ok", "ok", "ok"]), c);
    await p.complete("k", req);
    expect(c.slept).toEqual([1000, 3000]); // attente demandée, puis complément pour atteindre 4 s entre deux appels
    c.slept.length = 0;
    await p.complete("k", req); await p.complete("k", req); // 2e et 3e réussites : toujours espacées de 4 s
    expect(c.slept).toEqual([4000, 4000]);
    c.slept.length = 0;
    await p.complete("k", req); // 3 réussites de suite ont divisé l'intervalle par deux : 2 s
    expect(c.slept).toEqual([2000]);
  });

  it("durée totale (attentes et espacements) bornée : le test s'arrête plutôt que de s'éterniser", async () => {
    const c = clock(), p = paceProvider(scripted([e429(1000), ...Array(200).fill("ok")]), c);
    let err: unknown = null;
    for (let i = 0; i < 400 && !err; i++) { try { await p.complete("k", req); } catch (e) { err = e; } }
    // les espacements retombent vite (réussites de suite) : aucune erreur, et jamais plus que la durée maximale
    expect(c.slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(PACE_MAX_TOTAL_MS);
    const c2 = clock(), q = paceProvider(scripted([e429(90_000)]), c2);
    await expect(q.complete("k", req)).rejects.toMatchObject({ status: 429, message: expect.stringContaining("a patienté") });
    expect(c2.slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(PACE_MAX_TOTAL_MS);
  });

  it("repli sans Retry-After : dépend des refus consécutifs, pas de l'appel (un nouvel appel après refus ne repart pas de 15 s)", async () => {
    const c = clock(), p = paceProvider(scripted([e429(), "ok", e429(), "ok"]), c);
    await p.complete("k", req);
    await p.complete("k", req);
    expect(c.slept.filter((x) => x >= 15_000)).toEqual([15_000, 15_000]); // le succès intermédiaire remet la série à zéro
  });
});
