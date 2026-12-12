"use server";
import { redirect } from "next/navigation";
import type { FormState } from "@/components/forms";
import { destroySession, requireUser } from "@/lib/auth";
import { forgetThisDevice } from "@/lib/remember";
import { isProtectedDemoAccount, DEMO_ACCOUNT_REFUSAL } from "@/lib/privacy/account-guard";
import { verifyPasswordNow, verifySecondFactorNow } from "@/lib/reauth";
import { refused } from "@/lib/rights";
import { cancelDeletionByToken, DELETION_CONFIRM_WORD, requestAccountDeletion } from "@/lib/services/account-deletion";

/**
 * Demande de suppression du compte (US-123), réservée au propriétaire du compte (`account.data`). Garde-fous dans l'ordre : droit, compte de démonstration refusé, mot de passe (toujours redemandé), saisie du mot « SUPPRIMER ».
 * Réussie : sessions et appareils fermés, e-mail de confirmation avec lien d'annulation, déconnexion, retour à la connexion. Les 30 jours de délai de grâce commencent.
 */
export async function requestAccountDeletionAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const denied = await refused(u, "account.data");
  if (denied) return denied;
  if (isProtectedDemoAccount(u.email)) return { error: DEMO_ACCOUNT_REFUSAL };
  const bad = await verifyPasswordNow(u, String(fd.get("password") ?? ""), "supprimer votre compte");
  if (bad) return bad;
  const badCode = await verifySecondFactorNow(u, String(fd.get("mfaCode") ?? ""));
  if (badCode) return badCode;
  if (String(fd.get("confirmation") ?? "").trim().toUpperCase() !== DELETION_CONFIRM_WORD) return { error: `Pour confirmer, saisissez le mot ${DELETION_CONFIRM_WORD}.`, field: "confirmation" };
  const r = await requestAccountDeletion({ id: u.id, name: u.name, email: u.email, tenantId: u.tenantId });
  if (!r.ok) return { error: "Une demande de suppression est déjà en cours pour ce compte." };
  await destroySession();
  await forgetThisDevice();
  redirect("/connexion?suppression=demandee");
}

export type CancelState = { error?: string; done?: boolean };
/** Annulation depuis le lien de l'e-mail (sans session). Le jeton fait foi ; une réponse unique pour un jeton inconnu, échu ou déjà utilisé. */
export async function cancelAccountDeletionAction(_: CancelState, fd: FormData): Promise<CancelState> {
  const ok = await cancelDeletionByToken(String(fd.get("token") ?? ""));
  return ok ? { done: true } : { error: "Ce lien n'est plus valable : la suppression est déjà annulée, déjà effectuée, ou le lien est incorrect. Reconnectez-vous pour annuler une suppression en cours." };
}
