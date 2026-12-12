import Link from "next/link";
import { Page } from "@/components/Page";
import { Reserved } from "@/components/Reserved";
import { Icon } from "@/components/Icon";
import { InvitationList, InviteForm, MemberList, RoleGuide, type TeamInvitation, type TeamMember } from "@/components/TeamPanel";
import { requireUser } from "@/lib/auth";
import { invitationDaysFromEnv, mfaRequiredRoles, roleRequiresMfa } from "@/lib/members/policy";
import { listMembers, listPendingInvitations } from "@/lib/members/service";
import { can, canGrantRole, canManageMember, ROLE_LABEL, ROLES } from "@/lib/rbac";

export const metadata = { title: "Équipe & accès" };
const day = (d: Date) => d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" });

/** Membres de l'espace, invitations et rôles (US-010). À ne pas confondre avec « Équipe » (/equipe), l'équipe d'agents IA. */
export default async function Equipe() {
  const user = await requireUser();
  const crumbs = [{ label: "Paramètres", href: "/parametres" }, { label: "Équipe & accès" }];
  if (!can(user.role, "members.manage")) {
    return <Page title="Équipe & accès" sub="Membres de l'espace, invitations et rôles" crumbs={crumbs}><div className="page-head"><h1>Équipe &amp; accès</h1></div><Reserved role={user.role} need="members.manage" back={{ href: "/parametres", label: "Retour aux paramètres" }} /></Page>;
  }
  const [members, pending] = await Promise.all([listMembers(user.tenantId), listPendingInvitations(user.tenantId)]);
  const owners = members.filter((m) => m.role === "OWNER").length;
  const grantable = ROLES.filter((r) => canGrantRole(user.role, r));
  const required = mfaRequiredRoles();
  const rows: TeamMember[] = members.map((m) => {
    const manage = canManageMember(user.role, m.role) && m.id !== user.id;
    const self = m.id === user.id;
    const lastOwner = m.role === "OWNER" && owners <= 1;
    return {
      id: m.id, name: m.name, email: m.email, role: m.role, joined: day(m.createdAt), mfa: m.mfa, me: self, lastOwner,
      // soi-même : rôle modifiable seulement par un propriétaire qui reste propriétaire d'un autre (le serveur tranche) ; jamais retirable
      assignable: (manage || (self && user.role === "OWNER" && !lastOwner)) ? grantable : [],
      removable: manage && !lastOwner, mfaRequired: roleRequiresMfa(m.role),
    };
  });
  const invitations: TeamInvitation[] = pending.map((i) => ({ id: i.id, email: i.email, role: i.role, sent: day(i.createdAt), expires: day(i.expiresAt), expired: i.expired, manageable: canGrantRole(user.role, i.role) }));
  return (
    <Page title="Équipe & accès" sub="Membres de l'espace, invitations et rôles" crumbs={crumbs}>
      <div className="page-head"><h1>Équipe &amp; accès</h1><p>Les personnes qui travaillent dans cet espace, leur rôle et leurs invitations. Pour l'équipe d'agents IA, voir <Link href="/equipe">Agence IA › Équipe</Link>.</p></div>
      <section className="section" style={{ marginTop: 0 }} id="membres">
        <h2>Membres <span className="muted" style={{ fontWeight: 400 }}>({members.length})</span></h2>
        {required.length > 0 && <div className="banner banner-tech" role="note" data-testid="mfa-politique" style={{ marginBottom: 14 }}><Icon name="shield" /><div><p className="banner-title">Double authentification obligatoire</p><p className="banner-body">Pour : {required.map((r) => ROLE_LABEL[r]).join(", ")}. Un membre concerné qui n'a aucun second facteur doit en activer un avant de continuer.</p></div></div>}
        <MemberList members={rows} />
      </section>
      <section className="section" id="inviter">
        <h2>Inviter un membre</h2>
        <p className="section-note">L'invitation est valable {invitationDaysFromEnv()} jour{invitationDaysFromEnv() > 1 ? "s" : ""} et ne peut servir qu'une fois. {user.role === "OWNER" ? "" : "Seul un propriétaire du compte peut inviter un propriétaire ou un administrateur. "}Une adresse qui a déjà un compte NuitSignal ne peut pas rejoindre l'espace : la personne en est informée quand elle ouvre son lien.</p>
        <InviteForm grantable={grantable} />
        <RoleGuide />
      </section>
      <section className="section" id="invitations">
        <h2>Invitations en attente <span className="muted" style={{ fontWeight: 400 }}>({invitations.length})</span></h2>
        <InvitationList invitations={invitations} />
      </section>
    </Page>
  );
}
