import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { headers } from "next/headers";
import { verifyPassword, type CurrentUser } from "@/lib/auth";
import { isMfaFresh } from "@/lib/mfa/policy";
import { allowSecondFactorAttempt, checkSecondFactor, hasMfa, passkeyCount, TOO_MANY_MFA } from "@/lib/mfa/service";
import { consumePasskeyProof } from "@/lib/webauthn/service";
import { isIdpFresh } from "@/lib/oidc/config";
import { rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";

/** `reauth` : le formulaire doit demander le mot de passe ; `mfa` : il doit demander le code du second facteur (`passkey` : la personne peut aussi le donner avec une passkey). L'un, l'autre ou les deux. */
export type ReauthRefusal = { error: string; reauth?: true; mfa?: true; passkey?: true; /** Compte sans mot de passe : le formulaire propose « Confirmer avec Google » à la place du mot de passe. */ google?: true };
export const REAUTH_FIELD = "confirmPassword";
/** Champ du formulaire qui porte le code du second facteur (code à 6 chiffres ou code de secours). */
export const MFA_FIELD = "mfaCode";
export const MFA_PROMPT = "Saisissez le code à 6 chiffres de votre application d'authentification (ou un code de secours), ou vérifiez votre passkey.";

/**
 * Compte SANS mot de passe (créé par Google, US-010) : il n'y a pas de mot de passe à redonner. La confirmation se fait ainsi :
 *  - un second facteur existe (application, passkey) : c'est lui qui confirme (les gardes `verifySecondFactorNow` / `verifySecondFactorAlways` le exigent) ;
 *  - sinon, une confirmation d'identité chez Google de moins de IDP_FRESH_MINUTES dans cette session (connexion Google, ou « Confirmer avec Google » : prompt=login&max_age=0).
 * Retourne true quand la confirmation est acquise.
 */
async function passwordlessConfirmed(u: CurrentUser): Promise<boolean> {
  if (await hasMfa(u.id)) return true;
  return isIdpFresh(u.idpVerifiedAt);
}
const GOOGLE_REAUTH = (what: string) => `Pour ${what}, confirmez d'abord votre identité avec Google : bouton « Confirmer avec Google ».`;

/** Faut-il redemander le second facteur ? Oui si la MFA est active et que cette session ne l'a pas vérifié dans les dernières minutes (jamais, pour une session rétablie par « Rester connecté »). */
export async function secondFactorNeeded(u: CurrentUser): Promise<boolean> {
  if (isMfaFresh(u.mfaVerifiedAt)) return false;
  return hasMfa(u.id);
}

/**
 * Contrôle le second facteur et marque la session. Retourne null s'il est bon, sinon le message.
 * Sans code saisi : une passkey vérifiée dans les dernières minutes dans cette session fait foi (preuve à usage unique).
 */
async function checkMfaCode(u: CurrentUser, code: string): Promise<string | null> {
  if (!code.trim()) return (await consumePasskeyProof(u.sessionId)) ? null : MFA_PROMPT;
  if (!(await allowSecondFactorAttempt(u.id, await headers()))) return TOO_MANY_MFA;
  const r = await checkSecondFactor(u, code);
  if (!r.ok) return "Code incorrect ou déjà utilisé. Attendez le code suivant de votre application, ou utilisez un code de secours.";
  await db.update(schema.sessions).set({ mfaVerifiedAt: new Date() }).where(eq(schema.sessions.id, u.sessionId));
  return null;
}

/**
 * Garde des actions sensibles (enregistrer, remplacer ou retirer une clé API).
 * Une session ouverte par mot de passe passe tout de suite. Une session rétablie par « Rester connecté » doit d'abord
 * recevoir le mot de passe (champ `confirmPassword`) ; une fois vérifié, elle est marquée et ne le redemande plus.
 * Avec la double authentification active, le code du second facteur (champ `mfaCode`) est aussi exigé quand la session ne l'a pas vérifié récemment.
 * Retourne null si l'action peut continuer, sinon le refus à renvoyer au formulaire.
 */
export async function confirmPasswordIfNeeded(u: CurrentUser, fd: FormData, what = "modifier une clé API"): Promise<ReauthRefusal | null> {
  const [row] = await db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, u.id));
  const passwordless = !!row && !row.hash;
  const needMfa = await secondFactorNeeded(u);
  // compte sans mot de passe : pas de champ mot de passe ; seule une confirmation Google est demandée quand aucun second facteur ne protège le compte
  const needGoogle = passwordless && !(await passwordlessConfirmed(u));
  const needPassword = !passwordless && !u.passwordVerified;
  if (!needPassword && !needMfa && !needGoogle) return null;
  const flags = { ...(needPassword ? { reauth: true as const } : {}), ...(needGoogle ? { google: true as const } : {}), ...(needMfa ? { mfa: true as const } : {}), ...(needMfa && (await passkeyCount(u.id)) > 0 ? { passkey: true as const } : {}) };
  if (needGoogle) return { error: GOOGLE_REAUTH(what), ...flags };
  const pw = String(fd.get(REAUTH_FIELD) ?? ""), code = String(fd.get(MFA_FIELD) ?? "");
  if ((needPassword && !pw) || (needMfa && !code.trim())) return { error: needPassword ? `Pour ${what}, confirmez votre mot de passe` + (needMfa ? " et saisissez votre code de vérification." : ".") : `Pour ${what}, saisissez votre code de vérification.`, ...flags };
  if (needPassword) {
    if (!(await allowAttempt("reauth-user", rateKey("user", u.id), 10))) return { error: "Trop de tentatives. Réessayez dans une heure.", ...flags };
    if (!row?.hash || !(await verifyPassword(pw, row.hash))) return { error: "Mot de passe incorrect.", ...flags };
    await db.update(schema.sessions).set({ passwordVerifiedAt: new Date() }).where(eq(schema.sessions.id, u.sessionId));
  }
  if (needMfa) {
    const bad = await checkMfaCode(u, code);
    // le mot de passe est déjà validé : seul le code reste à redonner
    if (bad) return { error: bad, mfa: true, ...(flags.passkey ? { passkey: true as const } : {}) };
  }
  return null;
}

/**
 * Mot de passe exigé À CHAQUE FOIS (données personnelles : export du compte, suppression), même sur une session ouverte par mot de passe :
 * un appareil laissé ouvert ne suffit pas à emporter ou à détruire un compte. Même limitation de tentatives que pour les clés API.
 * `field` : champ du formulaire qui porte le mot de passe. Retourne null si le mot de passe est correct.
 * Avec la double authentification active, le code du second facteur est ensuite exigé (champ `mfaCode`) quand la session ne l'a pas vérifié récemment : voir `verifySecondFactorNow`.
 */
export async function verifyPasswordNow(u: CurrentUser, password: string, what: string): Promise<{ error: string; field: string } | null> {
  const [row] = await db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, u.id));
  // compte sans mot de passe : voir passwordlessConfirmed (le formulaire n'affiche pas de champ mot de passe)
  if (row && !row.hash) return (await passwordlessConfirmed(u)) ? null : { error: GOOGLE_REAUTH(what), field: "google" };
  if (!password) return { error: `Pour ${what}, saisissez votre mot de passe.`, field: "password" };
  if (!(await allowAttempt("reauth-user", rateKey("user", u.id), 10))) return { error: "Trop de tentatives. Réessayez dans une heure.", field: "password" };
  if (!row?.hash || !(await verifyPassword(password, row.hash))) return { error: "Mot de passe incorrect.", field: "password" };
  await db.update(schema.sessions).set({ passwordVerifiedAt: new Date() }).where(eq(schema.sessions.id, u.sessionId));
  return null;
}

/**
 * Second facteur d'une action sensible (export, suppression, liaison/déliaison Google, ajout de passkey).
 *  - Compte AVEC mot de passe : null si la MFA est inactive, récemment vérifiée ou si le code est bon.
 *  - Compte SANS mot de passe ayant un second facteur : le second facteur remplace le mot de passe, il est donc exigé À CHAQUE FOIS
 *    (comme un compte avec mot de passe redonne son mot de passe), quelle que soit la fraîcheur de la session.
 *  - Compte sans mot de passe ni second facteur : rien ici ; la fenêtre « confirmation Google de moins de 5 minutes » (verifyPasswordNow) reste la seule garde, limite assumée (voir docs/guide-technique.md).
 */
export async function verifySecondFactorNow(u: CurrentUser, code: string): Promise<{ error: string; field: string } | null> {
  const [row] = await db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, u.id));
  if (row && !row.hash && (await hasMfa(u.id))) return verifySecondFactorAlways(u, code);
  if (!(await secondFactorNeeded(u))) return null;
  const bad = await checkMfaCode(u, code);
  return bad ? { error: bad, field: MFA_FIELD } : null;
}

/**
 * Gestion de la double authentification elle-même (désactiver, régénérer les codes) : second facteur exigé À CHAQUE FOIS, quelle que soit la fraîcheur de la session,
 * en plus du mot de passe. Retourne null si le code est bon.
 */
export async function verifySecondFactorAlways(u: CurrentUser, code: string): Promise<{ error: string; field: string } | null> {
  const bad = await checkMfaCode(u, code);
  return bad ? { error: bad, field: MFA_FIELD } : null;
}
