import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, ensureMigrated, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { createSession, getUserForSecurity } from "@/lib/auth";
import { demoReadonly } from "@/lib/demo-mode";
import { hasMfa } from "@/lib/mfa/service";
import { withRequestLog } from "@/lib/observability/request-log";
import { clientIp, rateKey } from "@/lib/password-reset";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { allowAttempt } from "@/lib/rate-limit";
import { issueRememberToken } from "@/lib/remember";
import { googleEnabledFor, isoParisDay, OIDC_CALLBACK_PER_HOUR_IP, type OidcMode } from "@/lib/oidc/config";
import { completeAuthorization, takeState, type GoogleClaims } from "@/lib/oidc/flow";
import { googleIdentityOf, linkGoogleIdentity, signInWithGoogle } from "@/lib/oidc/service";
import { acceptInvitation } from "@/lib/members/service";
import { cancelDeletionOnLogin, deletionStateAtLogin } from "@/lib/services/account-deletion";
import { requestOrigin } from "@/lib/webauthn/config";

export const dynamic = "force-dynamic";

/** Une confirmation Google plus ancienne que ça n'est pas une confirmation. Si `auth_time` est absent (Google ne l'envoie pas toujours), on accepte : la personne vient de passer par le sélecteur de compte (prompt=select_account&max_age=0) et le `sub` doit être celui du compte lié. */
const REAUTH_MAX_AGE_S = 300;
const failTo = (mode: OidcMode, code: string, invitation?: string) => mode === "login" ? `/connexion?google=${code}` : mode === "invitation" ? `/invitation/${encodeURIComponent(invitation ?? "")}?google=${code}` : `/parametres/compte?google=${code}#securite`;

/**
 * Retour de Google (US-010). Dans l'ordre : fonction active, limitation de débit, cookie `state` (lu et supprimé), échange du code et validation de l'id_token (iss, aud, nonce, exp, signature),
 * puis selon le mode : connexion/inscription, liaison, confirmation d'identité. Tout échec renvoie une page de l'application avec un code court (`?google=…`) : jamais le détail du fournisseur.
 */
export const GET = withRequestLog(async function GET(req: Request) {
  if (demoReadonly()) redirect("/connexion");
  await ensureMigrated();
  const cfg = googleEnabledFor(requestOrigin(await headers()));
  if (!cfg) redirect(failTo("login", "indisponible"));
  if (!(await allowAttempt("oidc-callback-ip", rateKey("ip", clientIp(await headers())), OIDC_CALLBACK_PER_HOUR_IP))) redirect(failTo("login", "trop-de-tentatives"));
  const st = await takeState();
  if (!st) redirect(failTo("login", "echec"));
  const returned = new URL(req.url).searchParams;
  // refus ou erreur côté Google (ex. la personne a annulé) : le cookie est déjà consommé
  if (returned.get("error")) redirect(failTo(st.mode, returned.get("error") === "access_denied" ? "annule" : "echec", st.invitation));

  let claims: GoogleClaims;
  try { claims = await completeAuthorization(cfg, st, returned); }
  catch (e) { console.error("[oidc/callback] échange refusé :", e instanceof Error ? e.message : e); redirect(failTo(st.mode, "echec", st.invitation)); }

  const current = await getUserForSecurity();
  if (st.mode === "invitation") {
    // une session déjà ouverte n'est pas écrasée : on ne rejoint pas un espace en étant connecté à un autre compte
    if (current) redirect("/");
    return finishInvitation(st.invitation ?? "", claims);
  }
  if (st.mode === "login") {
    // une session déjà ouverte n'est pas écrasée par une autre identité
    if (current) redirect(st.next);
    return finishLogin(st, claims);
  }
  // liaison et confirmation : la personne doit être connectée, et c'est le compte qui a lancé le flux
  if (!current || current.id !== st.userId) redirect("/connexion");
  if (st.mode === "link") {
    const r = await linkGoogleIdentity(current, claims);
    if (!r.ok) redirect(failTo("link", r.code));
    redirect(failTo("link", "lie"));
  }
  // reauth : c'est bien le compte Google lié, et la connexion chez Google est récente
  const identity = await googleIdentityOf(current.id);
  if (!identity || identity.subject !== claims.sub) redirect(failTo("reauth", "autre-compte"));
  if (claims.authTime !== null && Date.now() / 1000 - claims.authTime > REAUTH_MAX_AGE_S) redirect(failTo("reauth", "echec"));
  await db.update(schema.sessions).set({ idpVerifiedAt: new Date() }).where(eq(schema.sessions.id, current.sessionId));
  redirect(st.next === "/" ? failTo("reauth", "confirme") : st.next);
});

async function finishLogin(st: Awaited<ReturnType<typeof takeState>> & object, claims: GoogleClaims): Promise<never> {
  const r = await signInWithGoogle(claims);
  if (r.kind === "unverified") redirect(failTo("login", "non-verifie"));
  if (r.kind === "email-taken") redirect(failTo("login", "email-existant"));
  if (r.kind === "refused") redirect(failTo("login", "echec"));
  const u = r.user;
  if (isProtectedDemoAccount(u.email)) redirect(failTo("login", "echec"));
  // US-123 : mêmes règles qu'au mot de passe. Échéance passée : refus. Délai de grâce : se connecter ANNULE la suppression, la personne le confirme d'abord.
  const deletion = await deletionStateAtLogin(u.id);
  if (deletion.state === "due") redirect(failTo("login", "suppression-due"));
  if (deletion.state === "grace" && !st.cancelDeletion) redirect(`/connexion?google=suppression&date=${isoParisDay(deletion.purgeAt)}`);
  // double authentification active : session « en attente », le second facteur se donne sur /connexion/verification ; « Rester connecté » est reporté après lui
  if (await hasMfa(u.id)) {
    await createSession(u.id, { idpVerified: true, mfaPending: true });
    redirect(`/connexion/verification${st.remember ? "?memoriser=1" : ""}`);
  }
  // la trace d'abord : pas de session ouverte sans événement de connexion
  await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "account.login", entity: "User", entityId: u.id, summary: `${u.name} se connecte avec Google.`, payload: { methode: "google" } });
  await createSession(u.id, { idpVerified: true });
  if (st.remember) await issueRememberToken(u.id);
  if (await cancelDeletionOnLogin(u.id).catch(() => false)) redirect("/?suppression=annulee");
  redirect(st.next);
}

/**
 * Acceptation d'une invitation avec Google (US-010, PR 4) : l'adresse Google VÉRIFIÉE doit être exactement celle de l'invitation (fixée par l'invitation, jamais saisie).
 * Aucune liaison automatique ailleurs : si l'adresse a déjà un compte, ou si le compte Google est déjà lié à un autre, rien n'est créé ni lié et la page de l'invitation dit « connectez-vous ».
 */
async function finishInvitation(token: string, claims: GoogleClaims): Promise<never> {
  const back = (code?: string) => `/invitation/${encodeURIComponent(token)}${code ? `?google=${code}` : ""}`;
  if (!claims.emailVerified) redirect(back("non-verifie"));
  const name = claims.name.length >= 2 ? claims.name.slice(0, 120) : claims.email.split("@")[0].padEnd(2, "_");
  const r = await acceptInvitation(token, { name, passwordHash: null, google: { sub: claims.sub, email: claims.email } });
  if (r.kind === "email-mismatch") redirect(back("autre-adresse"));
  // ce compte Google est déjà lié à un autre compte : rien n'est créé ni lié, message dédié
  if (r.kind === "google-linked") redirect(back("deja-lie"));
  if (r.kind !== "joined") redirect(back());
  await createSession(r.user.id, { idpVerified: true });
  redirect("/");
}
