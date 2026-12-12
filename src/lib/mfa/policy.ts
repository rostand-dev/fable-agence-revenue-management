/** Règles de la double authentification (MFA) : valeurs et durées, sans accès base ni cookies. */

export const DEFAULT_MFA_ISSUER = "NuitSignal";
/**
 * MFA_ISSUER_NAME : nom affiché dans l'application d'authentification (« NuitSignal (staging) » sépare staging et production dans la liste du téléphone).
 * Jamais vide : absent, vide ou espaces seulement = « NuitSignal ». Les deux-points sont retirés (ils séparent l'émetteur du compte dans l'URI otpauth), 60 caractères au plus.
 */
export function mfaIssuerFromEnv(raw: string | undefined = process.env.MFA_ISSUER_NAME): string {
  const v = (raw ?? "").replace(/[:\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return v || DEFAULT_MFA_ISSUER;
}

/** Une session « en attente du second facteur » expire vite et ne se prolonge pas. */
export const MFA_PENDING_MINUTES = 10;
/** Un second facteur vérifié il y a moins que ça dispense d'en redonner un pour une action sensible. */
export const MFA_FRESH_MINUTES = 10;
/** Essais de second facteur par heure et par compte, puis par adresse IP. */
export const MFA_ATTEMPTS_PER_HOUR_USER = 20;
export const MFA_ATTEMPTS_PER_HOUR_IP = 100;

export const isMfaFresh = (verifiedAt: Date | null | undefined, now: number = Date.now()): boolean =>
  !!verifiedAt && now - verifiedAt.getTime() < MFA_FRESH_MINUTES * 60_000;
