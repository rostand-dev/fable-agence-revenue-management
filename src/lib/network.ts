/** Serveur injoignable au moment d'une action : coupure du réseau, redémarrage, réponse d'un intermédiaire à sa place. */
export const OFFLINE_TOAST = "Connexion perdue — réessayez.";
export const OFFLINE_ERROR = "Le serveur est injoignable : rien n'a été confirmé.";
/** Envoi qui créerait un doublon s'il avait en réalité abouti : pas de « Réessayer », une vérification d'abord. */
export const OFFLINE_CHECK_TOAST = "Connexion perdue — vérifiez avant de recommencer.";
export const OFFLINE_WRITE_TOAST = "Connexion perdue — l'écriture a pu partir. Vérifiez avant de recommencer.";
export const OFFLINE_WRITE_ERROR = "Le serveur est injoignable : l'écriture a pu partir. Rechargez le dossier et vérifiez la grille PriceLabs avant de recommencer.";
export const OFFLINE_CHECK_ERROR = "Le serveur est injoignable : rien n'a été confirmé. Vérifiez dans la liste des logements que rien n'a été créé avant de recommencer.";

// messages des navigateurs (Chrome, Firefox, Safari) quand la requête n'aboutit pas
const FETCH_FAILED = /failed to fetch|network ?error|load failed|network request failed|network connection was lost/i;
/** Message de Next.js quand la réponse d'une action n'est pas la sienne (page d'erreur d'un mandataire, par exemple). */
const NOT_NEXT = "An unexpected response was received from the server.";

export function isUnreachable(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return (e instanceof TypeError && FETCH_FAILED.test(e.message)) || e.message === NOT_NEXT;
}
