/**
 * Cadence du banc face à la limite de débit d'un fournisseur (HTTP 429).
 *
 * Le banc enchaîne une vingtaine d'appels : certaines offres (Agnes AI, par exemple) coupent au bout d'une dizaine par minute.
 * Plutôt que d'abandonner le test, le banc patiente puis REPREND LE MÊME APPEL :
 * - délai demandé par le fournisseur (Retry-After) s'il l'indique, sinon 15 s, 30 s puis 60 s ;
 * - après un refus, un intervalle minimal est imposé entre deux appels (4 s, doublé à chaque refus, 30 s au plus) ;
 * - au plus 3 reprises par appel et 5 minutes d'attente cumulées (après refus) sur tout le test ; au-delà, l'erreur remonte (le test s'arrête sans rien enregistrer).
 * Un appel refusé par la limite de débit n'est pas facturé : le coût du test ne change pas.
 * Seul le 429 est repris. Toute autre erreur (clé refusée, solde épuisé, panne) remonte immédiatement.
 */
import { LlmError } from "../agents/llm";
import type { LlmProvider } from "../agents/gateway";

export const PACE_MAX_RETRIES = 3;
export const PACE_MAX_TOTAL_WAIT_MS = 5 * 60_000;
const BACKOFF_MS = [15_000, 30_000, 60_000];
const FIRST_INTERVAL_MS = 4_000, MAX_INTERVAL_MS = 30_000, MAX_SINGLE_WAIT_MS = 90_000;

export type Pace = { sleep: (ms: number) => Promise<void>; now: () => number };
const realPace: Pace = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now() };

export type PacedProvider = LlmProvider & { stats: () => { retries: number; waitedMs: number } };

export function paceProvider(inner: LlmProvider, pace: Partial<Pace> = {}): PacedProvider {
  const { sleep, now } = { ...realPace, ...pace };
  let minInterval = 0, lastCallAt = -Infinity, waitedMs = 0, retries = 0;
  return {
    id: inner.id,
    stats: () => ({ retries, waitedMs }),
    async complete(apiKey, req) {
      for (let attempt = 0; ; attempt++) {
        const gap = lastCallAt + minInterval - now();
        if (gap > 0) await sleep(gap); // simple espacement : ne compte pas dans le budget d'attente des refus
        lastCallAt = now();
        try { return await inner.complete(apiKey, req); }
        catch (e) {
          if (!(e instanceof LlmError) || e.status !== 429) throw e;
          const wait = Math.min(Math.max(e.retryAfterMs ?? BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)], 1_000), MAX_SINGLE_WAIT_MS);
          if (attempt >= PACE_MAX_RETRIES || waitedMs + wait > PACE_MAX_TOTAL_WAIT_MS) {
            throw new LlmError(`${e.message} Le test a patienté ${Math.round(waitedMs / 1000)} s sans que la limite se libère.`, 429);
          }
          retries++;
          await sleep(wait); waitedMs += wait;
          minInterval = Math.min(Math.max(minInterval * 2, FIRST_INTERVAL_MS), MAX_INTERVAL_MS);
        }
      }
    },
  };
}
