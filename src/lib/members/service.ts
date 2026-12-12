/**
 * Membres de l'espace (US-010, PR 4) : accès base. Règles pures dans policy.ts et lib/rbac.ts.
 *
 * MODÈLE. Un espace (`tenants`) compte un ou plusieurs utilisateurs ; chacun a UN rôle (`users.role`) et l'adresse e-mail est unique sur toute la plateforme :
 * une personne n'appartient donc qu'à un seul espace. L'inscription crée un espace dont la personne est OWNER ; l'invitation ajoute un utilisateur à un espace existant.
 *
 * INVITATION. Le jeton (32 octets aléatoires) n'est jamais conservé : seul son hash SHA-256. Usage unique : l'acceptation consomme la ligne par une mise à jour conditionnelle
 * (`accepted_at is null and revoked_at is null and expires_at > now()`), dans la même transaction que la création du compte. Une adresse qui a déjà un compte (dans n'importe quel espace)
 * n'est jamais acceptée, mais l'envoi de l'invitation ne le dit pas à l'invitant (réponse et durée identiques) : seule la personne invitée, en ouvrant son lien, apprend « connectez-vous ».
 *
 * DERNIER PROPRIÉTAIRE. Retrait et changement de rôle verrouillent (`for update`) les propriétaires de l'espace avant de les compter : deux opérations simultanées ne peuvent pas
 * laisser l'espace sans OWNER. Seul un OWNER accorde, modifie ou retire un rôle de direction (OWNER, TENANT_ADMIN).
 *
 * RETRAIT D'UN MEMBRE. Son compte est SUPPRIMÉ (utilisateur, sessions, jetons « Rester connecté », second facteur, passkeys, identité Google : cascade), sans délai de grâce : ce n'est pas
 * la suppression de l'espace (RGPD, services/account-deletion.ts, réservée à l'OWNER). Ses actions passées restent au journal d'audit, qui est en ajout seul : l'identifiant `user:<id>` ne renvoie plus à aucun compte.
 * Il peut être réinvité plus tard (nouveau compte). Personne ne peut se retirer soi-même : un OWNER qui veut partir nomme d'abord un autre OWNER, qui le retire.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { sendEmail } from "@/lib/email/resend";
import { memberChangedEmail } from "@/lib/email/templates/member-changed";
import { memberInvitationEmail } from "@/lib/email/templates/member-invitation";
import { cancelPendingDeletionTx } from "@/lib/services/account-deletion";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { generateToken, hashToken, looksLikeToken } from "@/lib/password-reset";
import { canGrantRole, canManageMember, normalizeRole, ROLE_LABEL, ROLE_SUMMARY, type Role } from "@/lib/rbac";
import { INVITE_ACCOUNT_EXISTS, invitationDaysFromEnv, LAST_OWNER, LEADERSHIP_ONLY, normalizeInviteEmail, roleRequiresMfa } from "./policy";

export const DEMO_MEMBERS_REFUSAL = "Le compte de démonstration ne peut ni gérer l'équipe ni être modifié par ce biais : il est partagé et ses données sont fictives.";
export const ACTOR_GONE = "Votre accès à cet espace a changé : reconnectez-vous.";

/** Erreur métier : son message est montré tel quel à la personne. */
export class MemberError extends Error {}

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const first = (name: string) => name.trim().split(/\s+/)[0] ?? "";
const frWhen = () => new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
export const invitationLink = (token: string) => `${appUrl()}/invitation/${token}`;

export type Actor = { id: string; name: string; tenantId: string; role: Role; email?: string };
const demoActor = (a: Actor) => isProtectedDemoAccount(a.email ?? "");

export type MemberRow = { id: string; name: string; email: string; role: Role; createdAt: Date; mfa: boolean };
export type InvitationRow = { id: string; email: string; role: Role; createdAt: Date; expiresAt: Date; expired: boolean };

/** Membres de l'espace, du plus ancien au plus récent, avec l'état de la double authentification (application ou passkey). */
export async function listMembers(tenantId: string): Promise<MemberRow[]> {
  const users = await db.select().from(schema.users).where(eq(schema.users.tenantId, tenantId)).orderBy(schema.users.createdAt, schema.users.id);
  const ids = users.map((u) => u.id);
  if (!ids.length) return [];
  const [totp, keys] = await Promise.all([
    db.select({ id: schema.userMfaFactors.userId }).from(schema.userMfaFactors).where(and(inArray(schema.userMfaFactors.userId, ids), isNotNull(schema.userMfaFactors.confirmedAt))),
    db.select({ id: schema.webauthnCredentials.userId }).from(schema.webauthnCredentials).where(inArray(schema.webauthnCredentials.userId, ids)),
  ]);
  const withMfa = new Set([...totp, ...keys].map((r) => r.id));
  return users.map((u) => ({ id: u.id, name: u.name, email: u.email, role: normalizeRole(u.role), createdAt: u.createdAt, mfa: withMfa.has(u.id) }));
}

export async function listPendingInvitations(tenantId: string): Promise<InvitationRow[]> {
  const rows = await db.select().from(schema.tenantInvitations)
    .where(and(eq(schema.tenantInvitations.tenantId, tenantId), isNull(schema.tenantInvitations.acceptedAt), isNull(schema.tenantInvitations.revokedAt)))
    .orderBy(desc(schema.tenantInvitations.createdAt));
  const now = Date.now();
  return rows.map((r) => ({ id: r.id, email: r.email, role: normalizeRole(r.role), createdAt: r.createdAt, expiresAt: r.expiresAt, expired: +r.expiresAt <= now }));
}

async function tenantName(tenantId: string): Promise<string> {
  const [t] = await db.select({ name: schema.tenants.name }).from(schema.tenants).where(eq(schema.tenants.id, tenantId));
  return t?.name ?? "NuitSignal";
}

function sendInvitation(o: { to: string; token: string; role: Role; inviterName: string; tenant: string; hash: string }) {
  const days = invitationDaysFromEnv();
  void sendEmail({
    to: o.to,
    ...memberInvitationEmail({ appUrl: appUrl(), link: invitationLink(o.token), days, tenantName: o.tenant, inviterName: o.inviterName, roleLabel: ROLE_LABEL[o.role], roleSummary: ROLE_SUMMARY[o.role], mfaRequired: roleRequiresMfa(o.role) }),
    idempotencyKey: `invite-${o.hash.slice(0, 32)}`,
  });
}

const pending = and(isNull(schema.tenantInvitations.acceptedAt), isNull(schema.tenantInvitations.revokedAt));

/**
 * Invite une adresse avec un rôle. L'issue ne dépend jamais de l'existence d'un compte pour cette adresse dans un AUTRE espace : l'invitation est créée et envoyée dans tous les cas.
 * (Dans le même espace, l'invitant voit déjà la personne dans la liste : le refus « déjà membre » ne révèle rien.)
 */
export async function inviteMember(actor: Actor, input: { email: string; role: Role }): Promise<void> {
  if (demoActor(actor)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  if (!canGrantRole(actor.role, input.role)) throw new MemberError(LEADERSHIP_ONLY);
  const email = normalizeInviteEmail(input.email);
  if (!email) throw new MemberError("Adresse e-mail invalide.");
  if (isProtectedDemoAccount(email)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  const [member] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.tenantId, actor.tenantId), eq(schema.users.email, email)));
  if (member) throw new MemberError("Cette personne fait déjà partie de l'espace.");
  const { token, hash } = generateToken();
  const invitationId = newId("inv"), expiresAt = new Date(Date.now() + invitationDaysFromEnv() * 86_400_000);
  try {
    await db.transaction(async (tx) => {
      const [open] = await tx.select({ id: schema.tenantInvitations.id }).from(schema.tenantInvitations).where(and(eq(schema.tenantInvitations.tenantId, actor.tenantId), eq(schema.tenantInvitations.email, email), pending)).for("update");
      if (open) throw new MemberError("Une invitation est déjà en attente pour cette adresse : renvoyez-la ou révoquez-la depuis la liste.");
      await tx.insert(schema.tenantInvitations).values({ id: invitationId, tenantId: actor.tenantId, email, role: input.role, invitedBy: actor.id, tokenHash: hash, expiresAt });
      // pas d'adresse au journal tant que l'invitation n'est pas acceptée : l'identifiant de l'invitation suffit
      await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "member.invited", entity: "Invitation", entityId: invitationId, summary: `${actor.name} invite un membre avec le rôle ${ROLE_LABEL[input.role]}.`, payload: { invitationId, role: input.role, expiresAt: expiresAt.toISOString() } });
    });
  } catch (e) {
    if (e instanceof MemberError) throw e;
    // deux invitations simultanées pour la même adresse : l'index unique partiel refuse la seconde
    if (isUniqueViolation(e)) throw new MemberError("Une invitation est déjà en attente pour cette adresse : renvoyez-la ou révoquez-la depuis la liste.");
    throw e;
  }
  sendInvitation({ to: email, token, role: input.role, inviterName: actor.name, tenant: await tenantName(actor.tenantId), hash });
}

/** Renvoyer : un NOUVEAU jeton remplace l'ancien (l'ancien lien cesse de fonctionner) et la durée repart de zéro. */
export async function resendInvitation(actor: Actor, invitationId: string): Promise<void> {
  if (demoActor(actor)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  const { token, hash } = generateToken();
  const expiresAt = new Date(Date.now() + invitationDaysFromEnv() * 86_400_000);
  const row = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(schema.tenantInvitations).where(and(eq(schema.tenantInvitations.id, invitationId), eq(schema.tenantInvitations.tenantId, actor.tenantId), pending)).for("update");
    if (!inv) throw new MemberError("Cette invitation n'existe plus (acceptée ou révoquée).");
    if (!canGrantRole(actor.role, normalizeRole(inv.role))) throw new MemberError(LEADERSHIP_ONLY);
    if (isProtectedDemoAccount(inv.email)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
    await tx.update(schema.tenantInvitations).set({ tokenHash: hash, expiresAt }).where(eq(schema.tenantInvitations.id, inv.id));
    await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "member.invited", entity: "Invitation", entityId: inv.id, summary: `${actor.name} renvoie une invitation (rôle ${ROLE_LABEL[normalizeRole(inv.role)]}).`, payload: { invitationId: inv.id, role: inv.role, renvoi: true, expiresAt: expiresAt.toISOString() } });
    return inv;
  });
  sendInvitation({ to: row.email, token, role: normalizeRole(row.role), inviterName: actor.name, tenant: await tenantName(actor.tenantId), hash });
}

export async function revokeInvitation(actor: Actor, invitationId: string): Promise<void> {
  if (demoActor(actor)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(schema.tenantInvitations).where(and(eq(schema.tenantInvitations.id, invitationId), eq(schema.tenantInvitations.tenantId, actor.tenantId), pending)).for("update");
    if (!inv) throw new MemberError("Cette invitation n'existe plus (acceptée ou déjà révoquée).");
    if (!canGrantRole(actor.role, normalizeRole(inv.role))) throw new MemberError(LEADERSHIP_ONLY);
    if (isProtectedDemoAccount(inv.email)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
    await tx.update(schema.tenantInvitations).set({ revokedAt: new Date() }).where(eq(schema.tenantInvitations.id, inv.id));
    await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "member.invitation_revoked", entity: "Invitation", entityId: inv.id, summary: `${actor.name} révoque une invitation (rôle ${ROLE_LABEL[normalizeRole(inv.role)]}).`, payload: { invitationId: inv.id, role: inv.role } });
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/**
 * Verrouille les propriétaires de l'espace, la ligne de l'ACTEUR et la ligne visée, et les renvoie : à appeler avant tout contrôle du « dernier propriétaire ».
 * Le rôle de l'acteur est RELU ici sous verrou (celui de la session peut dater : rétrogradé ou retiré entre-temps) ; un acteur disparu ou passé dans un autre espace est refusé.
 * Le compte de démonstration ne fait aucun de ces gestes et n'en est jamais la cible.
 */
async function lockTeam(tx: Tx, actor: Actor, userId: string) {
  const tenantId = actor.tenantId;
  const owners = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.tenantId, tenantId), eq(schema.users.role, "OWNER"))).for("update");
  const [actorRow] = await tx.select().from(schema.users).where(eq(schema.users.id, actor.id)).for("update");
  if (!actorRow || actorRow.tenantId !== tenantId) throw new MemberError(ACTOR_GONE);
  const [target] = await tx.select().from(schema.users).where(and(eq(schema.users.id, userId), eq(schema.users.tenantId, tenantId))).for("update");
  if (!target) throw new MemberError("Ce membre n'existe plus dans l'espace.");
  if (isProtectedDemoAccount(actorRow.email) || isProtectedDemoAccount(target.email)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  return { owners, target, targetRole: normalizeRole(target.role), actorRole: normalizeRole(actorRow.role) };
}

export async function changeMemberRole(actor: Actor, userId: string, role: Role): Promise<void> {
  if (demoActor(actor)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  const out = await db.transaction(async (tx) => {
    const { owners, target, targetRole, actorRole } = await lockTeam(tx, actor, userId);
    if (targetRole === role) throw new MemberError("Ce membre a déjà ce rôle.");
    if (!canManageMember(actorRole, targetRole) || !canGrantRole(actorRole, role)) throw new MemberError(LEADERSHIP_ONLY);
    if (targetRole === "OWNER" && role !== "OWNER" && owners.filter((o) => o.id !== target.id).length === 0) throw new MemberError(LAST_OWNER);
    await tx.update(schema.users).set({ role }).where(eq(schema.users.id, target.id));
    // un ancien propriétaire ne peut plus faire supprimer l'espace : sa demande en attente est annulée
    if (targetRole === "OWNER" && role !== "OWNER") await cancelPendingDeletionTx(tx, target.id, "Suppression du compte annulée : le demandeur n'est plus propriétaire de l'espace.");
    await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "member.role_changed", entity: "User", entityId: target.id, summary: `${actor.name} change le rôle de ${target.name} : ${ROLE_LABEL[targetRole]} → ${ROLE_LABEL[role]}.`, payload: { userId: target.id, from: targetRole, to: role } });
    return { target, from: targetRole };
  });
  void sendEmail({ to: out.target.email, ...memberChangedEmail({ appUrl: appUrl(), when: frWhen(), tenantName: await tenantName(actor.tenantId), change: "role", roleLabel: ROLE_LABEL[role], previousRoleLabel: ROLE_LABEL[out.from], byName: actor.name, mfaRequired: roleRequiresMfa(role), name: first(out.target.name) }) });
}

export async function removeMember(actor: Actor, userId: string): Promise<void> {
  if (demoActor(actor)) throw new MemberError(DEMO_MEMBERS_REFUSAL);
  if (userId === actor.id) throw new MemberError("Vous ne pouvez pas vous retirer vous-même. Un autre propriétaire ou administrateur doit le faire.");
  const out = await db.transaction(async (tx) => {
    const { owners, target, targetRole, actorRole } = await lockTeam(tx, actor, userId);
    if (!canManageMember(actorRole, targetRole)) throw new MemberError(LEADERSHIP_ONLY);
    if (targetRole === "OWNER" && owners.filter((o) => o.id !== target.id).length === 0) throw new MemberError(LAST_OWNER);
    // sessions et jetons « Rester connecté » d'abord (la cascade du compte les emporterait aussi : la suppression explicite rend l'intention lisible et testable)
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, target.id));
    await tx.delete(schema.rememberTokens).where(eq(schema.rememberTokens.userId, target.id));
    // les invitations qu'il avait envoyées, encore en attente, ne valent plus : la personne qui les a lancées n'est plus là pour en répondre
    await tx.update(schema.tenantInvitations).set({ revokedAt: new Date() }).where(and(eq(schema.tenantInvitations.invitedBy, target.id), pending));
    await cancelPendingDeletionTx(tx, target.id, "Suppression du compte annulée : le demandeur a été retiré de l'espace.");
    await tx.delete(schema.users).where(eq(schema.users.id, target.id));
    await recordAudit(tx, { tenantId: actor.tenantId, actor: userActor(actor.id), type: "member.removed", entity: "User", entityId: target.id, summary: `${actor.name} retire ${target.name} (${ROLE_LABEL[targetRole]}) de l'espace ; son compte est supprimé.`, payload: { userId: target.id, role: targetRole } });
    return target;
  });
  void sendEmail({ to: out.email, ...memberChangedEmail({ appUrl: appUrl(), when: frWhen(), tenantName: await tenantName(actor.tenantId), change: "removed", byName: actor.name, name: first(out.name) }) });
}

/* ---------- acceptation ---------- */

export type InvitationView = { id: string; email: string; role: Role; tenantName: string; inviterName: string | null; expiresAt: Date; accountExists: boolean };

/** Lecture seule (la page ne crée rien : les antivirus et aperçus d'e-mail ouvrent les liens). Null : jeton inconnu, expiré, révoqué, utilisé, ou invitant qui n'a plus le droit d'inviter. */
export async function invitationForToken(token: string): Promise<InvitationView | null> {
  if (!looksLikeToken(token)) return null;
  const [r] = await db.select({ i: schema.tenantInvitations, t: schema.tenants.name }).from(schema.tenantInvitations).innerJoin(schema.tenants, eq(schema.tenants.id, schema.tenantInvitations.tenantId))
    .where(and(eq(schema.tenantInvitations.tokenHash, hashToken(token)), pending, gt(schema.tenantInvitations.expiresAt, new Date())));
  if (!r) return null;
  const inviter = r.i.invitedBy ? (await db.select({ name: schema.users.name, role: schema.users.role }).from(schema.users).where(eq(schema.users.id, r.i.invitedBy)))[0] : undefined;
  if (!inviter || !canGrantRole(normalizeRole(inviter.role), normalizeRole(r.i.role))) return null;
  const [taken] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, r.i.email));
  return { id: r.i.id, email: r.i.email, role: normalizeRole(r.i.role), tenantName: r.t, inviterName: inviter.name, expiresAt: r.i.expiresAt, accountExists: !!taken };
}

export type AcceptInput = { name: string; passwordHash: string | null; google?: { sub: string; email: string } };
export type AcceptResult =
  | { kind: "joined"; user: { id: string; name: string; email: string; tenantId: string } }
  | { kind: "invalid" | "account-exists" | "email-mismatch" | "google-linked" };

const isUniqueViolation = (e: unknown): boolean => { const c = (e as { code?: string; cause?: { code?: string } } | null); return c?.code === "23505" || c?.cause?.code === "23505"; };

/**
 * Accepte l'invitation : consommation ATOMIQUE du jeton et création du compte dans une même transaction. Deux requêtes simultanées avec le même jeton : une seule réussit.
 * Une adresse qui a déjà un compte (n'importe quel espace) n'est jamais acceptée et la ligne n'est pas consommée. Avec Google, l'adresse vérifiée doit être celle de l'invitation.
 */
export async function acceptInvitation(token: string, input: AcceptInput): Promise<AcceptResult> {
  if (!looksLikeToken(token)) return { kind: "invalid" };
  const hash = hashToken(token);
  const userId = newId("usr");
  try {
    return await db.transaction(async (tx): Promise<AcceptResult> => {
      const [inv] = await tx.select().from(schema.tenantInvitations).where(and(eq(schema.tenantInvitations.tokenHash, hash), pending, gt(schema.tenantInvitations.expiresAt, sql`now()`))).for("update");
      if (!inv) return { kind: "invalid" };
      const role = normalizeRole(inv.role);
      const [inviter] = inv.invitedBy ? await tx.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, inv.invitedBy)) : [];
      if (!inviter || !canGrantRole(normalizeRole(inviter.role), role)) return { kind: "invalid" };
      if (input.google && input.google.email !== inv.email) return { kind: "email-mismatch" };
      const [taken] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, inv.email));
      if (taken) return { kind: "account-exists" };
      if (input.google && (await tx.select({ id: schema.userIdentities.id }).from(schema.userIdentities).where(and(eq(schema.userIdentities.provider, "google"), eq(schema.userIdentities.subject, input.google.sub)))).length) return { kind: "google-linked" };
      const used = await tx.update(schema.tenantInvitations).set({ acceptedAt: new Date() }).where(and(eq(schema.tenantInvitations.id, inv.id), pending, gt(schema.tenantInvitations.expiresAt, sql`now()`))).returning({ id: schema.tenantInvitations.id });
      if (used.length !== 1) return { kind: "invalid" };
      await tx.insert(schema.users).values({ id: userId, tenantId: inv.tenantId, email: inv.email, name: input.name, passwordHash: input.passwordHash, role });
      if (input.google) await tx.insert(schema.userIdentities).values({ id: newId("idn"), userId, provider: "google", subject: input.google.sub, email: input.google.email, lastLoginAt: new Date() });
      await recordAudit(tx, { tenantId: inv.tenantId, actor: userActor(userId), type: "member.joined", entity: "User", entityId: userId, summary: `${input.name} rejoint l'espace avec le rôle ${ROLE_LABEL[role]}${input.google ? " (Google)" : ""}.`, payload: { invitationId: inv.id, role, methode: input.google ? "google" : "mot_de_passe" } });
      return { kind: "joined", user: { id: userId, name: input.name, email: inv.email, tenantId: inv.tenantId } };
    });
  } catch (e) {
    // adresse inscrite entre le contrôle et l'insertion, ou identité Google déjà liée à un autre compte : la transaction est annulée, l'invitation reste utilisable
    if (isUniqueViolation(e)) {
      if (input.google && (await db.select({ id: schema.userIdentities.id }).from(schema.userIdentities).where(and(eq(schema.userIdentities.provider, "google"), eq(schema.userIdentities.subject, input.google.sub)))).length) return { kind: "google-linked" };
      return { kind: "account-exists" };
    }
    throw e;
  }
}

export { INVITE_ACCOUNT_EXISTS };
