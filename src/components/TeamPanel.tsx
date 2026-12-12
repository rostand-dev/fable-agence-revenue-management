"use client";
import { changeMemberRoleAction, inviteMemberAction, removeMemberAction, resendInvitationAction, revokeInvitationAction } from "@/app/actions/members";
import { ActionForm, Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { ROLE_LABEL, ROLE_SUMMARY, ROLES, type Role } from "@/lib/rbac";

/** Ce que l'écran sait déjà : les droits sont recalculés côté serveur à chaque geste (lib/members/service.ts). */
export type TeamMember = { id: string; name: string; email: string; role: Role; joined: string; mfa: boolean; me: boolean; /** rôles que la personne connectée peut lui donner ; vide : aucun geste possible (propriétaire pour un administrateur, soi-même…) */ assignable: Role[]; removable: boolean; lastOwner: boolean; mfaRequired: boolean };
export type TeamInvitation = { id: string; email: string; role: Role; sent: string; expires: string; expired: boolean; manageable: boolean };

const roleOptions = (roles: readonly Role[]) => roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>);

export function InviteForm({ grantable }: { grantable: Role[] }) {
  return (
    <ActionForm need="members.manage" action={inviteMemberAction} resetOnOk className="team-invite" replay={false} writes>
      <div className="team-invite-fields">
        <div className="field"><label htmlFor="invite-email">Adresse e-mail</label><input id="invite-email" name="email" type="email" required maxLength={254} autoComplete="off" inputMode="email" autoCapitalize="none" spellCheck={false} /></div>
        <div className="field"><label htmlFor="invite-role">Rôle</label><select id="invite-role" name="role" defaultValue={grantable.includes("ANALYST") ? "ANALYST" : grantable[0]}>{roleOptions(grantable)}</select></div>
      </div>
      <span className="help" style={{ display: "block", marginTop: 8 }}>La personne reçoit un lien personnel, à usage unique. Son adresse ne peut pas être modifiée à l'acceptation.</span>
      <div style={{ marginTop: 12 }}><Submit icon="plus" pendingLabel="Envoi de l'invitation…" style={{ minHeight: 44 }}>Envoyer l'invitation</Submit></div>
    </ActionForm>
  );
}

export function MemberList({ members }: { members: TeamMember[] }) {
  return (
    <ul className="team-list" data-testid="membres">
      {members.map((m) => (
        <li key={m.id} className="team-item" data-testid="membre" data-email={m.email}>
          <div className="team-id">
            <p className="team-name">{m.name}{m.me && <span className="team-me"> (vous)</span>}</p>
            <p className="team-email">{m.email}</p>
          </div>
          <div className="team-badges">
            <span className="badge badge-approb" data-testid="membre-role">{ROLE_LABEL[m.role]}</span>
            <span className={`badge ${m.mfa ? "badge-verif" : "badge-prep"}`} data-testid="membre-mfa"><Icon name="shield" />{m.mfa ? "MFA activée" : "MFA non activée"}</span>
            {m.mfaRequired && !m.mfa && <span className="team-warn">Obligatoire pour ce rôle : à activer à la prochaine connexion.</span>}
          </div>
          <p className="team-since">Membre depuis le {m.joined}</p>
          {m.assignable.length > 0 && (
            <ActionForm need="members.manage" action={changeMemberRoleAction} hidden={{ userId: m.id }} className="team-role-form" replay={false} writes>
              <div className="team-role-row">
                <div className="field"><label htmlFor={`role-${m.id}`}>Rôle de {m.name}</label><select id={`role-${m.id}`} name="role" defaultValue={m.role}>{roleOptions(Array.from(new Set([m.role, ...m.assignable])))}</select></div>
                <Submit className="btn" icon="check" pendingLabel="Enregistrement…" style={{ minHeight: 44 }}>Changer le rôle</Submit>
              </div>
              {m.lastOwner && <span className="help">Dernier propriétaire du compte : son rôle ne peut pas être rétrogradé tant qu'un autre propriétaire n'est pas nommé.</span>}
            </ActionForm>
          )}
          {m.removable ? (
            <details className="team-remove">
              <summary className="btn btn-ghost btn-sm" style={{ minHeight: 44 }}><Icon name="cross" />Retirer de l'espace</summary>
              <ActionForm need="members.manage" action={removeMemberAction} hidden={{ userId: m.id }} replay={false} writes>
                <p className="muted" style={{ margin: "10px 0" }}>Le compte de {m.name} est supprimé et ses sessions sont fermées tout de suite. Ses actions passées restent au journal d'audit. La personne en est avertie par e-mail.</p>
                <Submit className="btn btn-danger" icon="cross" pendingLabel="Retrait…" style={{ minHeight: 44 }}>Retirer {m.name} définitivement</Submit>
              </ActionForm>
            </details>
          ) : m.lastOwner ? <p className="help team-lock">Dernier propriétaire du compte : il ne peut pas être retiré.</p> : null}
        </li>
      ))}
    </ul>
  );
}

export function InvitationList({ invitations }: { invitations: TeamInvitation[] }) {
  if (invitations.length === 0) return <p className="section-note" data-testid="aucune-invitation">Aucune invitation en attente.</p>;
  return (
    <ul className="team-list" data-testid="invitations">
      {invitations.map((i) => (
        <li key={i.id} className="team-item" data-testid="invitation-attente" data-email={i.email}>
          <div className="team-id"><p className="team-name">{i.email}</p></div>
          <div className="team-badges">
            <span className="badge badge-approb">{ROLE_LABEL[i.role]}</span>
            {i.expired ? <span className="badge badge-prep" data-testid="invitation-expiree">Expirée le {i.expires}</span> : <span className="badge badge-prep">Valable jusqu'au {i.expires}</span>}
          </div>
          <p className="team-since">Envoyée le {i.sent}</p>
          {i.manageable ? (
            <div className="team-actions">
              <ActionForm need="members.manage" action={resendInvitationAction} hidden={{ invitationId: i.id }} replay={false} writes><Submit className="btn" icon="send" pendingLabel="Envoi…" style={{ minHeight: 44 }}>Renvoyer</Submit></ActionForm>
              <ActionForm need="members.manage" action={revokeInvitationAction} hidden={{ invitationId: i.id }} replay={false}><Submit className="btn btn-ghost" icon="cross" pendingLabel="Révocation…" style={{ minHeight: 44 }}>Révoquer</Submit></ActionForm>
            </div>
          ) : <p className="help">Seul un propriétaire du compte gère cette invitation.</p>}
        </li>
      ))}
    </ul>
  );
}

export function RoleGuide() {
  return (
    <details className="team-guide">
      <summary>Que peut faire chaque rôle ?</summary>
      <dl>{ROLES.map((r) => <div key={r}><dt>{ROLE_LABEL[r]}</dt><dd>{ROLE_SUMMARY[r]}</dd></div>)}</dl>
    </details>
  );
}
