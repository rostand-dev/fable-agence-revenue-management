/**
 * Identités OIDC (Google) : accès base. Règles pures dans config.ts.
 *
 * RÈGLE D'OR : jamais de liaison automatique sur l'adresse e-mail. Un compte ne se relie à Google que de deux façons :
 * l'identité (fournisseur + `sub`) est déjà liée, ou la personne, connectée et ayant confirmé son identité, la lie depuis Paramètres › Sécurité.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { sendEmail } from "@/lib/email/resend";
import { identityChangedEmail } from "@/lib/email/templates/identity-changed";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { GOOGLE_ALREADY_LINKED, GOOGLE_PROVIDER } from "./config";
import type { GoogleClaims } from "./flow";
import { canUnlinkIdentity, type SignInMethods } from "./service-rules";

const appUrl = () => (process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
export type IdentityUser = { id: string; name: string; email: string; tenantId: string };

export async function identitiesOf(userId: string) {
  return db.select().from(schema.userIdentities).where(eq(schema.userIdentities.userId, userId)).orderBy(schema.userIdentities.createdAt);
}
export async function googleIdentityOf(userId: string) {
  const [row] = await db.select().from(schema.userIdentities).where(and(eq(schema.userIdentities.userId, userId), eq(schema.userIdentities.provider, GOOGLE_PROVIDER)));
  return row ?? null;
}
export async function hasPassword(userId: string): Promise<boolean> {
  const [row] = await db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, userId));
  return !!row?.hash;
}

/**
 * Moyens de se connecter, ou de revenir dans le compte : mot de passe, passkey (connexion sans mot de passe), compte Google lié.
 * La double authentification par application n'en est pas un (elle ne se donne qu'après un autre moyen).
 */
export async function signInMethods(userId: string, conn: Pick<typeof db, "select"> = db): Promise<SignInMethods> {
  const [u] = await conn.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, userId));
  const [p] = await conn.select({ n: sql<number>`count(*)::int` }).from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, userId));
  const [i] = await conn.select({ n: sql<number>`count(*)::int` }).from(schema.userIdentities).where(eq(schema.userIdentities.userId, userId));
  return { password: !!u?.hash, passkeys: p?.n ?? 0, identities: i?.n ?? 0 };
}

export { canUnlinkIdentity };

function notify(u: IdentityUser, change: "linked" | "unlinked", providerEmail: string) {
  const when = new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "long", timeStyle: "short" });
  void sendEmail({ to: u.email, ...identityChangedEmail({ appUrl: appUrl(), when, change, providerEmail, name: u.name.split(" ")[0] }) });
}

export type GoogleSignIn =
  | { kind: "signed-in"; user: IdentityUser; created: boolean }
  | { kind: "unverified" }
  | { kind: "email-taken" }
  | { kind: "refused" };

/**
 * Connexion (ou inscription) par Google :
 *  (a) identité déjà liée : connexion ;
 *  (b) sinon, un compte existe avec cette adresse : REFUS (rien n'est lié ni modifié) ;
 *  (c) sinon : création du compte et de l'espace, sans mot de passe.
 * Le compte de démonstration n'est jamais ouvert par Google.
 */
export async function signInWithGoogle(c: GoogleClaims): Promise<GoogleSignIn> {
  if (!c.emailVerified) return { kind: "unverified" };
  const [linked] = await db.select({ i: schema.userIdentities, u: schema.users }).from(schema.userIdentities)
    .innerJoin(schema.users, eq(schema.users.id, schema.userIdentities.userId))
    .where(and(eq(schema.userIdentities.provider, GOOGLE_PROVIDER), eq(schema.userIdentities.subject, c.sub)));
  if (linked) {
    if (isProtectedDemoAccount(linked.u.email)) return { kind: "refused" };
    await db.update(schema.userIdentities).set({ lastLoginAt: new Date(), email: c.email }).where(eq(schema.userIdentities.id, linked.i.id));
    return { kind: "signed-in", created: false, user: { id: linked.u.id, name: linked.u.name, email: linked.u.email, tenantId: linked.u.tenantId } };
  }
  const [taken] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, c.email));
  if (taken) return { kind: "email-taken" };
  const name = c.name.length >= 2 ? c.name.slice(0, 120) : c.email.split("@")[0].padEnd(2, "_");
  const tenantId = newId("tn"), userId = newId("usr");
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.tenants).values({ id: tenantId, name });
      await tx.insert(schema.users).values({ id: userId, tenantId, email: c.email, name, passwordHash: null });
      await tx.insert(schema.userIdentities).values({ id: newId("idn"), userId, provider: GOOGLE_PROVIDER, subject: c.sub, email: c.email, lastLoginAt: new Date() });
      await recordAudit(tx, { tenantId, actor: userActor(userId), type: "account.created", entity: "Tenant", entityId: tenantId, summary: `${name} crée son espace avec Google.`, payload: { confirmation: "google" } });
    });
  } catch (e) {
    // deux inscriptions simultanées pour la même adresse ou la même identité : la seconde échoue sur l'unicité
    const [again] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, c.email));
    if (again) return { kind: "email-taken" };
    throw e;
  }
  return { kind: "signed-in", created: true, user: { id: userId, name, email: c.email, tenantId } };
}

/** `code` : voir GOOGLE_MESSAGES (config.ts). */
export type LinkResult = { ok: true; already?: true } | { ok: false; code: "demo" | "non-verifie" | "deja-lie" | "autre-google"; error: string };
/** Lie le compte Google à un compte NuitSignal DÉJÀ connecté (l'appelant a vérifié la session et la confirmation d'identité). */
export async function linkGoogleIdentity(u: IdentityUser, c: GoogleClaims): Promise<LinkResult> {
  if (isProtectedDemoAccount(u.email)) return { ok: false, code: "demo", error: "Le compte de démonstration ne peut pas être lié à Google : il est partagé et ses données sont fictives." };
  if (!c.emailVerified) return { ok: false, code: "non-verifie", error: "Google n'a pas confirmé l'adresse e-mail de ce compte : elle doit être vérifiée chez Google avant de pouvoir le lier." };
  const out = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(schema.userIdentities).where(and(eq(schema.userIdentities.provider, GOOGLE_PROVIDER), eq(schema.userIdentities.subject, c.sub)));
    if (existing) return existing.userId === u.id ? ({ ok: true, already: true } as const) : ({ ok: false, code: "deja-lie", error: GOOGLE_ALREADY_LINKED } as const);
    const [mine] = await tx.select({ id: schema.userIdentities.id }).from(schema.userIdentities).where(and(eq(schema.userIdentities.userId, u.id), eq(schema.userIdentities.provider, GOOGLE_PROVIDER)));
    if (mine) return { ok: false, code: "autre-google", error: "Un autre compte Google est déjà lié : déliez-le d'abord." } as const;
    const inserted = await tx.insert(schema.userIdentities).values({ id: newId("idn"), userId: u.id, provider: GOOGLE_PROVIDER, subject: c.sub, email: c.email, lastLoginAt: new Date() })
      .onConflictDoNothing().returning({ id: schema.userIdentities.id });
    if (inserted.length !== 1) return { ok: false, code: "deja-lie", error: GOOGLE_ALREADY_LINKED } as const;
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "identity.linked", entity: "User", entityId: u.id, summary: `${u.name} lie son compte Google (${c.email}).`, payload: { fournisseur: GOOGLE_PROVIDER, email: c.email } });
    return { ok: true } as const;
  });
  if (out.ok && !("already" in out)) notify(u, "linked", c.email);
  return out;
}

/** Délie Google. Refusé si c'est le dernier moyen de connexion (contrôlé dans la même transaction que la suppression). */
export async function unlinkGoogleIdentity(u: IdentityUser): Promise<{ ok: true } | { ok: false; error: string }> {
  const out = await db.transaction(async (tx) => {
    // verrou sur l'utilisateur : deux retraits simultanés (ex. Google et passkey) ne peuvent pas laisser le compte sans moyen de connexion
    await tx.execute(sql`select 1 from users where id = ${u.id} for update`);
    const [row] = await tx.select().from(schema.userIdentities).where(and(eq(schema.userIdentities.userId, u.id), eq(schema.userIdentities.provider, GOOGLE_PROVIDER)));
    if (!row) return { error: "Aucun compte Google n'est lié.", email: "" };
    const verdict = canUnlinkIdentity(await signInMethods(u.id, tx));
    if (!verdict.ok) return { error: verdict.reason, email: "" };
    await tx.delete(schema.userIdentities).where(eq(schema.userIdentities.id, row.id));
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "identity.unlinked", entity: "User", entityId: u.id, summary: `${u.name} délie son compte Google (${row.email}).`, payload: { fournisseur: GOOGLE_PROVIDER, email: row.email } });
    return { error: undefined, email: row.email };
  });
  if (out.error !== undefined) return { ok: false, error: out.error };
  notify(u, "unlinked", out.email);
  return { ok: true };
}
