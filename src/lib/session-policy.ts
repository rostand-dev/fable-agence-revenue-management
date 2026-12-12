/** Politique d'expiration de session. Aucun import serveur : la logique pure est partagée avec le navigateur. */

export const DEFAULT_IDLE_MINUTES = 15;
/** Plancher : l'avertissement d'une minute doit tenir dans le délai. */
export const MIN_IDLE_MINUTES = 2;
/** L'avertissement apparaît ce délai avant la déconnexion. */
export const WARNING_MS = 60_000;
/** Pas de réécriture en base plus souvent que ça : l'échéance est repoussée par paliers. */
export const REFRESH_STEP_MS = 60_000;

/** Lit SESSION_IDLE_MINUTES (minutes, nombre entier ou décimal). Valeur absente, invalide ou < 2 : repli sur 15 min. Serveur uniquement, lu à chaque appel. */
export function idleMinutesFromEnv(raw: string | undefined = process.env.SESSION_IDLE_MINUTES): number {
  const n = Number(raw);
  return raw?.trim() && Number.isFinite(n) && n >= MIN_IDLE_MINUTES ? n : DEFAULT_IDLE_MINUTES;
}
export const idleMsFromEnv = (raw?: string): number => idleMinutesFromEnv(raw) * 60_000;

export function newExpiry(idleMs: number, now: number = Date.now()): Date {
  return new Date(now + idleMs);
}

export function isExpired(expiresAt: Date, now: number = Date.now()): boolean {
  return expiresAt.getTime() <= now;
}

/** Nouvelle échéance si la session mérite d'être prolongée, sinon null (évite une écriture à chaque requête). */
export function refreshedExpiry(expiresAt: Date, idleMs: number, now: number = Date.now()): Date | null {
  if (isExpired(expiresAt, now)) return null;
  const next = now + idleMs;
  return next - expiresAt.getTime() >= REFRESH_STEP_MS ? new Date(next) : null;
}

export const DEFAULT_ABSOLUTE_HOURS = 24;
/** Lit SESSION_ABSOLUTE_HOURS : durée de vie maximale d'une session, activité ou non (de 1 à 720 h). Valeur absente, invalide ou hors bornes : 24 h. Serveur uniquement, lu à chaque appel. */
export function absoluteHoursFromEnv(raw: string | undefined = process.env.SESSION_ABSOLUTE_HOURS): number {
  const n = Number(raw);
  return raw?.trim() && Number.isFinite(n) && n >= 1 && n <= 720 ? n : DEFAULT_ABSOLUTE_HOURS;
}
/** Vrai si la session a plus de SESSION_ABSOLUTE_HOURS : même active, elle ne se prolonge plus (un cookie volé ne vit pas indéfiniment). */
export function pastAbsoluteLimit(createdAt: Date, now: number = Date.now(), hours: number = absoluteHoursFromEnv()): boolean {
  return now - createdAt.getTime() >= hours * 3_600_000;
}

/**
 * Gestes à effet réel (exécuter ou annuler une action chez PriceLabs, publier une stratégie, activer un logement, écriture témoin) : refusés dans une session rétablie par
 * « Rester connecté », qui n'a vu ni mot de passe, ni Google, ni second facteur (audit SEC-005). Un cookie « Rester connecté » volé ne suffit plus à modifier des prix.
 * Retourne null si la session a été ouverte par une vraie authentification ; sinon le refus à renvoyer au formulaire.
 */
export function restoredSessionRefusal(u: { passwordVerified: boolean; idpVerifiedAt: Date | null; mfaVerifiedAt: Date | null; /** Compte de démonstration : session sans mot de passe par construction. */ isDemo?: boolean }, what: string): { error: string } | null {
  if (u.passwordVerified || u.idpVerifiedAt || u.mfaVerifiedAt) return null;
  if (u.isDemo) return { error: `Pour ${what}, utilisez un compte réel : la démonstration ne fait aucun geste à effet réel.` };
  return { error: `Pour ${what}, ouvrez une nouvelle session : cette session a été rétablie par « Rester connecté ». Déconnectez-vous, puis reconnectez-vous avec votre mot de passe, Google ou une passkey.` };
}
