"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { isMfaFresh, mfaIssuerFromEnv } from "@/lib/mfa/policy";
import { qrSvg } from "@/lib/mfa/qr";
import { allowSecondFactorAttempt, confirmEnrollment, disableMfa, hasMfa, regenerateRecoveryCodes, startEnrollment, TOO_MANY_MFA } from "@/lib/mfa/service";
import { groupSecret, otpauthUri } from "@/lib/mfa/totp";
import { hasPassword } from "@/lib/oidc/service";
import { isIdpFresh } from "@/lib/oidc/config";
import { MFA_FIELD, verifyPasswordNow, verifySecondFactorAlways } from "@/lib/reauth";

/** `enroll` : secret et QR à scanner (activation en cours) ; `codes` : codes de secours, montrés une seule fois ; `field` : champ en cause. */
export type MfaState = { error?: string; field?: string; ok?: string; enroll?: { secret: string; svg: string }; codes?: string[] };

/** Le compte de démonstration n'a jamais de MFA : il est partagé et ses identifiants sont publics. */
const DEMO_MFA_REFUSAL = "Le compte de démonstration ne peut pas activer la double authentification : il est partagé et ses données sont fictives.";
const refuseDemo = (email: string): MfaState | null => (isProtectedDemoAccount(email) ? { error: DEMO_MFA_REFUSAL } : null);

/** Début d'activation : nouveau secret, QR code en SVG. Rien ne change pour la connexion tant que le code n'est pas confirmé. */
export async function startMfaEnrollmentAction(_: MfaState, __: FormData): Promise<MfaState> {
  const u = await requireUser({ security: true });
  const demo = refuseDemo(u.email);
  if (demo) return demo;
  const r = await startEnrollment(u.id);
  if ("alreadyEnabled" in r) return { error: "La double authentification est déjà activée." };
  const svg = await qrSvg(otpauthUri({ secret: r.secret, account: u.email, issuer: mfaIssuerFromEnv() }));
  return { enroll: { secret: groupSecret(r.secret), svg } };
}

/** Fin d'activation : le premier code prouve que l'application est bien configurée. Retourne les 10 codes de secours (affichés une seule fois). */
export async function confirmMfaEnrollmentAction(_: MfaState, fd: FormData): Promise<MfaState> {
  const u = await requireUser({ security: true });
  const demo = refuseDemo(u.email);
  if (demo) return demo;
  // le mot de passe est exigé à chaque activation (une session volée ne doit pas suffire à poser un second facteur) ; contrôlé avant le code, qui n'est alors pas consommé
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "activer la double authentification");
  if (badPw) return badPw;
  // compte sans mot de passe : une session sans preuve récente (Google ou second facteur déjà en place) ne suffit pas à poser un second facteur
  if (!(await hasPassword(u.id)) && !isIdpFresh(u.idpVerifiedAt) && !isMfaFresh(u.mfaVerifiedAt)) return { error: "Pour activer la double authentification, confirmez d'abord votre identité avec Google : bouton « Confirmer avec Google ».", field: "google" };
  if (!(await allowSecondFactorAttempt(u.id, await headers()))) return { error: TOO_MANY_MFA, field: MFA_FIELD };
  const codes = await confirmEnrollment(u, u.sessionId, String(fd.get(MFA_FIELD) ?? ""));
  if (!codes) return { error: "Code incorrect ou expiré. Vérifiez l'heure de votre téléphone et saisissez le code affiché maintenant.", field: MFA_FIELD };
  revalidatePath("/parametres/compte");
  return { ok: "La double authentification est activée.", codes };
}

/** Désactivation : mot de passe PUIS second facteur, à chaque fois. */
export async function disableMfaAction(_: MfaState, fd: FormData): Promise<MfaState> {
  const u = await requireUser({ security: true });
  if (!(await hasMfa(u.id))) return { error: "La double authentification n'est pas activée." };
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "désactiver la double authentification");
  if (badPw) return badPw;
  const badCode = await verifySecondFactorAlways(u, String(fd.get(MFA_FIELD) ?? ""));
  if (badCode) return badCode;
  await disableMfa(u);
  revalidatePath("/parametres/compte");
  return { ok: "La double authentification est désactivée." };
}

/** Nouveaux codes de secours : mot de passe PUIS second facteur ; les anciens codes cessent de fonctionner. */
export async function regenerateRecoveryCodesAction(_: MfaState, fd: FormData): Promise<MfaState> {
  const u = await requireUser({ security: true });
  if (!(await hasMfa(u.id))) return { error: "La double authentification n'est pas activée." };
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "régénérer vos codes de secours");
  if (badPw) return badPw;
  const badCode = await verifySecondFactorAlways(u, String(fd.get(MFA_FIELD) ?? ""));
  if (badCode) return badCode;
  const codes = await regenerateRecoveryCodes(u);
  revalidatePath("/parametres/compte");
  return { ok: "Nouveaux codes de secours générés. Les anciens ne fonctionnent plus.", codes };
}
