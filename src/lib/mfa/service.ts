/**
 * Double authentification (MFA) : accès base. Les règles pures sont dans totp.ts, recovery.ts et policy.ts.
 *
 * - Un seul facteur TOTP par utilisateur (`user_mfa_factors`) ; tant que `confirmed_at` est vide, l'activation n'est pas finie et la connexion ne demande rien.
 * - Anti-rejeu : le pas TOTP accepté est enregistré par une mise à jour conditionnelle (atomique) ; un code déjà utilisé, ou plus ancien, échoue.
 * - Codes de secours : 10, hachés, consommés par une mise à jour conditionnelle (atomique).
 */
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { clientIp, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { decryptSecret, encryptSecret } from "@/lib/secret";
import { forgetAllDevices } from "@/lib/remember";
import { sendEmail } from "@/lib/email/resend";
import { mfaChangedEmail } from "@/lib/email/templates/mfa-changed";
import { MFA_ATTEMPTS_PER_HOUR_IP, MFA_ATTEMPTS_PER_HOUR_USER } from "./policy";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "./recovery";
import { generateSecret, looksLikeTotpCode, verifyTotp } from "./totp";

export type MfaUser = { id: string; name: string; email: string; tenantId: string };

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");

/** Le facteur confirmé de l'utilisateur, ou null : c'est ce qui décide si la connexion demande un second facteur. */
export async function confirmedFactor(userId: string) {
  const [row] = await db.select().from(schema.userMfaFactors).where(and(eq(schema.userMfaFactors.userId, userId), isNotNull(schema.userMfaFactors.confirmedAt)));
  return row ?? null;
}
/** Application d'authentification (TOTP) active. */
export async function hasTotp(userId: string): Promise<boolean> {
  return !!(await confirmedFactor(userId));
}
export async function passkeyCount(userId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, userId));
  return r?.n ?? 0;
}
/** Un second facteur existe : application d'authentification OU au moins une passkey. C'est ce qui décide si la connexion par mot de passe demande une vérification. */
export async function hasMfa(userId: string): Promise<boolean> {
  return (await hasTotp(userId)) || (await passkeyCount(userId)) > 0;
}
export async function recoveryCodesLeft(userId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.mfaRecoveryCodes).where(and(eq(schema.mfaRecoveryCodes.userId, userId), isNull(schema.mfaRecoveryCodes.usedAt)));
  return r?.n ?? 0;
}

/** Limitation de débit des essais de second facteur : par compte, puis par adresse IP. Les deux compteurs avancent toujours. */
export async function allowSecondFactorAttempt(userId: string, headers: Headers): Promise<boolean> {
  const byUser = await allowAttempt("mfa-user", rateKey("user", userId), MFA_ATTEMPTS_PER_HOUR_USER);
  const byIp = await allowAttempt("mfa-ip", rateKey("ip", clientIp(headers)), MFA_ATTEMPTS_PER_HOUR_IP);
  if (!byUser || !byIp) await recordLimitReached(userId, byUser ? "ip" : "compte");
  return byUser && byIp;
}

/**
 * Au dépassement de la limite : un événement au journal (pas d'e-mail), au plus un par heure et par compte pour ne pas inonder le journal pendant un acharnement.
 * Un échec d'écriture du journal ne doit pas changer le verdict (l'essai est refusé de toute façon).
 */
async function recordLimitReached(userId: string, limite: "compte" | "ip"): Promise<void> {
  try {
    const [u] = await db.select({ name: schema.users.name, tenantId: schema.users.tenantId }).from(schema.users).where(eq(schema.users.id, userId));
    if (!u) return;
    if (!(await allowAttempt("mfa-limit-logged", rateKey("user", userId), 1))) return; // déjà consigné dans l'heure
    await recordAudit(db, { tenantId: u.tenantId, actor: userActor(userId), type: "mfa.attempts_limited", entity: "User", entityId: userId, summary: `Trop d'essais de second facteur pour ${u.name} : les essais sont suspendus pendant une heure.`, payload: { limite } });
  } catch (e) { console.error("[mfa] journal de la limite d'essais", e); }
}
export const TOO_MANY_MFA = "Trop de tentatives. Réessayez dans une heure.";

/** Début d'activation : un nouveau secret (l'ancien non confirmé est remplacé). Refusé si la MFA est déjà active. */
export async function startEnrollment(userId: string): Promise<{ secret: string } | { alreadyEnabled: true }> {
  if (await hasTotp(userId)) return { alreadyEnabled: true };
  const secret = generateSecret();
  // un seul facteur par utilisateur (unique sur user_id) : deux débuts d'activation simultanés ne se heurtent pas (le second remplace le secret du premier),
  // et ne touchent jamais un facteur déjà confirmé (condition sur confirmed_at ; si un facteur confirmé a surgi entre-temps, rien n'est écrit)
  const rows = await db.insert(schema.userMfaFactors).values({ id: newId("mfa"), userId, secretEnc: encryptSecret(secret) })
    .onConflictDoUpdate({ target: schema.userMfaFactors.userId, set: { secretEnc: encryptSecret(secret), lastUsedStep: null }, setWhere: isNull(schema.userMfaFactors.confirmedAt) })
    .returning({ id: schema.userMfaFactors.id });
  if (rows.length !== 1) return { alreadyEnabled: true };
  return { secret };
}

/** Secret en cours d'activation (non confirmé), pour contrôler le premier code. */
export async function pendingEnrollmentSecret(userId: string): Promise<string | null> {
  const [row] = await db.select().from(schema.userMfaFactors).where(and(eq(schema.userMfaFactors.userId, userId), isNull(schema.userMfaFactors.confirmedAt)));
  return row ? decryptSecret(row.secretEnc) : null;
}

/** Remplace tous les codes de secours de l'utilisateur par 10 nouveaux ; retourne les codes en clair (affichés une seule fois). */
export async function replaceRecoveryCodes(tx: Pick<typeof db, "insert" | "delete">, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await tx.delete(schema.mfaRecoveryCodes).where(eq(schema.mfaRecoveryCodes.userId, userId));
  await tx.insert(schema.mfaRecoveryCodes).values(codes.map((c) => ({ id: newId("rcv"), userId, codeHash: hashRecoveryCode(normalizeRecoveryCode(c)!) })));
  return codes;
}

/**
 * Fin d'activation : le code saisi doit correspondre au secret non confirmé. Le facteur est alors confirmé, les 10 codes de secours créés et la session marquée « second facteur vérifié ».
 * Retourne les codes de secours en clair, ou null si le code est faux (ou si rien n'est en cours d'activation).
 */
export async function confirmEnrollment(u: MfaUser, sessionId: string, rawCode: string): Promise<string[] | null> {
  const [row] = await db.select().from(schema.userMfaFactors).where(and(eq(schema.userMfaFactors.userId, u.id), isNull(schema.userMfaFactors.confirmedAt)));
  if (!row) return null;
  const step = verifyTotp(decryptSecret(row.secretEnc), rawCode);
  if (step === null) return null;
  return db.transaction(async (tx) => {
    const done = await tx.update(schema.userMfaFactors).set({ confirmedAt: new Date(), lastUsedStep: step })
      .where(and(eq(schema.userMfaFactors.id, row.id), isNull(schema.userMfaFactors.confirmedAt))).returning({ id: schema.userMfaFactors.id });
    if (done.length !== 1) return null;
    const codes = await replaceRecoveryCodes(tx, u.id);
    await tx.update(schema.sessions).set({ mfaVerifiedAt: new Date() }).where(eq(schema.sessions.id, sessionId));
    // un appareil « Rester connecté » mémorisé AVANT l'activation rouvrirait une session sans second facteur : tous les jetons existants sont révoqués
    // (ceux émis après un second facteur réussi, à la connexion suivante, restent valables)
    await forgetAllDevices(u.id, tx);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "mfa.enabled", entity: "User", entityId: u.id, summary: `${u.name} active la double authentification (application d'authentification).`, payload: { methode: "totp", codesDeSecours: codes.length } });
    return codes;
  }).then((codes) => { if (codes) notify(u, true); return codes; });
}

export type SecondFactorResult = { ok: true; method: "totp" | "recovery"; recoveryLeft?: number } | { ok: false; reason: "invalid" | "no_factor" };

/**
 * Contrôle un second facteur saisi : code à 6 chiffres (TOTP) ou code de secours. Consomme le pas TOTP ou le code de secours de façon atomique.
 * Un code de secours utilisé est consigné au journal (`mfa.recovery_used`). La limitation de débit est faite par l'appelant (`allowSecondFactorAttempt`).
 */
export async function checkSecondFactor(u: MfaUser, raw: string): Promise<SecondFactorResult> {
  const factor = await confirmedFactor(u.id);
  const input = raw.trim();
  // sans application d'authentification (compte protégé par passkeys seulement), seuls les codes de secours se saisissent
  if (!factor && (await passkeyCount(u.id)) === 0) return { ok: false, reason: "no_factor" };
  if (looksLikeTotpCode(input)) {
    if (!factor) return { ok: false, reason: "invalid" };
    const step = verifyTotp(decryptSecret(factor.secretEnc), input, { lastUsedStep: factor.lastUsedStep });
    if (step === null) return { ok: false, reason: "invalid" };
    // anti-rejeu atomique : deux requêtes simultanées avec le même code ne passent pas toutes les deux
    const took = await db.update(schema.userMfaFactors).set({ lastUsedStep: step })
      .where(and(eq(schema.userMfaFactors.id, factor.id), or(isNull(schema.userMfaFactors.lastUsedStep), lt(schema.userMfaFactors.lastUsedStep, step)))).returning({ id: schema.userMfaFactors.id });
    return took.length === 1 ? { ok: true, method: "totp" } : { ok: false, reason: "invalid" };
  }
  const canonical = normalizeRecoveryCode(input);
  if (!canonical) return { ok: false, reason: "invalid" };
  const used = await db.update(schema.mfaRecoveryCodes).set({ usedAt: new Date() })
    .where(and(eq(schema.mfaRecoveryCodes.userId, u.id), eq(schema.mfaRecoveryCodes.codeHash, hashRecoveryCode(canonical)), isNull(schema.mfaRecoveryCodes.usedAt))).returning({ id: schema.mfaRecoveryCodes.id });
  if (used.length !== 1) return { ok: false, reason: "invalid" };
  const left = await recoveryCodesLeft(u.id);
  await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "mfa.recovery_used", entity: "User", entityId: u.id, summary: `${u.name} utilise un code de secours (${left} restant${left > 1 ? "s" : ""}).`, payload: { restants: left } });
  return { ok: true, method: "recovery", recoveryLeft: left };
}

/** Désactivation : facteur et codes de secours supprimés ; les autres sessions de la personne restent ouvertes. */
export async function disableMfa(u: MfaUser): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id));
    // des passkeys restantes gardent le compte protégé : leurs codes de secours et les sessions en attente (elles attendent une passkey) restent en place
    const [{ n: passkeys }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, u.id));
    if (passkeys === 0) {
      await tx.delete(schema.mfaRecoveryCodes).where(eq(schema.mfaRecoveryCodes.userId, u.id));
      // une session encore « en attente » de cet utilisateur est supprimée : la rendre ouverte (mfaPending=false) donnerait accès à qui n'a pas fourni le second facteur
      await tx.delete(schema.sessions).where(and(eq(schema.sessions.userId, u.id), eq(schema.sessions.mfaPending, true)));
    }
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "mfa.disabled", entity: "User", entityId: u.id, summary: `${u.name} désactive la double authentification.` });
  });
  notify(u, false);
}

/** Nouveaux codes de secours : les anciens, utilisés ou non, ne valent plus rien. */
export async function regenerateRecoveryCodes(u: MfaUser): Promise<string[]> {
  return db.transaction(async (tx) => {
    const codes = await replaceRecoveryCodes(tx, u.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "mfa.recovery_regenerated", entity: "User", entityId: u.id, summary: `${u.name} régénère ses codes de secours (les anciens sont invalidés).`, payload: { codes: codes.length } });
    return codes;
  });
}

/** Alerte par e-mail, sans bloquer la réponse (un échec d'envoi n'annule rien). */
function notify(u: MfaUser, enabled: boolean) {
  const when = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
  void sendEmail({ to: u.email, ...mfaChangedEmail({ appUrl: appUrl(), when, enabled, name: u.name.split(" ")[0] }) });
}
