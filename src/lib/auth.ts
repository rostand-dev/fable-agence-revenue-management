import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import { db, ensureMigrated, schema } from "@/db";
import { PATH_HEADER } from "@/lib/nav";
import { addLogContext } from "@/lib/observability/logger";
import { START_URL } from "@/lib/pwa/manifest";
import { forgetThisDevice } from "@/lib/remember";
import { normalizeRole, type Role } from "@/lib/rbac";
import { MFA_PENDING_MINUTES } from "@/lib/mfa/policy";
import { hasMfa } from "@/lib/mfa/service";
import { roleRequiresMfa } from "@/lib/members/policy";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { idleMsFromEnv, isExpired, newExpiry, pastAbsoluteLimit, refreshedExpiry } from "@/lib/session-policy";

const secureCookies = () => (process.env.APP_URL ?? "").startsWith("https");
/** Derrière HTTPS, le préfixe « __Host- » interdit à un sous-domaine d'écraser le cookie (le navigateur exige Secure, chemin « / » et aucun Domain). En HTTP (développement, tests), nom simple. */
const cookieName = () => (secureCookies() ? "__Host-ns_session" : "ns_session");
/**
 * Identifiant de session en base = SHA-256 du jeton du cookie (audit SEC-012) : une lecture de la base ou d'une sauvegarde ne donne plus de session utilisable.
 * Le jeton (32 octets aléatoires) n'a pas besoin d'un hachage lent.
 */
export const sessionDbId = (token: string): string => createHash("sha256").update(token).digest("hex");

/** scrypt hors de la boucle d'événements : la version synchrone gelait tout le serveur pendant chaque calcul (déni de service par rafale de connexions, audit SEC-001). */
function scryptAsync(pw: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(pw, salt, 64, (err, key) => (err ? reject(err) : resolve(key))));
}
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await scryptAsync(pw, salt)).toString("hex")}`;
}
/** `stored` vide : compte sans mot de passe (créé par Google) : aucun mot de passe ne correspond. */
export async function verifyPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const [algo, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const a = Buffer.from(hash, "hex"), b = await scryptAsync(pw, Buffer.from(salt, "hex"));
  return a.length === b.length && timingSafeEqual(a, b);
}
/**
 * Même durée de calcul pour un compte inconnu ou sans mot de passe que pour un compte réel : la rapidité de la réponse ne dit pas si l'adresse existe (audit SEC-010).
 * Le hachage factice est calculé une fois, avec un mot de passe aléatoire propre au processus ; aucun mot de passe saisi ne lui correspond.
 */
let dummyHash: Promise<string> | null = null;
export async function verifyPasswordDummy(pw: string): Promise<false> {
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  try { await verifyPassword(pw, await dummyHash); }
  catch (e) { dummyHash = null; throw e; } // un échec ponctuel ne doit pas rester en cache (chaque compte inconnu répondrait alors par une erreur)
  return false;
}

/**
 * `passwordVerified` : la personne vient de saisir son mot de passe (connexion, inscription). Faux pour une session rétablie par « Rester connecté » ou la démo.
 * `mfaPending` : le mot de passe est correct mais l'utilisateur a une double authentification : la session ne donne accès à rien (`getUser` renvoie null), expire en
 * MFA_PENDING_MINUTES sans se prolonger, et ne s'ouvre qu'après le second facteur (`completeMfaLogin`).
 * `mfaVerified` : connexion par passkey (présence et identité vérifiées par l'appareil) : le second facteur est vérifié dès l'ouverture, sans mot de passe.
 * `idpVerified` : connexion par Google (US-010) : l'identité vient d'être confirmée chez le fournisseur ; `passwordVerified` reste faux (les actions sensibles demandent un second facteur ou une confirmation Google récente).
 */
export async function createSession(userId: string, opts: { passwordVerified?: boolean; mfaPending?: boolean; mfaVerified?: boolean; idpVerified?: boolean } = {}): Promise<void> {
  // connexion par mot de passe, par passkey ou par Google : un jeton « Rester connecté » laissé par quelqu'un d'autre sur ce navigateur ne doit pas rouvrir sa session plus tard
  if (opts.passwordVerified || opts.mfaVerified || opts.idpVerified) await forgetThisDevice();
  const token = randomBytes(32).toString("hex"), id = sessionDbId(token);
  const expiresAt = opts.mfaPending ? newExpiry(MFA_PENDING_MINUTES * 60_000) : newExpiry(idleMsFromEnv());
  // ménage au passage : les sessions échues ne servent plus à rien
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date()));
  await db.insert(schema.sessions).values({ id, userId, expiresAt, passwordVerifiedAt: opts.passwordVerified ? new Date() : null, idpVerifiedAt: opts.idpVerified ? new Date() : null, mfaPending: !!opts.mfaPending, mfaVerifiedAt: opts.mfaVerified ? new Date() : null, passkeyVerifiedAt: null });
  // cookie de session (sans date) : l'échéance qui fait foi est celle de la base, repoussée à chaque activité
  (await cookies()).set(cookieName(), token, { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: "/" });
}
export async function destroySession(): Promise<void> {
  const jar = await cookies(); const token = jar.get(cookieName())?.value;
  if (token) await db.delete(schema.sessions).where(eq(schema.sessions.id, sessionDbId(token)));
  jar.delete(cookieName());
}

/** `sessionId` et `passwordVerified` servent aux actions sensibles (clés API) : voir lib/reauth.ts. */
/** `role` : droits dans le circuit de décision (US-084, voir lib/rbac.ts). */
export type CurrentUser = { sessionId: string; passwordVerified: boolean; /** Dernier second facteur vérifié dans cette session (null : jamais, ex. session rétablie par « Rester connecté »). */ mfaVerifiedAt: Date | null; /** Dernière confirmation de l'identité chez Google dans cette session (null : jamais). */ idpVerifiedAt: Date | null; id: string; name: string; email: string; role: Role; tenantId: string; tenantName: string; settings: Record<string, any>;
  /** MFA_REQUIRED_ROLES (US-010) : le rôle exige un second facteur et la personne n'en a aucun. `getUser` ne renvoie alors personne ; seuls `getUserForSecurity` et `requireUser({ security: true })` la voient. */
  mfaGate: boolean };

/** Adresse de la page « Activez la double authentification pour continuer ». */
export const MFA_GATE_PATH = "/securite-obligatoire";

/**
 * Utilisateur de la session, y compris celui que la politique MFA_REQUIRED_ROLES bloque (`mfaGate`). Réservé aux écrans et actions de sécurité (activer un second facteur,
 * se déconnecter) : tout le reste passe par `getUser` / `requireUser`, qui ne voient pas un utilisateur bloqué.
 */
export const getUserForSecurity = cache(async (): Promise<CurrentUser | null> => {
  await ensureMigrated();
  const token = (await cookies()).get(cookieName())?.value;
  if (!token) return null;
  const id = sessionDbId(token);
  const rows = await db.select({ s: schema.sessions, u: schema.users, t: schema.tenants }).from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId)).innerJoin(schema.tenants, eq(schema.tenants.id, schema.users.tenantId))
    .where(eq(schema.sessions.id, id)).limit(1);
  const r = rows[0];
  if (!r) return null;
  if (isExpired(r.s.expiresAt) || pastAbsoluteLimit(r.s.createdAt)) {
    await db.delete(schema.sessions).where(eq(schema.sessions.id, id));
    return null;
  }
  // second facteur attendu : cette session ne donne accès à rien et ne se prolonge pas (voir getPendingMfaUser)
  if (r.s.mfaPending) return null;
  // expiration glissante : chaque requête authentifiée repousse l'échéance du délai d'inactivité (SESSION_IDLE_MINUTES, 15 min par défaut), par paliers d'une minute
  const next = refreshedExpiry(r.s.expiresAt, idleMsFromEnv());
  if (next) await db.update(schema.sessions).set({ expiresAt: next }).where(eq(schema.sessions.id, id));
  // les lignes de journal de cette requête (routes API, tâches lancées) portent l'espace du propriétaire ; sans effet dans une page (pas de contexte de journal)
  addLogContext({ tenantId: r.u.tenantId });
  const role = normalizeRole(r.u.role);
  // politique « MFA obligatoire » : lue sans requête tant qu'aucun rôle n'est concerné ; le compte de démonstration est exempté
  const mfaGate = roleRequiresMfa(role) && !isProtectedDemoAccount(r.u.email) && !(await hasMfa(r.u.id));
  return { sessionId: id, passwordVerified: !!r.s.passwordVerifiedAt, mfaVerifiedAt: r.s.mfaVerifiedAt, idpVerifiedAt: r.s.idpVerifiedAt, id: r.u.id, name: r.u.name, email: r.u.email, role, tenantId: r.u.tenantId, tenantName: r.t.name, settings: r.t.settings ?? {}, mfaGate };
});
/** Utilisateur connecté et autorisé à travailler : null sans session, en attente du second facteur, ou bloqué par MFA_REQUIRED_ROLES (aucun second facteur : voir `getUserForSecurity`). */
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const u = await getUserForSecurity();
  return u && !u.mfaGate ? u : null;
});
/** Session « en attente du second facteur » : seule la route du second facteur la lit. */
export type PendingMfaUser = { sessionId: string; id: string; name: string; email: string; tenantId: string };
export const getPendingMfaUser = cache(async (): Promise<PendingMfaUser | null> => {
  await ensureMigrated();
  const token = (await cookies()).get(cookieName())?.value;
  if (!token) return null;
  const id = sessionDbId(token);
  const [r] = await db.select({ s: schema.sessions, u: schema.users }).from(schema.sessions).innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId)).where(eq(schema.sessions.id, id)).limit(1);
  if (!r || !r.s.mfaPending) return null;
  if (isExpired(r.s.expiresAt) || pastAbsoluteLimit(r.s.createdAt)) { await db.delete(schema.sessions).where(eq(schema.sessions.id, id)); return null; }
  return { sessionId: id, id: r.u.id, name: r.u.name, email: r.u.email, tenantId: r.u.tenantId };
});
/** Second facteur réussi : la session s'ouvre pour de bon (expiration glissante habituelle) et garde l'heure de la vérification. */
export async function completeMfaLogin(sessionId: string): Promise<boolean> {
  // seulement une session encore « en attente » : une session déjà ouverte (ou supprimée entre-temps, ex. désactivation de la MFA) n'est pas touchée
  const done = await db.update(schema.sessions).set({ mfaPending: false, mfaVerifiedAt: new Date(), expiresAt: newExpiry(idleMsFromEnv()) })
    .where(and(eq(schema.sessions.id, sessionId), eq(schema.sessions.mfaPending, true))).returning({ id: schema.sessions.id });
  return done.length === 1;
}

/**
 * Toute page et toute action du cockpit passe par ici : l'isolation par propriétaire en dépend.
 * `security: true` : écran ou action de sécurité (activer un second facteur) : l'utilisateur que MFA_REQUIRED_ROLES bloque y est admis ; ailleurs, il est renvoyé vers MFA_GATE_PATH.
 */
export async function requireUser(opts: { security?: boolean } = {}): Promise<CurrentUser> {
  const u = await getUserForSecurity();
  if (u?.mfaGate) {
    if (opts.security) return u;
    redirect(MFA_GATE_PATH);
  }
  // sans session : la route tente d'abord « Rester connecté », puis renvoie vers /connexion
  if (!u) {
    // l'application installée s'ouvre sur START_URL : cet écran est retenu pour y arriver une fois reconnecté
    const opening = (await headers()).get(PATH_HEADER) === START_URL;
    redirect(opening ? `/api/session/restore?next=${encodeURIComponent(START_URL)}` : "/api/session/restore");
  }
  return u;
}
