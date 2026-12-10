/**
 * Plafond d'appels à l'API PriceLabs (US-124). PriceLabs accepte 60 appels par minute et par clé API : au-delà, il répond 429 et la lecture du logement échoue.
 * Le test de charge (docs/test-de-charge.md) a montré que le planificateur, qui relit les logements l'un après l'autre sans pause, envoyait plus de 300 appels par minute
 * sur une même clé dès que plusieurs dizaines de logements étaient dus en même temps (première lecture, redémarrage, reprise après panne).
 *
 * Fenêtre glissante d'une minute, PAR CLÉ API (un propriétaire qui a une clé pour tous ses logements partage donc le plafond entre eux), en mémoire du processus.
 * Les appels attendent leur tour dans l'ordre d'arrivée : rien n'est refusé ni perdu, la lecture est seulement étalée. Plusieurs instances du serveur ont chacune leur compteur :
 * le plafond par défaut (50) laisse de la marge sous les 60 de PriceLabs.
 */
export const PRICELABS_QUOTA_PER_MINUTE = 60;
export const DEFAULT_CALLS_PER_MINUTE = 50;

/** PRICELABS_MAX_CALLS_PER_MINUTE : entier de 1 à 600 ; 0 = pas de plafond côté application ; absent, vide ou invalide = 50. Lu à chaque appel. */
export function maxCallsPerMinute(raw: string | undefined = process.env.PRICELABS_MAX_CALLS_PER_MINUTE): number {
  const v = (raw ?? "").trim();
  if (!/^\d+$/.test(v)) return DEFAULT_CALLS_PER_MINUTE;
  const n = Number(v);
  return n === 0 || (n >= 1 && n <= 600) ? n : DEFAULT_CALLS_PER_MINUTE;
}

export type Throttle = { acquire: (key: string) => Promise<void> };

/** Limiteur à fenêtre glissante. `max()` est relu à chaque appel (réglage modifiable sans redémarrer les tests) ; `now` et `sleep` sont remplaçables en test. */
export function createThrottle(opts: { max?: () => number; windowMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Throttle {
  const max = opts.max ?? (() => maxCallsPerMinute()), windowMs = opts.windowMs ?? 60_000, now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lanes = new Map<string, { stamps: number[]; tail: Promise<void> }>();
  return {
    acquire(key) {
      const lane = lanes.get(key) ?? { stamps: [], tail: Promise.resolve() };
      lanes.set(key, lane);
      // file d'attente par clé : l'ordre d'arrivée est l'ordre de passage
      const mine = lane.tail.then(async () => {
        for (;;) {
          const limit = max();
          if (limit === 0) return;
          const t = now();
          while (lane.stamps.length && t - lane.stamps[0] >= windowMs) lane.stamps.shift();
          if (lane.stamps.length < limit) { lane.stamps.push(t); return; }
          await sleep(Math.max(1, lane.stamps[0] + windowMs - t));
        }
      });
      lane.tail = mine.catch(() => {});
      return mine;
    },
  };
}

/** Limiteur du processus, partagé par la lecture et l'écriture PriceLabs : les deux comptent dans le même quota. */
export const pricelabsThrottle: Throttle = createThrottle();
