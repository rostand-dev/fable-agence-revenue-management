import { createHash } from "node:crypto";

/**
 * Plafond d'appels à l'API PriceLabs (US-124). PriceLabs accepte 60 appels par minute et par clé API : au-delà, il répond 429 et la lecture du logement échoue.
 * Le test de charge (docs/test-de-charge.md) a montré que le planificateur, qui relit les logements l'un après l'autre sans pause, envoyait plus de 300 appels par minute
 * sur une même clé dès que plusieurs dizaines de logements étaient dus en même temps (première lecture, redémarrage, reprise après panne).
 *
 * Fenêtre glissante d'une minute, PAR CLÉ API (un propriétaire qui a une clé pour tous ses logements partage donc le plafond entre eux), en mémoire du PROCESSUS :
 * plusieurs instances du serveur ont chacune leur compteur, le plafond par défaut (50) laisse de la marge sous les 60 de PriceLabs.
 * Les appels attendent leur tour : les écritures passent avant les lectures de fond, à priorité égale c'est l'ordre d'arrivée. Une attente est bornée (`maxWaitMs`) : au-delà,
 * l'appel échoue avec une erreur claire plutôt que de rester en file indéfiniment. Sur une réponse 429, la voie est ralentie jusqu'au délai demandé par PriceLabs (`penalize`).
 * L'état vit sur globalThis (comme scheduler.ts, jobs.ts, db/index.ts) : l'instrumentation et les pages ou actions serveur chargent chacune leur copie du module,
 * elles doivent partager les mêmes voies, sinon le plafond serait multiplié.
 */
export const PRICELABS_QUOTA_PER_MINUTE = 60;
export const DEFAULT_CALLS_PER_MINUTE = 50;
/** Attente maximale d'un appel dans la file, par défaut (lecture de fond). */
export const DEFAULT_MAX_WAIT_MS = 60_000;
/** Ralentissement maximal imposé par un 429 (Retry-After plus long : plafonné, la file ne reste pas bloquée plus d'une demi-minute). */
export const MAX_PENALTY_MS = 30_000;

let warned = false;
/** PRICELABS_MAX_CALLS_PER_MINUTE : entier de 1 à 600 ; 0 = pas de plafond côté application ; absent ou vide = 50 ; invalide = 50 avec un avertissement unique. Lu à chaque appel. */
export function maxCallsPerMinute(raw: string | undefined = process.env.PRICELABS_MAX_CALLS_PER_MINUTE, warn: (m: string) => void = (m) => console.warn(m)): number {
  const v = (raw ?? "").trim();
  if (!v) return DEFAULT_CALLS_PER_MINUTE;
  const n = /^\d+$/.test(v) ? Number(v) : -1;
  if (n === 0 || (n >= 1 && n <= 600)) return n;
  if (!warned) { warned = true; warn(`[pricelabs] PRICELABS_MAX_CALLS_PER_MINUTE invalide (« ${v.slice(0, 20)} ») : entier de 0 à 600 attendu, ${DEFAULT_CALLS_PER_MINUTE} utilisé.`); }
  return DEFAULT_CALLS_PER_MINUTE;
}
/** Remet à zéro l'avertissement unique (tests). */
export function resetMaxCallsWarning() { warned = false; }

/** Attente trop longue dans la file (ou appel annulé) : `plRequest` la convertit en PriceLabsError. */
export class ThrottleError extends Error {
  constructor(readonly code: "SATURATED" | "ABORTED", message: string) { super(message); this.name = "ThrottleError"; }
}

export type AcquireOptions = { /** « write » passe avant « read ». Défaut « read ». */ priority?: "write" | "read"; /** Attente maximale dans la file (défaut 60 s ; 0 ou moins : pas de borne). */ maxWaitMs?: number; signal?: AbortSignal };
export type Throttle = { acquire: (key: string, opts?: AcquireOptions) => Promise<void>; penalize: (key: string, ms: number) => void; lanes: () => number };

type Waiter = { prio: number; seq: number; deadline: number; resolve: () => void; reject: (e: Error) => void; detach: () => void };
type Lane = { stamps: number[]; waiters: Waiter[]; pumping: boolean; blockedUntil: number };
type Store = Map<string, Lane>;

const g = globalThis as unknown as { __nsPlLanes?: Store };
/** Voies du processus (sur globalThis, voir plus haut). */
export const processLanes = (): Store => (g.__nsPlLanes ??= new Map());

/** La clé API n'est jamais gardée en clair : SHA-256 tronqué. */
export const laneKey = (apiKey: string) => createHash("sha256").update(apiKey).digest("hex").slice(0, 16);

/** Limiteur à fenêtre glissante. `max()` est relu à chaque passage ; `now`, `sleep` et `store` sont remplaçables en test. */
export function createThrottle(opts: { max?: () => number; windowMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>; store?: Store } = {}): Throttle {
  const max = opts.max ?? (() => maxCallsPerMinute()), windowMs = opts.windowMs ?? 60_000, now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lanes: Store = opts.store ?? new Map();
  let seq = 0;

  const purge = (l: Lane, t: number) => { while (l.stamps.length && t - l.stamps[0] >= windowMs) l.stamps.shift(); };
  /** Retire les voies vides (aucun appel dans la fenêtre, personne en attente, aucun ralentissement). */
  const sweep = (t: number) => { for (const [k, l] of lanes) { purge(l, t); if (!l.stamps.length && !l.waiters.length && l.blockedUntil <= t && !l.pumping) lanes.delete(k); } };

  async function pump(l: Lane) {
    l.pumping = true;
    try {
      while (l.waiters.length) {
        const t = now(), limit = max();
        purge(l, t);
        let wait = Math.max(0, l.blockedUntil - t);
        if (limit !== 0 && l.stamps.length >= limit) wait = Math.max(wait, l.stamps[0] + windowMs - t);
        if (wait > 0) {
          // la place n'est pas libre : les attentes dépassées échouent (une place qui se libère pile à l'échéance est encore prise)
          for (const w of [...l.waiters]) if (w.deadline <= t) { l.waiters.splice(l.waiters.indexOf(w), 1); w.detach(); w.reject(new ThrottleError("SATURATED", "File d'attente PriceLabs saturée : l'appel n'a pas pu partir à temps. Réessayez dans une minute.")); }
          if (!l.waiters.length) break;
          const nearest = Math.min(...l.waiters.map((w) => w.deadline));
          await sleep(Math.max(1, Math.min(wait, nearest - t)));
          continue;
        }
        const w = l.waiters.shift()!;
        w.detach();
        if (limit !== 0) l.stamps.push(t);
        w.resolve();
      }
    } finally { l.pumping = false; }
  }

  return {
    lanes: () => lanes.size,
    penalize(apiKey, ms) {
      const t = now(), l = lanes.get(laneKey(apiKey));
      if (l) l.blockedUntil = Math.max(l.blockedUntil, t + Math.min(MAX_PENALTY_MS, Math.max(0, ms)));
    },
    acquire(apiKey, o = {}) {
      const t = now();
      sweep(t);
      const key = laneKey(apiKey);
      let l = lanes.get(key);
      if (!l) { l = { stamps: [], waiters: [], pumping: false, blockedUntil: 0 }; lanes.set(key, l); }
      const lane = l;
      if (o.signal?.aborted) return Promise.reject(new ThrottleError("ABORTED", "Appel PriceLabs annulé."));
      const maxWait = o.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => { const i = lane.waiters.indexOf(w); if (i >= 0) lane.waiters.splice(i, 1); w.detach(); reject(new ThrottleError("ABORTED", "Appel PriceLabs annulé.")); };
        const w: Waiter = { prio: o.priority === "write" ? 0 : 1, seq: seq++, deadline: maxWait > 0 ? t + maxWait : Infinity, resolve, reject, detach: () => o.signal?.removeEventListener("abort", onAbort) };
        o.signal?.addEventListener("abort", onAbort, { once: true });
        lane.waiters.push(w);
        lane.waiters.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
        if (!lane.pumping) void pump(lane);
      });
    },
  };
}

/** Limiteur du processus, partagé par la lecture et l'écriture PriceLabs : les deux comptent dans le même quota. */
export const pricelabsThrottle: Throttle = createThrottle({ store: processLanes() });
