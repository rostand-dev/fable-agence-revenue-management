/**
 * Compteur des erreurs serveur 5xx (US-120), en mémoire du processus : fenêtre glissante, aucune écriture en base (une rafale d'erreurs ne doit pas en ajouter).
 * Alimenté par `onRequestError` (src/instrumentation.ts : exceptions des pages, actions et routes) et par la journalisation des routes API (réponses 5xx renvoyées).
 * Un redémarrage du serveur remet le compteur à zéro : l'alerte « erreurs 5xx en rafale » se résout alors d'elle-même, ce qui est voulu (le problème a été « soigné » par le redémarrage ;
 * le journal garde les lignes). Plafonné : au plus MAX_KEPT horodatages conservés.
 */
const MAX_KEPT = 2000;
const g = globalThis as unknown as { __nsHttp5xx?: number[] };

export function record5xx(now: Date = new Date()): void {
  const a = (g.__nsHttp5xx ??= []);
  a.push(+now);
  if (a.length > MAX_KEPT) a.splice(0, a.length - MAX_KEPT);
}
/** Nombre de 5xx dans les `windowMs` dernières millisecondes. */
export function count5xx(windowMs: number, now: Date = new Date()): number {
  const a = g.__nsHttp5xx ?? [];
  const cut = +now - windowMs;
  let n = 0;
  for (let i = a.length - 1; i >= 0 && a[i] >= cut; i--) n++;
  return n;
}
export const reset5xx = (): void => { g.__nsHttp5xx = []; };
