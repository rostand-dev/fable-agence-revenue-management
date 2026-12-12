"use server";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/forms";
import { requireUser, type CurrentUser } from "@/lib/auth";
import { INVITES_PER_HOUR_EMAIL, INVITES_PER_HOUR_TENANT, INVITES_PER_HOUR_USER, normalizeInviteEmail, TOO_MANY_INVITES } from "@/lib/members/policy";
import { changeMemberRole, DEMO_MEMBERS_REFUSAL, inviteMember, MemberError, removeMember, resendInvitation, revokeInvitation } from "@/lib/members/service";
import { rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { isRole } from "@/lib/rbac";
import { confirmPasswordIfNeeded } from "@/lib/reauth";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { refused } from "@/lib/rights";

/** Équipe de l'espace (US-010, PR 4) : droit `members.manage`, rôles de direction réservés au propriétaire (contrôlé par lib/members/service.ts). Règles, verrou du dernier propriétaire et audit : service. */
const txt = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const TEAM_PATH = "/parametres/equipe";

async function run(fn: () => Promise<void>, ok: string): Promise<FormState> {
  try { await fn(); } catch (e) {
    if (e instanceof MemberError) return { error: e.message };
    console.error("[membres]", e instanceof Error ? e.message : e);
    return { error: "Erreur technique : rien n'a été modifié." };
  }
  revalidatePath(TEAM_PATH);
  return { ok };
}

/** Garde commune : droit, puis (pour les gestes qui donnent ou retirent un accès) mot de passe et second facteur redemandés après « Rester connecté ». */
async function guard(u: CurrentUser, fd: FormData, what: string | null): Promise<FormState> {
  // le compte de démonstration (partagé) ne gère pas l'équipe ; les gestes qui le visent sont refusés par le service
  if (isProtectedDemoAccount(u.email)) return { error: DEMO_MEMBERS_REFUSAL };
  const no = await refused(u, "members.manage"); if (no) return no;
  if (what) { const re = await confirmPasswordIfNeeded(u, fd, what); if (re) return re; }
  return null;
}

/** Quota d'envois et de renvois : par espace ET par personne (les deux sont décomptés dans tous les cas). */
async function allowInviteQuota(u: CurrentUser): Promise<boolean> {
  const byTenant = await allowAttempt("invite-tenant", rateKey("tenant", u.tenantId), INVITES_PER_HOUR_TENANT);
  const byUser = await allowAttempt("invite-user", rateKey("user", u.id), INVITES_PER_HOUR_USER);
  return byTenant && byUser;
}

/**
 * Invite une adresse avec un rôle. La réponse est la même que l'adresse ait déjà un compte ailleurs ou non (rien ne révèle l'existence d'un compte) :
 * c'est la personne invitée qui, en ouvrant son lien, apprend qu'elle doit se connecter.
 */
export async function inviteMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const bad = await guard(u, fd, "inviter un membre"); if (bad) return bad;
  const email = normalizeInviteEmail(txt(fd, "email")), role = txt(fd, "role");
  if (!email) return { error: "Adresse e-mail invalide.", field: "email" };
  if (!isRole(role)) return { error: "Choisissez un rôle.", field: "role" };
  const byTenant = await allowInviteQuota(u);
  const byMail = await allowAttempt("invite-email", rateKey("email", `${u.tenantId}:${email}`), INVITES_PER_HOUR_EMAIL);
  if (!byTenant || !byMail) return { error: TOO_MANY_INVITES };
  return run(() => inviteMember(u, { email, role }), `Invitation envoyée à ${email}.`);
}

export async function resendInvitationAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const bad = await guard(u, fd, "renvoyer une invitation"); if (bad) return bad;
  const id = txt(fd, "invitationId");
  if (!(await allowInviteQuota(u)) || !(await allowAttempt("invite-resend", rateKey("invitation", id), INVITES_PER_HOUR_EMAIL))) return { error: TOO_MANY_INVITES };
  return run(() => resendInvitation(u, id), "Invitation renvoyée : le lien précédent ne fonctionne plus.");
}

export async function revokeInvitationAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const bad = await guard(u, fd, null); if (bad) return bad;
  return run(() => revokeInvitation(u, txt(fd, "invitationId")), "Invitation révoquée.");
}

export async function changeMemberRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const bad = await guard(u, fd, "modifier le rôle d'un membre"); if (bad) return bad;
  const role = txt(fd, "role");
  if (!isRole(role)) return { error: "Choisissez un rôle.", field: "role" };
  return run(() => changeMemberRole(u, txt(fd, "userId"), role), "Rôle modifié. Le membre en est averti par e-mail.");
}

export async function removeMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const u = await requireUser();
  const bad = await guard(u, fd, "retirer un membre"); if (bad) return bad;
  return run(() => removeMember(u, txt(fd, "userId")), "Membre retiré : son compte est supprimé et ses sessions sont fermées.");
}
