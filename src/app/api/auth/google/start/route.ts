import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { demoReadonly } from "@/lib/demo-mode";
import { ensureMigrated } from "@/db";
import { getUser, getUserForSecurity } from "@/lib/auth";
import { clientIp, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { safeNext } from "@/lib/remember-policy";
import { withRequestLog } from "@/lib/observability/request-log";
import { googleEnabledFor, OIDC_START_PER_HOUR_IP } from "@/lib/oidc/config";
import { beginAuthorization } from "@/lib/oidc/flow";
import { googleIdentityOf } from "@/lib/oidc/service";
import { invitationForToken } from "@/lib/members/service";
import { requestOrigin } from "@/lib/webauthn/config";

export const dynamic = "force-dynamic";
/**
 * Départ vers Google (US-010). `mode=login` (défaut : connexion ou inscription) ou `mode=reauth` (confirmer son identité avant une action sensible : Google redemande la connexion).
 * La liaison (`link`) ne passe jamais par ici : elle part d'une action serveur qui a d'abord vérifié le mot de passe et le second facteur.
 * `mode=invitation&invitation=<jeton>` : la personne invitée continue avec Google (US-010, PR 4) ; le jeton est vérifié ici puis rangé dans le cookie chiffré (jamais dans l'adresse de retour).
 * Paramètres : `next` (chemin interne uniquement), `remember=1` (« Rester connecté », honoré seulement après la connexion et, si elle est active, la double authentification), `cancel_deletion=1`.
 */
export const GET = withRequestLog(async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const mode = q.get("mode") === "reauth" ? "reauth" : q.get("mode") === "invitation" ? "invitation" : "login";
  const next = safeNext(q.get("next"));
  const invitation = mode === "invitation" ? (q.get("invitation") ?? "") : "";
  const failTo = (code: string) => mode === "reauth" ? `/parametres/compte?google=${code}#securite` : mode === "invitation" ? `/invitation/${encodeURIComponent(invitation)}?google=${code}` : `/connexion?google=${code}`;
  if (demoReadonly()) redirect("/connexion");
  await ensureMigrated();
  const cfg = googleEnabledFor(requestOrigin(await headers()));
  if (!cfg) redirect(failTo("indisponible"));
  if (!(await allowAttempt("oidc-start-ip", rateKey("ip", clientIp(await headers())), OIDC_START_PER_HOUR_IP))) redirect(failTo("trop-de-tentatives"));
  // confirmation d'identité : un membre que MFA_REQUIRED_ROLES bloque (aucun second facteur encore) doit pouvoir confirmer avec Google, comme le fait le retour (callback) : même lecture, `getUserForSecurity`
  const user = mode === "reauth" ? await getUserForSecurity() : await getUser();
  const identity = mode === "reauth" && user ? await googleIdentityOf(user.id) : null;
  if (mode === "reauth" && (!user || !identity)) redirect("/connexion");
  if (mode !== "reauth" && user) redirect(mode === "invitation" ? "/" : next);
  // invitation : valable (jeton connu, non expiré, non utilisé) et adresse libre ; sinon la page de l'invitation explique
  const invite = mode === "invitation" ? await invitationForToken(invitation) : null;
  if (mode === "invitation" && (!invite || invite.accountExists)) redirect(`/invitation/${encodeURIComponent(invitation)}`);
  let url: string;
  try {
    url = mode === "reauth"
      ? await beginAuthorization(cfg, { mode, next, userId: user!.id, loginHint: identity!.email })
      : mode === "invitation"
      ? await beginAuthorization(cfg, { mode, invitation, loginHint: invite!.email })
      : await beginAuthorization(cfg, { mode, next, remember: q.get("remember") === "1", cancelDeletion: q.get("cancel_deletion") === "1" });
  } catch (e) {
    // fournisseur injoignable ou découverte en échec : consigné côté serveur, message court côté personne
    console.error("[oidc/start]", e instanceof Error ? e.message : e);
    redirect(failTo("echec"));
  }
  redirect(url);
});
