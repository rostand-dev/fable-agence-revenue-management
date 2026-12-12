"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { db, ensureMigrated, schema } from "@/db";
import { completeMfaLogin, createSession, getPendingMfaUser, requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { clientIp, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { allowSecondFactorAttempt, TOO_MANY_MFA } from "@/lib/mfa/service";
import { verifyPasswordNow, verifySecondFactorAlways, verifySecondFactorNow } from "@/lib/reauth";
import { issueRememberToken } from "@/lib/remember";
import { cancelDeletionOnLogin, deletionStateAtLogin, DELETION_IN_PROGRESS_MESSAGE, frenchDay } from "@/lib/services/account-deletion";
import { PASSKEY_LOGIN_PER_HOUR_IP, PASSKEY_OPTIONS_PER_HOUR_IP, PASSKEYS_OFF, passkeysEnabledFor, requestOrigin, webauthnConfig } from "@/lib/webauthn/config";
import { authenticationOptions, finishRegistration, GENERIC_PASSKEY_FAILURE, markPasskeyProof, registrationOptions, removePasskey, renamePasskey, verifyAssertion } from "@/lib/webauthn/service";

/** Résultats sérialisables renvoyés au navigateur (les actions de ce fichier sont appelées par du code client, pas par un formulaire). */
export type PasskeyRequestOptions = { options: PublicKeyCredentialRequestOptionsJSON; challengeId: string };
export type PasskeyCreationOptions = { options: PublicKeyCredentialCreationOptionsJSON; challengeId: string };
export type PasskeyFail = { ok?: false; error: string; field?: string; expired?: true; deletionPending?: string };
/** `redirectTo` : la session est ouverte, le navigateur doit y aller. */
export type PasskeyLoginResult = { ok: true; redirectTo: string } | PasskeyFail;
export type PasskeyState = { error?: string; ok?: string; field?: string };

const TOO_MANY = "Trop de tentatives. Réessayez dans une heure.";
const DEMO_REFUSAL = "Le compte de démonstration ne peut pas utiliser de passkey : il est partagé et ses données sont fictives.";

/** Les passkeys ne sont offertes que depuis une origine déclarée (WEBAUTHN_ORIGINS) : sinon tout est refusé, sans détail. */
async function enabledConfig() {
  const cfg = webauthnConfig();
  return passkeysEnabledFor(requestOrigin(await headers()), cfg) ? cfg : null;
}
const ipKey = async () => rateKey("ip", clientIp(await headers()));

// --- connexion sans mot de passe -------------------------------------------------------------------------------------------------------------------------------

/** Défi de connexion sans mot de passe : même réponse pour tout le monde (aucun compte n'est désigné), limitée par adresse IP. */
export async function passkeyLoginOptionsAction(): Promise<PasskeyRequestOptions | PasskeyFail> {
  await ensureMigrated();
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowAttempt("passkey-options-ip", await ipKey(), PASSKEY_OPTIONS_PER_HOUR_IP))) return { error: TOO_MANY };
  return authenticationOptions(cfg, null);
}

/**
 * Connexion par passkey seule : la réponse de l'appareil désigne le compte. Présence et identité vérifiées (userVerification required) : pas de second facteur à donner,
 * `mfa_verified_at` est posé. Un seul message d'échec, que le justificatif soit inconnu, faux ou rejoué.
 */
export async function passkeyLoginAction(input: { challengeId: string; response: AuthenticationResponseJSON; remember?: boolean; cancelDeletion?: boolean }): Promise<PasskeyLoginResult> {
  await ensureMigrated();
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowAttempt("passkey-login-ip", await ipKey(), PASSKEY_LOGIN_PER_HOUR_IP))) return { error: TOO_MANY };
  const r = await verifyAssertion(cfg, { challengeId: input?.challengeId, response: input?.response, expect: { kind: "login" } });
  if (!r.ok) return { error: GENERIC_PASSKEY_FAILURE };
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, r.userId));
  if (!u || isProtectedDemoAccount(u.email)) return { error: GENERIC_PASSKEY_FAILURE };
  // même règle qu'au mot de passe (US-123) : suppression échue = refus ; délai de grâce = la personne confirme que se connecter annule la suppression
  const deletion = await deletionStateAtLogin(u.id);
  if (deletion.state === "due") return { error: DELETION_IN_PROGRESS_MESSAGE };
  if (deletion.state === "grace" && !input.cancelDeletion) return { error: "Votre compte est en cours de suppression.", deletionPending: frenchDay(deletion.purgeAt) };
  // la trace d'abord : pas de session ouverte sans événement de connexion
  await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "passkey.login", entity: "User", entityId: u.id, summary: `${u.name} se connecte avec la passkey « ${r.name} ».`, payload: { nom: r.name } });
  await createSession(u.id, { mfaVerified: true });
  if (input.remember) await issueRememberToken(u.id);
  if (await cancelDeletionOnLogin(u.id).catch(() => false)) return { ok: true, redirectTo: "/?suppression=annulee" };
  return { ok: true, redirectTo: "/" };
}

// --- second facteur à la connexion par mot de passe ---------------------------------------------------------------------------------------------------------

export async function passkeySecondFactorOptionsAction(): Promise<PasskeyRequestOptions | PasskeyFail> {
  await ensureMigrated();
  const pending = await getPendingMfaUser();
  if (!pending) return { error: "La vérification a expiré. Reconnectez-vous avec votre mot de passe.", expired: true };
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowAttempt("passkey-options-ip", await ipKey(), PASSKEY_OPTIONS_PER_HOUR_IP))) return { error: TOO_MANY };
  return authenticationOptions(cfg, { userId: pending.id, sessionId: pending.sessionId });
}

/** Second temps de la connexion avec une passkey du compte (même limitation d'essais que le code). */
export async function passkeySecondFactorVerifyAction(input: { challengeId: string; response: AuthenticationResponseJSON; remember?: boolean }): Promise<PasskeyLoginResult> {
  await ensureMigrated();
  const pending = await getPendingMfaUser();
  if (!pending) return { error: "La vérification a expiré. Reconnectez-vous avec votre mot de passe.", expired: true };
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowSecondFactorAttempt(pending.id, await headers()))) return { error: TOO_MANY_MFA };
  const r = await verifyAssertion(cfg, { challengeId: input?.challengeId, response: input?.response, expect: { kind: "session", userId: pending.id, sessionId: pending.sessionId } });
  if (!r.ok) return { error: GENERIC_PASSKEY_FAILURE };
  await recordAudit(db, { tenantId: pending.tenantId, actor: userActor(pending.id), type: "account.login", entity: "User", entityId: pending.id, summary: `${pending.name} se connecte (double authentification, passkey « ${r.name} »).`, payload: { methode: "passkey", nom: r.name } });
  if (!(await completeMfaLogin(pending.sessionId))) return { error: "La vérification a expiré. Reconnectez-vous avec votre mot de passe.", expired: true };
  if (input.remember) await issueRememberToken(pending.id);
  if (await cancelDeletionOnLogin(pending.id).catch(() => false)) return { ok: true, redirectTo: "/?suppression=annulee" };
  return { ok: true, redirectTo: "/" };
}

// --- gestion des passkeys (page Sécurité) ---------------------------------------------------------------------------------------------------------------------------

/** Début d'ajout : mot de passe exigé à chaque fois (une session volée ne doit pas suffire à poser une passkey), puis second facteur si la session ne l'a pas vérifié récemment. */
export async function passkeyRegisterOptionsAction(input: { password: string; mfaCode?: string }): Promise<PasskeyCreationOptions | PasskeyFail> {
  const u = await requireUser({ security: true });
  if (isProtectedDemoAccount(u.email)) return { error: DEMO_REFUSAL };
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  const badPw = await verifyPasswordNow(u, String(input?.password ?? ""), "ajouter une passkey");
  if (badPw) return badPw;
  const badMfa = await verifySecondFactorNow(u, String(input?.mfaCode ?? ""));
  if (badMfa) return badMfa;
  if (!(await allowAttempt("passkey-register-user", rateKey("user", u.id), 20))) return { error: TOO_MANY };
  return registrationOptions(u, cfg);
}

/** Fin d'ajout : la réponse de l'appareil est vérifiée (défi à usage unique, origine, RP ID, vérification de l'utilisateur). Au premier facteur du compte : dix codes de secours, montrés une fois. */
export async function passkeyRegisterFinishAction(input: { challengeId: string; response: RegistrationResponseJSON; name: string }): Promise<{ ok: true; name: string; codes?: string[] } | PasskeyFail> {
  const u = await requireUser({ security: true });
  if (isProtectedDemoAccount(u.email)) return { error: DEMO_REFUSAL };
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  const r = await finishRegistration(u, cfg, { challengeId: input?.challengeId, response: input?.response, name: String(input?.name ?? "") });
  if (!r.ok) return { error: r.error };
  revalidatePath("/parametres/compte");
  return { ok: true, name: r.passkey.name, ...(r.codes ? { codes: r.codes } : {}) };
}

export async function renamePasskeyAction(_: PasskeyState, fd: FormData): Promise<PasskeyState> {
  const u = await requireUser({ security: true });
  const name = await renamePasskey(u.id, String(fd.get("id") ?? ""), String(fd.get("name") ?? ""));
  if (!name) return { error: "Indiquez un nom (60 caractères au plus).", field: "name" };
  revalidatePath("/parametres/compte");
  return { ok: `Passkey renommée en « ${name} ».` };
}

/** Retrait : mot de passe PUIS second facteur (code, code de secours ou passkey), à chaque fois. Refusé si c'est le dernier moyen de connexion sans mot de passe. */
export async function removePasskeyAction(_: PasskeyState, fd: FormData): Promise<PasskeyState> {
  const u = await requireUser({ security: true });
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "retirer une passkey");
  if (badPw) return badPw;
  const badCode = await verifySecondFactorAlways(u, String(fd.get("mfaCode") ?? ""));
  if (badCode) return badCode;
  const r = await removePasskey(u, String(fd.get("id") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/parametres/compte");
  return { ok: "Passkey retirée." };
}

// --- preuve par passkey pour les actions sensibles ------------------------------------------------------------------------------------------------------------------

export async function passkeyProofOptionsAction(): Promise<PasskeyRequestOptions | PasskeyFail> {
  const u = await requireUser({ security: true });
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowAttempt("passkey-options-ip", await ipKey(), PASSKEY_OPTIONS_PER_HOUR_IP))) return { error: TOO_MANY };
  return authenticationOptions(cfg, { userId: u.id, sessionId: u.sessionId });
}

/** Une passkey du compte fait office de second facteur pour l'action sensible qui suit (preuve à usage unique, deux minutes) et rafraîchit la vérification de la session. */
export async function passkeyProofVerifyAction(input: { challengeId: string; response: AuthenticationResponseJSON }): Promise<{ ok: true } | PasskeyFail> {
  const u = await requireUser({ security: true });
  const cfg = await enabledConfig();
  if (!cfg) return { error: PASSKEYS_OFF };
  if (!(await allowSecondFactorAttempt(u.id, await headers()))) return { error: TOO_MANY_MFA };
  const r = await verifyAssertion(cfg, { challengeId: input?.challengeId, response: input?.response, expect: { kind: "session", userId: u.id, sessionId: u.sessionId } });
  if (!r.ok) return { error: GENERIC_PASSKEY_FAILURE };
  await markPasskeyProof(u.sessionId);
  return { ok: true };
}
