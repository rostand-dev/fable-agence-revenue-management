"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { clientIp, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { googleEnabledFor, GOOGLE_OFF } from "@/lib/oidc/config";
import { beginAuthorization } from "@/lib/oidc/flow";
import { googleIdentityOf, unlinkGoogleIdentity } from "@/lib/oidc/service";
import { verifyPasswordNow, verifySecondFactorNow } from "@/lib/reauth";
import { requestOrigin } from "@/lib/webauthn/config";

export type IdentityState = { error?: string; ok?: string; field?: string };
const DEMO_REFUSAL = "Le compte de démonstration ne peut pas être lié à Google : il est partagé et ses données sont fictives.";

/**
 * Lier Google (Paramètres › Sécurité) : confirmation de l'identité d'abord (mot de passe, ou second facteur / confirmation Google pour un compte sans mot de passe), puis second facteur
 * si la session ne l'a pas vérifié récemment. Seulement ensuite la personne part chez Google ; la liaison est faite au retour (route callback), jamais sur l'adresse e-mail.
 */
export async function startGoogleLinkAction(_: IdentityState, fd: FormData): Promise<IdentityState> {
  const u = await requireUser();
  if (isProtectedDemoAccount(u.email)) return { error: DEMO_REFUSAL };
  const cfg = googleEnabledFor(requestOrigin(await headers()));
  if (!cfg) return { error: GOOGLE_OFF };
  if (await googleIdentityOf(u.id)) return { error: "Un compte Google est déjà lié : déliez-le d'abord." };
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "lier votre compte Google");
  if (badPw) return badPw;
  const badCode = await verifySecondFactorNow(u, String(fd.get("mfaCode") ?? ""));
  if (badCode) return badCode;
  if (!(await allowAttempt("oidc-link-user", rateKey("user", u.id), 20))) return { error: "Trop de tentatives. Réessayez dans une heure." };
  let url: string;
  try { url = await beginAuthorization(cfg, { mode: "link", userId: u.id, next: "/parametres/compte" }); }
  catch (e) { console.error("[oidc/link]", e instanceof Error ? e.message : e); return { error: "Google est injoignable pour le moment. Réessayez dans un instant." }; }
  redirect(url);
}

/** Délier Google : même confirmation, second facteur à chaque fois quand il existe ; refusé si c'est le dernier moyen de connexion. */
export async function unlinkGoogleAction(_: IdentityState, fd: FormData): Promise<IdentityState> {
  const u = await requireUser();
  const badPw = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "délier votre compte Google");
  if (badPw) return badPw;
  const badCode = await verifySecondFactorNow(u, String(fd.get("mfaCode") ?? ""));
  if (badCode) return badCode;
  const r = await unlinkGoogleIdentity(u);
  if (!r.ok) return { error: r.error };
  revalidatePath("/parametres/compte");
  return { ok: "Compte Google délié. Un e-mail d'alerte vous a été envoyé." };
}
