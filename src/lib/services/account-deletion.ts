/**
 * Suppression d'un compte (US-123, droit à l'effacement, RGPD art. 17).
 *
 *  1. DEMANDE : mot de passe et saisie de confirmation vérifiés par l'appelant ; sessions et appareils « Rester connecté » fermés ; lectures des logements suspendues ;
 *     e-mail avec la date de purge et un lien d'annulation (jeton, seul le hash est conservé).
 *  2. DÉLAI DE GRÂCE (30 jours) : se reconnecter (`LOGIN`) ou ouvrir le lien (`LINK`) annule la demande, sans rien perdre.
 *  3. PURGE : à l'échéance, la tâche de conservation efface l'espace et tout ce qu'il contient, QUEL QUE SOIT RETENTION_MODE (la purge est demandée par la personne :
 *     elle ne dépend pas du mode de la pseudonymisation des voyageurs). Entre l'échéance et la purge (au plus un passage de la tâche), la connexion est refusée.
 *     Le journal d'audit, en ajout seul par construction, n'est pas supprimé : il est conservé SANS le nom ni l'adresse de la personne (voir `ns_rgpd_pseudonymize_audit`,
 *     migration 0048, qui n'accepte que les espaces dont la demande est échue) pour garder la traçabilité des décisions et l'intégrité de la chaîne d'événements ;
 *     l'identifiant `user:<id>` qui y reste ne renvoie plus à aucune personne une fois le compte effacé.
 *
 * Un espace peut compter plusieurs membres (invitations, US-010). La demande est réservée au propriétaire du compte (`account.data`) et porte sur TOUT l'espace : la purge efface
 * l'espace ET les comptes de tous ses membres (cascade) ; leurs noms et adresses sont retirés du journal comme ceux du demandeur. Le retrait d'un seul membre est un autre geste
 * (lib/members/service.ts : son compte est supprimé, l'espace reste).
 */
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { sendEmail } from "@/lib/email/resend";
import { accountDeletionCancelledEmail, accountDeletionRequestedEmail, accountPurgedEmail } from "@/lib/email/templates/account-deletion";
import { generateToken, hashToken, looksLikeToken } from "@/lib/password-reset";
import { ACCOUNT_DELETION_GRACE_DAYS, accountPurgeAt } from "@/lib/privacy/retention";
import { normalizeRole } from "@/lib/rbac";

export const DELETION_CONFIRM_WORD = "SUPPRIMER";
/** Texte posé à la place du nom et de l'adresse dans le journal : constante de la fonction SQL (migration 0048), jamais passée en paramètre. */
export const PURGED_LABEL = "[compte supprimé]";
/** Message de la connexion refusée entre l'échéance et la purge. */
export const DELETION_IN_PROGRESS_MESSAGE = "Compte en cours de suppression définitive";
const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const first = (name: string) => name.trim().split(/\s+/)[0] ?? "";
const frDay = (d: Date) => d.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" });
export const frenchDay = frDay;

export type DeletionUser = { id: string; name: string; email: string; tenantId: string };
export type PendingDeletion = typeof schema.accountDeletions.$inferSelect;

export async function pendingDeletionOf(userId: string): Promise<PendingDeletion | null> {
  const [row] = await db.select().from(schema.accountDeletions).where(and(eq(schema.accountDeletions.userId, userId), isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt)));
  return row ?? null;
}

/** État d'un compte à la connexion : aucune demande, délai de grâce en cours (se connecter annule), ou échéance passée (connexion refusée, la purge va suivre). */
export async function deletionStateAtLogin(userId: string, now = new Date()): Promise<{ state: "none" } | { state: "grace"; purgeAt: Date } | { state: "due" }> {
  const d = await pendingDeletionOf(userId);
  if (!d) return { state: "none" };
  return +d.purgeAt <= +now ? { state: "due" } : { state: "grace", purgeAt: d.purgeAt };
}

/** Enregistre la demande. Refus (`already`) si une demande est déjà en attente. L'e-mail est envoyé après l'enregistrement et ne bloque jamais la demande. */
export async function requestAccountDeletion(u: DeletionUser, now = new Date()): Promise<{ ok: true; purgeAt: Date } | { ok: false; already: Date }> {
  const { token, hash } = generateToken(), purgeAt = accountPurgeAt(now);
  const done = await db.transaction(async (tx) => {
    const [dup] = await tx.select().from(schema.accountDeletions).where(and(eq(schema.accountDeletions.userId, u.id), isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt)));
    if (dup) return { already: dup.purgeAt };
    await tx.insert(schema.accountDeletions).values({ id: newId("del"), tenantId: u.tenantId, userId: u.id, requestedAt: now, purgeAt, cancelTokenHash: hash });
    // déconnexion de partout, appareils reconnus oubliés, liens de réinitialisation en cours annulés : rien ne rouvre la session sans se reconnecter (ce qui annule la demande)
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
    await tx.delete(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id));
    await tx.delete(schema.passwordResets).where(eq(schema.passwordResets.userId, u.id));
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "account.deletion_requested", entity: "User", entityId: u.id, summary: `Suppression du compte demandée : purge définitive prévue le ${frDay(purgeAt)} (délai de ${ACCOUNT_DELETION_GRACE_DAYS} jours, annulable).`, payload: { purgeAt: purgeAt.toISOString(), graceDays: ACCOUNT_DELETION_GRACE_DAYS } });
    return null;
  });
  if (done) return { ok: false, already: done.already };
  void sendEmail({ to: u.email, ...accountDeletionRequestedEmail({ appUrl: appUrl(), cancelLink: `${appUrl()}/compte/annulation/${token}`, purgeOn: frDay(purgeAt), days: ACCOUNT_DELETION_GRACE_DAYS, name: first(u.name) }), idempotencyKey: `del-req-${hash.slice(0, 32)}` });
  return { ok: true, purgeAt };
}

async function cancel(where: ReturnType<typeof and>, via: "LOGIN" | "LINK"): Promise<{ userId: string; tenantId: string } | null> {
  const out = await db.transaction(async (tx) => {
    const rows = await tx.update(schema.accountDeletions).set({ cancelledAt: new Date(), cancelledVia: via, cancelTokenHash: null })
      .where(and(where, isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt), sql`${schema.accountDeletions.purgeAt} > now()`)).returning();
    if (rows.length !== 1) return null;
    const d = rows[0];
    await recordAudit(tx, { tenantId: d.tenantId, actor: userActor(d.userId), type: "account.deletion_cancelled", entity: "User", entityId: d.userId, summary: via === "LOGIN" ? "Suppression du compte annulée par une reconnexion." : "Suppression du compte annulée depuis le lien reçu par e-mail.", payload: { via } });
    return { userId: d.userId, tenantId: d.tenantId };
  });
  if (!out) return null;
  const [u] = await db.select({ email: schema.users.email, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, out.userId));
  if (u) void sendEmail({ to: u.email, ...accountDeletionCancelledEmail({ appUrl: appUrl(), via, name: first(u.name) }) });
  return out;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Annule (dans la transaction de l'appelant) la demande en attente d'un utilisateur qui quitte le rôle de propriétaire ou est retiré : sa demande ne doit pas survivre à son droit de la faire. */
export async function cancelPendingDeletionTx(tx: Tx, userId: string, summary: string): Promise<boolean> {
  const rows = await tx.update(schema.accountDeletions).set({ cancelledAt: new Date(), cancelledVia: "SYSTEM", cancelTokenHash: null })
    .where(and(eq(schema.accountDeletions.userId, userId), isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt))).returning();
  if (!rows.length) return false;
  await recordAudit(tx, { tenantId: rows[0].tenantId, actor: "system", type: "account.deletion_cancelled", entity: "User", entityId: userId, summary, payload: { via: "SYSTEM" } });
  return true;
}

/** Reconnexion pendant le délai de grâce : annule la demande. Renvoie vrai si une demande a été annulée. */
export async function cancelDeletionOnLogin(userId: string): Promise<boolean> {
  return !!(await cancel(eq(schema.accountDeletions.userId, userId), "LOGIN"));
}
/** Lien de l'e-mail : annule la demande qui porte ce jeton. Faux si le jeton est inconnu, déjà utilisé ou échu. */
export async function cancelDeletionByToken(token: string): Promise<boolean> {
  if (!looksLikeToken(token)) return false;
  return !!(await cancel(eq(schema.accountDeletions.cancelTokenHash, hashToken(token)), "LINK"));
}
/** Le lien est-il encore valable ? (lecture seule : la page ne crée ni n'annule rien à l'ouverture, pour résister aux aperçus et antivirus d'e-mail.) */
export async function deletionTokenValid(token: string): Promise<{ purgeAt: Date } | null> {
  if (!looksLikeToken(token)) return null;
  const [row] = await db.select({ purgeAt: schema.accountDeletions.purgeAt }).from(schema.accountDeletions)
    .where(and(eq(schema.accountDeletions.cancelTokenHash, hashToken(token)), isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt), sql`${schema.accountDeletions.purgeAt} > now()`));
  return row ?? null;
}

/** Espaces dont la suppression est en attente : leurs lectures et revues automatiques sont suspendues pendant le délai de grâce. */
export async function tenantsPendingDeletion(): Promise<Set<string>> {
  const rows = await db.select({ t: schema.accountDeletions.tenantId }).from(schema.accountDeletions).where(and(isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt)));
  return new Set(rows.map((r) => r.t));
}

/** Demandes arrivées à échéance (non annulées, non purgées). */
export async function dueDeletions(now: Date): Promise<PendingDeletion[]> {
  return db.select().from(schema.accountDeletions).where(and(isNull(schema.accountDeletions.cancelledAt), isNull(schema.accountDeletions.purgedAt), lte(schema.accountDeletions.purgeAt, now)));
}

const SAFE_IDENT = /^[a-z][a-z0-9_]*$/;
/** Tables du schéma courant qui portent `tenant_id`, hors journal d'audit (ajout seul) et suivi des suppressions (preuve). */
async function tenantTables(ex: Pick<typeof db, "execute">): Promise<string[]> {
  const r = await ex.execute(sql`select table_name from information_schema.columns where table_schema = current_schema() and column_name = 'tenant_id' and table_name not in ('audit_events', 'account_deletions') order by table_name`);
  return (r.rows as { table_name: string }[]).map((x) => x.table_name).filter((n) => SAFE_IDENT.test(n));
}

export type PurgeResult = { purged: true; tenantDeleted: boolean; auditPseudonymized: number; emailed: boolean } | { purged: false; reason: string };

/**
 * Purge définitive d'un compte dont la demande est arrivée à échéance. Une seule transaction : tout ou rien.
 * Ordre : (1) noms et adresses retirés du journal d'audit (la base refuse si la demande n'est pas échue à SON horloge), (2) espace supprimé (la cascade emporte logements, réservations, snapshots immuables, rapports certifiés…),
 * (3) reste des tables à `tenant_id` sans clé étrangère (agents, conversations…), (4) inscriptions à cette adresse, (5) preuve de purge, événement `account.purged` sans donnée personnelle.
 */
export async function purgeAccount(deletionId: string, now = new Date()): Promise<PurgeResult> {
  let farewell: { to: string; name: string } | null = null;
  const result = await db.transaction(async (tx): Promise<PurgeResult> => {
    const [d] = await tx.select().from(schema.accountDeletions).where(eq(schema.accountDeletions.id, deletionId)).for("update");
    if (!d) return { purged: false, reason: "demande inconnue" };
    if (d.cancelledAt) return { purged: false, reason: "demande annulée" };
    if (d.purgedAt) return { purged: false, reason: "déjà purgée" };
    if (+d.purgeAt > +now) return { purged: false, reason: "délai de grâce en cours" };
    const [user] = await tx.select().from(schema.users).where(eq(schema.users.id, d.userId));
    // la purge vaut pour l'espace ENTIER : elle n'a lieu que si le demandeur existe encore, appartient toujours à cet espace et en est toujours propriétaire (rétrogradé, retiré ou déplacé depuis : demande abandonnée)
    if (!user || user.tenantId !== d.tenantId || normalizeRole(user.role) !== "OWNER") {
      await tx.update(schema.accountDeletions).set({ cancelledAt: now, cancelledVia: "SYSTEM", cancelTokenHash: null }).where(eq(schema.accountDeletions.id, d.id));
      const [t] = await tx.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.id, d.tenantId));
      if (t) await recordAudit(tx, { tenantId: d.tenantId, actor: "system", type: "account.deletion_cancelled", entity: "User", entityId: d.userId, summary: "Suppression du compte abandonnée : le demandeur n'est plus propriétaire de l'espace.", payload: { via: "SYSTEM" } });
      return { purged: false, reason: "demandeur absent ou plus propriétaire : demande abandonnée" };
    }
    const [tenant] = await tx.select().from(schema.tenants).where(eq(schema.tenants.id, d.tenantId));
    const owners = await tx.select({ name: schema.owners.name, email: schema.owners.email }).from(schema.owners).where(eq(schema.owners.tenantId, d.tenantId));
    const members = await tx.select({ name: schema.users.name, email: schema.users.email }).from(schema.users).where(eq(schema.users.tenantId, d.tenantId));
    const needles = [...new Set([user?.name, user?.email, ...members.flatMap((m) => [m.name, m.email]), tenant?.name, ...owners.flatMap((o) => [o.name, o.email])].filter((x): x is string => !!x))];
    const r: any = await tx.execute(sql`select ns_rgpd_pseudonymize_audit(${d.tenantId}, ${needles.length ? sql`ARRAY[${sql.join(needles.map((n) => sql`${n}`), sql`, `)}]::text[]` : sql`ARRAY[]::text[]`}) as n`);
    const auditPseudonymized = Number((r.rows ?? r)[0]?.n ?? 0);
    if (user) farewell = { to: user.email, name: first(user.name) };
    await tx.delete(schema.tenants).where(eq(schema.tenants.id, d.tenantId));
    const tenantDeleted = true;
    for (const t of await tenantTables(tx)) await tx.execute(sql`delete from ${sql.raw('"' + t + '"')} where tenant_id = ${d.tenantId}`);
    for (const m of members) await tx.delete(schema.signupConfirmations).where(sql`lower(${schema.signupConfirmations.email}) = lower(${m.email})`);
    if (user) await tx.delete(schema.signupConfirmations).where(sql`lower(${schema.signupConfirmations.email}) = lower(${user.email})`);
    await tx.update(schema.accountDeletions).set({ purgedAt: now, cancelTokenHash: null }).where(eq(schema.accountDeletions.id, d.id));
    await recordAudit(tx, { tenantId: d.tenantId, actor: "system", type: "account.purged", entity: "User", entityId: d.userId, summary: `Compte purgé définitivement (demande du ${frDay(d.requestedAt)}) : espace supprimé avec ${members.length} compte${members.length > 1 ? "s" : ""}, journal d'audit conservé sans nom ni adresse.`, payload: { requestedAt: d.requestedAt.toISOString(), tenantDeleted, journalPseudonymise: auditPseudonymized } });
    return { purged: true, tenantDeleted, auditPseudonymized, emailed: false };
  });
  if (result.purged && farewell) {
    const f = farewell as { to: string; name: string };
    result.emailed = await sendEmail({ to: f.to, ...accountPurgedEmail({ appUrl: appUrl(), name: f.name }) });
  }
  return result;
}
