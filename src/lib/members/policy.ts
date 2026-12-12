/**
 * Membres de l'espace (US-010, PR 4) : règles pures, sans accès base ni cookies. L'accès base est dans service.ts.
 *
 * - INVITATION_VALID_DAYS : durée de validité du lien d'invitation, en jours (défaut 7, de 1 à 30 ; une valeur invalide revient à 7). Jamais vide.
 * - MFA_REQUIRED_ROLES : rôles qui DOIVENT avoir un second facteur (application d'authentification ou passkey), séparés par des virgules (ex. « OWNER,TENANT_ADMIN,REVENUE_MANAGER »).
 *   Défaut « none » (aucun rôle ; jamais vide : Coolify refuse les valeurs vides). Un nom de rôle inconnu est ignoré. Un utilisateur concerné qui n'a aucun second facteur
 *   est envoyé sur /securite-obligatoire après sa connexion et ne peut rien faire d'autre (lib/auth.ts). Le compte de démonstration est exempté.
 */
import { isRole, ROLES, type Role } from "@/lib/rbac";

export const DEFAULT_INVITATION_DAYS = 7;
export const MAX_INVITATION_DAYS = 30;
export function invitationDaysFromEnv(raw: string | undefined = process.env.INVITATION_VALID_DAYS): number {
  const n = Number((raw ?? "").trim());
  return Number.isInteger(n) && n >= 1 && n <= MAX_INVITATION_DAYS ? n : DEFAULT_INVITATION_DAYS;
}

export const MFA_REQUIRED_NONE = "none";
/** Rôles soumis à la double authentification obligatoire. « none », vide ou rien de reconnu : aucun. « all » ou « * » : tous les rôles. */
export function mfaRequiredRoles(raw: string | undefined = process.env.MFA_REQUIRED_ROLES): Role[] {
  const parts = (raw ?? "").split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.some((p) => /^(all|\*)$/i.test(p))) return [...ROLES];
  const roles = parts.map((p) => p.toUpperCase()).filter(isRole);
  return ROLES.filter((r) => roles.includes(r));
}
export const roleRequiresMfa = (role: Role, raw: string | undefined = process.env.MFA_REQUIRED_ROLES): boolean => mfaRequiredRoles(raw).includes(role);

/** Adresse d'invitation : minuscules, espaces retirés ; null si elle n'a pas la forme d'une adresse. */
export function normalizeInviteEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e) ? e : null;
}

/** Invitations (envoi, renvoi) par heure : par espace, puis par adresse invitée. */
export const INVITES_PER_HOUR_TENANT = 20;
export const INVITES_PER_HOUR_EMAIL = 3;
/** Par personne qui invite (envois ET renvois), en plus de la limite par espace : un seul compte ne peut pas épuiser le quota de tout l'espace. */
export const INVITES_PER_HOUR_USER = 10;
/** Essais d'acceptation par heure et par adresse IP. */
export const ACCEPT_PER_HOUR_IP = 20;

export const TOO_MANY_INVITES = "Trop d'invitations envoyées récemment. Réessayez dans une heure.";
export const BAD_INVITATION_LINK = "Cette invitation n'est plus valable : elle a expiré, a été révoquée, a déjà été utilisée ou le lien est incorrect. Demandez-en une nouvelle à la personne qui vous a invité.";
export const INVITE_ACCOUNT_EXISTS = "Un compte NuitSignal existe déjà avec cette adresse e-mail. Connectez-vous avec ce compte : une invitation ne peut pas être acceptée par une adresse déjà inscrite.";
export const LAST_OWNER = "Le dernier propriétaire du compte ne peut être ni retiré ni rétrogradé. Nommez d'abord un autre propriétaire.";
export const LEADERSHIP_ONLY = "Seul un propriétaire du compte peut accorder ou modifier le rôle de propriétaire ou d'administrateur.";
