import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, ensureMigrated, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { createSession, getPendingMfaUser, getUserForSecurity } from "@/lib/auth";
import { clientIp, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { restoreFromRemember, readRememberCookie } from "@/lib/remember";
import { safeNext } from "@/lib/remember-policy";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";
/**
 * Rétablit la session d'un appareil « Rester connecté » (jeton rotatif), puis renvoie vers `next` (chemin interne uniquement).
 * Sans jeton valide : /connexion, avec `?expire=1` si le navigateur vient de perdre sa session par inactivité.
 * Les cookies ne s'écrivent pas pendant le rendu d'une page : c'est pour cela que cette étape est une route.
 */
export const GET = withRequestLog(async function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get("next"));
  const failed = url.searchParams.get("expire") === "1" ? "/connexion?expire=1" : "/connexion";
  await ensureMigrated();
  if (await getUserForSecurity()) redirect(next);
  if (!(await readRememberCookie())) redirect((await getPendingMfaUser()) ? "/connexion/verification" : failed); // mot de passe donné, second facteur attendu : on y retourne

  if (!(await allowAttempt("remember-restore", rateKey("ip", clientIp(await headers())), 300))) redirect(failed);
  const who = await restoreFromRemember();
  if (!who) redirect(failed);
  const [u] = await db.select({ id: schema.users.id, name: schema.users.name, tenantId: schema.users.tenantId }).from(schema.users).where(eq(schema.users.id, who.userId));
  if (!u) redirect(failed);
  // comme pour la connexion : pas de session ouverte sans événement dans le journal
  await recordAudit(db, { tenantId: u.tenantId, actor: userActor(u.id), type: "account.login_remembered", entity: "User", entityId: u.id, summary: `${u.name} est reconnecté(e) automatiquement (appareil reconnu).` });
  // appareil reconnu : pas de second facteur à la reconnexion. Un jeton n'existe que s'il a été émis après un second facteur réussi (connexion avec MFA), ou s'il date d'avant l'activation de la MFA : dans ce cas l'activation l'a révoqué (confirmEnrollment). Session sans « mot de passe vérifié » ni « second facteur vérifié » :
  // les clés API, l'export et la suppression le redemandent.
  await createSession(who.userId);
  redirect(next);
});
