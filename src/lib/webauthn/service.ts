/**
 * Passkeys (WebAuthn) : accès base et vérifications. Les règles pures et la configuration sont dans config.ts.
 *
 * - Défis : stockés en base, à usage unique (supprimés à la première lecture, réussie ou non), valables CHALLENGE_MINUTES, liés à un compte ou à une session.
 * - Toujours `userVerification: required` : une passkey prouve la présence ET l'identité de la personne (biométrie ou code de l'appareil), donc elle vaut mot de passe + second facteur.
 * - Anti-rejeu : le compteur de signature est comparé par la bibliothèque (refus si non croissant) puis enregistré par une mise à jour conditionnelle (atomique).
 * - Aucune réponse ne distingue « justificatif inconnu » de « signature fausse » : un seul message pour l'appelant.
 */
import { and, asc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { randomBytes } from "node:crypto";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { sendEmail } from "@/lib/email/resend";
import { passkeyChangedEmail } from "@/lib/email/templates/passkey-changed";
import { forgetAllDevices } from "@/lib/remember";
import { hasTotp, passkeyCount, replaceRecoveryCodes, type MfaUser } from "@/lib/mfa/service";
import { canRemovePasskey, CHALLENGE_MINUTES, cleanPasskeyName, MAX_PASSKEYS, PASSKEY_PROOF_MINUTES, type WebAuthnConfig } from "./config";

export type PasskeyRow = typeof schema.webauthnCredentials.$inferSelect;
export const GENERIC_PASSKEY_FAILURE = "Cette passkey n'a pas pu être vérifiée. Réessayez, ou connectez-vous avec votre mot de passe.";

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64url");
const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

export async function passkeysOf(userId: string): Promise<PasskeyRow[]> {
  return db.select().from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, userId)).orderBy(asc(schema.webauthnCredentials.createdAt));
}

// --- défis -------------------------------------------------------------------------------------------------------------------------------------------------

type Bind = { userId?: string; sessionId?: string };
async function storeChallenge(challenge: string, purpose: "register" | "login" | "assert", bind: Bind = {}): Promise<string> {
  const id = randomBytes(24).toString("base64url");
  // ménage au passage : les défis échus ne servent plus à rien
  await db.delete(schema.webauthnChallenges).where(lt(schema.webauthnChallenges.expiresAt, new Date()));
  await db.insert(schema.webauthnChallenges).values({ id, challenge, purpose, userId: bind.userId ?? null, sessionId: bind.sessionId ?? null, expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60_000) });
  return id;
}
/** Consomme le défi (une seule fois) : bon identifiant, bon usage, bon compte ou session, pas échu. */
async function takeChallenge(id: string, purpose: "register" | "login" | "assert", bind: Bind = {}): Promise<string | null> {
  if (typeof id !== "string" || id.length < 16 || id.length > 100) return null;
  const t = schema.webauthnChallenges;
  const rows = await db.delete(t).where(and(
    eq(t.id, id), eq(t.purpose, purpose), gt(t.expiresAt, new Date()),
    bind.userId ? eq(t.userId, bind.userId) : isNull(t.userId),
    bind.sessionId ? eq(t.sessionId, bind.sessionId) : isNull(t.sessionId),
  )).returning({ challenge: t.challenge });
  return rows[0]?.challenge ?? null;
}

// --- ajout -------------------------------------------------------------------------------------------------------------------------------------------------

export async function registrationOptions(u: MfaUser, cfg: WebAuthnConfig): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string } | { error: string }> {
  const existing = await passkeysOf(u.id);
  if (existing.length >= MAX_PASSKEYS) return { error: `Vous avez déjà ${MAX_PASSKEYS} passkeys : retirez-en une avant d'en ajouter.` };
  const options = await generateRegistrationOptions({
    rpName: cfg.rpName, rpID: cfg.rpId, userName: u.email, userDisplayName: u.name,
    // identifiant opaque et stable du compte (jamais l'adresse e-mail) : une même passkey ne s'enregistre pas deux fois
    userID: new TextEncoder().encode(u.id),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return { options, challengeId: await storeChallenge(options.challenge, "register", { userId: u.id }) };
}

export type FinishRegistration = { ok: true; passkey: { id: string; name: string }; codes?: string[] } | { ok: false; error: string };
export async function finishRegistration(u: MfaUser, cfg: WebAuthnConfig, o: { challengeId: string; response: RegistrationResponseJSON; name: string }): Promise<FinishRegistration> {
  const fail = (error = "L'ajout de la passkey n'a pas abouti. Réessayez.") => ({ ok: false as const, error });
  const challenge = await takeChallenge(o.challengeId, "register", { userId: u.id });
  if (!challenge) return fail("Cette demande a expiré. Recommencez l'ajout de la passkey.");
  let info;
  try {
    const v = await verifyRegistrationResponse({ response: o.response, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpId, requireUserVerification: true });
    if (!v.verified || !v.registrationInfo.userVerified) return fail();
    info = v.registrationInfo;
  } catch { return fail(); }
  const cred = info.credential;
  const name = cleanPasskeyName(o.name, info.credentialDeviceType === "multiDevice" ? "Passkey synchronisée" : "Passkey de cet appareil");
  const out = await db.transaction(async (tx) => {
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, u.id));
    if (n >= MAX_PASSKEYS) return null;
    const totp = (await tx.select({ id: schema.userMfaFactors.id }).from(schema.userMfaFactors).where(and(eq(schema.userMfaFactors.userId, u.id), sql`${schema.userMfaFactors.confirmedAt} is not null`))).length > 0;
    const id = newId("pky");
    const inserted = await tx.insert(schema.webauthnCredentials).values({
      id, userId: u.id, credentialId: cred.id, publicKey: b64(cred.publicKey), counter: cred.counter,
      transports: cred.transports ?? o.response.response.transports ?? [], deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, name,
    }).onConflictDoNothing({ target: schema.webauthnCredentials.credentialId }).returning({ id: schema.webauthnCredentials.id });
    if (inserted.length !== 1) return null;
    // première protection du compte : dix codes de secours (affichés une fois) et révocation des appareils « Rester connecté » mémorisés avant, qui rouvriraient une session sans vérification
    let codes: string[] | undefined;
    if (!totp && n === 0) { codes = await replaceRecoveryCodes(tx, u.id); await forgetAllDevices(u.id, tx); }
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "passkey.added", entity: "User", entityId: u.id, summary: `${u.name} ajoute une passkey (« ${name} »).`, payload: { nom: name, type: info.credentialDeviceType, synchronisee: info.credentialBackedUp } });
    return { id, codes };
  });
  if (!out) return fail("Cette passkey est déjà enregistrée, ou la limite est atteinte.");
  notify(u, "added", name);
  return { ok: true, passkey: { id: out.id, name }, ...(out.codes ? { codes: out.codes } : {}) };
}

// --- retrait et nom ----------------------------------------------------------------------------------------------------------------------------------------

export async function removePasskey(u: MfaUser, passkeyId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const out = await db.transaction(async (tx) => {
    const [cred] = await tx.select().from(schema.webauthnCredentials).where(and(eq(schema.webauthnCredentials.id, passkeyId), eq(schema.webauthnCredentials.userId, u.id)));
    if (!cred) return { error: "Cette passkey n'existe plus.", name: undefined };
    // verrou sur l'utilisateur : un retrait de passkey et une déliaison de Google simultanés ne peuvent pas laisser le compte sans moyen de connexion
    await tx.execute(sql`select 1 from users where id = ${u.id} for update`);
    const [row] = await tx.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, u.id));
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, u.id));
    const [{ g }] = await tx.select({ g: sql<number>`count(*)::int` }).from(schema.userIdentities).where(eq(schema.userIdentities.userId, u.id));
    // un compte Google lié est un autre moyen de connexion : la dernière passkey peut alors être retirée
    const verdict = canRemovePasskey({ hasPassword: !!row?.hash || g > 0, passkeys: n });
    if (!verdict.ok) return { error: verdict.reason, name: undefined };
    await tx.delete(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.id, cred.id));
    // plus aucun second facteur : codes de secours supprimés, sessions encore en attente supprimées (les ouvrir donnerait accès sans vérification)
    if (n === 1 && (await tx.select({ id: schema.userMfaFactors.id }).from(schema.userMfaFactors).where(and(eq(schema.userMfaFactors.userId, u.id), sql`${schema.userMfaFactors.confirmedAt} is not null`))).length === 0) {
      await tx.delete(schema.mfaRecoveryCodes).where(eq(schema.mfaRecoveryCodes.userId, u.id));
      await tx.delete(schema.sessions).where(and(eq(schema.sessions.userId, u.id), eq(schema.sessions.mfaPending, true)));
    }
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "passkey.removed", entity: "User", entityId: u.id, summary: `${u.name} retire une passkey (« ${cred.name} »).`, payload: { nom: cred.name, restantes: n - 1 } });
    return { error: undefined, name: cred.name };
  });
  if (out.error !== undefined) return { ok: false, error: out.error };
  notify(u, "removed", out.name);
  return { ok: true };
}

export async function renamePasskey(userId: string, passkeyId: string, raw: string): Promise<string | null> {
  const name = cleanPasskeyName(raw, "");
  if (!name) return null;
  const rows = await db.update(schema.webauthnCredentials).set({ name }).where(and(eq(schema.webauthnCredentials.id, passkeyId), eq(schema.webauthnCredentials.userId, userId))).returning({ id: schema.webauthnCredentials.id });
  return rows.length === 1 ? name : null;
}

// --- connexion et vérification -------------------------------------------------------------------------------------------------------------------------------

/** Défi de connexion. Sans `userId` (connexion sans mot de passe) : aucun justificatif désigné, l'appareil propose ses passkeys ; rien ne révèle quelle adresse a un compte. */
export async function authenticationOptions(cfg: WebAuthnConfig, o: { userId: string; sessionId: string } | null): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }> {
  const creds = o ? await passkeysOf(o.userId) : [];
  const options = await generateAuthenticationOptions({
    rpID: cfg.rpId, userVerification: "required",
    allowCredentials: o ? creds.map((c) => ({ id: c.credentialId, transports: c.transports })) : undefined,
  });
  const challengeId = o ? await storeChallenge(options.challenge, "assert", { sessionId: o.sessionId }) : await storeChallenge(options.challenge, "login");
  return { options, challengeId };
}

export type Assertion = { ok: true; userId: string; passkeyId: string; name: string } | { ok: false };
/**
 * Vérifie la réponse de l'appareil. `expect` : `login` (aucun compte connu : le justificatif désigne le compte) ou `session` (le justificatif doit appartenir à ce compte).
 * Défi consommé dans tous les cas ; compteur de signature : refus s'il ne progresse pas, puis enregistrement atomique.
 */
export async function verifyAssertion(cfg: WebAuthnConfig, o: { challengeId: string; response: AuthenticationResponseJSON; expect: { kind: "login" } | { kind: "session"; userId: string; sessionId: string } }): Promise<Assertion> {
  const NO: Assertion = { ok: false };
  const challenge = o.expect.kind === "login" ? await takeChallenge(o.challengeId, "login") : await takeChallenge(o.challengeId, "assert", { sessionId: o.expect.sessionId });
  if (!challenge || typeof o.response?.id !== "string" || o.response.id.length > 1400) return NO;
  const [cred] = await db.select().from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.credentialId, o.response.id));
  if (!cred) return NO;
  if (o.expect.kind === "session" && cred.userId !== o.expect.userId) return NO;
  // la poignée de compte renvoyée par l'appareil, quand elle existe, doit désigner le même compte
  const handle = o.response.response?.userHandle;
  if (handle != null && handle !== "" && (typeof handle !== "string" || Buffer.from(handle, "base64url").toString("utf8") !== cred.userId)) return NO;
  try {
    const v = await verifyAuthenticationResponse({
      response: o.response, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpId, requireUserVerification: true,
      credential: { id: cred.credentialId, publicKey: fromB64(cred.publicKey), counter: Number(cred.counter), transports: cred.transports as never },
    });
    if (!v.verified || !v.authenticationInfo.userVerified) return NO;
    // anti-rejeu atomique : le compteur ne s'enregistre que si personne ne l'a fait avancer entre-temps
    const took = await db.update(schema.webauthnCredentials)
      .set({ counter: v.authenticationInfo.newCounter, lastUsedAt: new Date(), backedUp: v.authenticationInfo.credentialBackedUp })
      .where(and(eq(schema.webauthnCredentials.id, cred.id), eq(schema.webauthnCredentials.counter, cred.counter))).returning({ id: schema.webauthnCredentials.id });
    return took.length === 1 ? { ok: true, userId: cred.userId, passkeyId: cred.id, name: cred.name } : NO;
  } catch { return NO; }
}

// --- preuve de session (actions sensibles) ---------------------------------------------------------------------------------------------------------------

/** Passkey vérifiée dans cette session : le second facteur est frais, et la preuve à usage unique des actions « à chaque fois » est posée. */
export async function markPasskeyProof(sessionId: string): Promise<void> {
  const now = new Date();
  await db.update(schema.sessions).set({ mfaVerifiedAt: now, passkeyVerifiedAt: now }).where(eq(schema.sessions.id, sessionId));
}
/** Consomme la preuve (une seule action sensible par vérification) ; vraie si elle date de moins de PASSKEY_PROOF_MINUTES. */
export async function consumePasskeyProof(sessionId: string): Promise<boolean> {
  const rows = await db.update(schema.sessions).set({ passkeyVerifiedAt: null })
    .where(and(eq(schema.sessions.id, sessionId), gt(schema.sessions.passkeyVerifiedAt, new Date(Date.now() - PASSKEY_PROOF_MINUTES * 60_000)))).returning({ id: schema.sessions.id });
  return rows.length === 1;
}

/** Alerte par e-mail, sans bloquer la réponse (un échec d'envoi n'annule rien). */
function notify(u: MfaUser, change: "added" | "removed", passkeyName: string) {
  const when = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
  void sendEmail({ to: u.email, ...passkeyChangedEmail({ appUrl: appUrl(), when, change, passkeyName, name: u.name.split(" ")[0] }) });
}

export { hasTotp, passkeyCount };
