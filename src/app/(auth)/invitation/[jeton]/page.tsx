import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getUserForSecurity } from "@/lib/auth";
import { ensureMigrated } from "@/db";
import { roleRequiresMfa } from "@/lib/members/policy";
import { invitationForToken } from "@/lib/members/service";
import { googleEnabledFor, GOOGLE_MESSAGES } from "@/lib/oidc/config";
import { ROLE_LABEL, ROLE_SUMMARY } from "@/lib/rbac";
import { requestOrigin } from "@/lib/webauthn/config";
import { AuthFrame } from "../../AuthFrame";
import { AccountExists, InvalidInvitation, InvitationForm } from "../../InvitationForm";

export const metadata = { title: "Rejoindre un espace", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";
/** Lecture seule : la page ne crée rien (les antivirus et aperçus d'e-mail ouvrent les liens) ; le compte est créé au clic, ou au retour de Google. */
export default async function Page({ params, searchParams }: { params: Promise<{ jeton: string }>; searchParams: Promise<{ google?: string }> }) {
  if (await getUserForSecurity()) redirect("/");
  await ensureMigrated();
  const { jeton } = await params, { google } = await searchParams;
  const invite = await invitationForToken(jeton);
  if (!invite) return <AuthFrame><InvalidInvitation /></AuthFrame>;
  if (invite.accountExists) return <AuthFrame><AccountExists /></AuthFrame>;
  const notice = google && Object.hasOwn(GOOGLE_MESSAGES, google) ? GOOGLE_MESSAGES[google] : null;
  const expires = invite.expiresAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" });
  return (
    <AuthFrame>
      <InvitationForm token={jeton} google={!!googleEnabledFor(requestOrigin(await headers()))} notice={notice}
        summary={{ email: invite.email, roleLabel: ROLE_LABEL[invite.role], roleSummary: ROLE_SUMMARY[invite.role], tenantName: invite.tenantName, inviterName: invite.inviterName, expires, mfaRequired: roleRequiresMfa(invite.role) }} />
    </AuthFrame>
  );
}
