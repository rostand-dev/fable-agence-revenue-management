import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeTenant } from "@/test/db";

// Cookies et en-têtes de la requête : un pot simulé, remis à zéro par test.
const jar = new Map<string, string>();
let reqHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string, o?: { maxAge?: number }) => { if (o?.maxAge === 0 || v === "") jar.delete(k); else jar.set(k, v); }, delete: (k: string | { name: string }) => { jar.delete(typeof k === "string" ? k : k.name); } }),
  headers: async () => new Headers(reqHeaders),
}));
vi.mock("@/lib/observability/request-log", () => ({ withRequestLog: (h: unknown) => h }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

import { createSession, getPendingMfaUser, getUser, hashPassword } from "@/lib/auth";
import { startGoogleLinkAction, unlinkGoogleAction } from "@/app/actions/identities";
import { removePasskey } from "@/lib/webauthn/service";
import { confirmEnrollment, startEnrollment } from "@/lib/mfa/service";
import { totpAt } from "@/lib/mfa/totp";
import { confirmPasswordIfNeeded, verifyPasswordNow, verifySecondFactorNow } from "@/lib/reauth";
import { GET as start } from "@/app/api/auth/google/start/route";
import { GET as callback } from "@/app/api/auth/google/callback/route";
import { googleConfig } from "./config";
import { beginAuthorization, completeAuthorization, takeState } from "./flow";
import { startFakeOidcServer, type FakeOidcServer } from "./fake-oidc-server";
import { googleIdentityOf, linkGoogleIdentity, signInWithGoogle, unlinkGoogleIdentity } from "./service";

const PASSWORD = "le-bon-mot-de-passe-12", ORIGIN = "http://localhost:3000";
let fake: FakeOidcServer;
let ipCounter = 0;
beforeAll(async () => {
  fake = await startFakeOidcServer();
  Object.assign(process.env, { APP_SECRET: "secret-de-test-assez-long-0123456789", APP_URL: ORIGIN, OIDC_GOOGLE_ENABLED: "true", OIDC_GOOGLE_CLIENT_ID: "fake-client-id", OIDC_GOOGLE_CLIENT_SECRET: "fake-client-secret", OIDC_GOOGLE_ISSUER: fake.url });
  delete process.env.OIDC_GOOGLE_ORIGIN; delete process.env.DEMO_ACCOUNT_ENABLED; delete process.env.DEMO_ACCOUNT_EMAIL; delete process.env.DEMO_READONLY;
});
afterAll(async () => { await fake.close(); });
beforeEach(() => { jar.clear(); reqHeaders = { host: "localhost:3000", "x-forwarded-for": `198.51.100.${(++ipCounter % 250) + 1}` }; });

const uniq = () => Math.random().toString(36).slice(2, 10);
const cfg = () => googleConfig()!;
const auditTypes = async (tenantId: string) => (await db.select({ t: schema.auditEvents.type }).from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, tenantId))).map((r) => r.t);

/** Ce que fait le navigateur chez le fournisseur : ouvre l'adresse d'autorisation, choisit la personne, suit la redirection. Retourne l'adresse de retour (code + state). */
async function atProvider(authorizeUrl: string, who: { email: string; name?: string; sub?: string; verified?: boolean; deny?: boolean }): Promise<URL> {
  const u = new URL(authorizeUrl);
  const provider = u.origin; // le faux fournisseur qui a servi l'adresse d'autorisation
  expect((await fetch(u)).status).toBe(200);
  const f = new URLSearchParams(Object.fromEntries(u.searchParams.entries()));
  f.set("email", who.email); f.set("name", who.name ?? "Personne Google"); if (who.sub) f.set("sub", who.sub);
  if (who.verified !== false) f.set("email_verified", "1");
  f.set("decision", who.deny ? "deny" : "allow");
  const r = await fetch(`${provider}/authorize`, { method: "POST", body: f, redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  expect(r.status).toBe(302);
  return new URL(r.headers.get("location")!);
}
const redirectOf = async (p: Promise<unknown>): Promise<string> => { try { await p; } catch (e) { const m = /REDIRECT:(.*)$/.exec(String((e as Error).message)); if (m) return m[1]; throw e; } throw new Error("aucune redirection"); };
const req = (path: string) => new Request(`${ORIGIN}${path}`);
/** Parcours complet depuis le bouton : start, fournisseur, callback. Retourne la page où la personne arrive. */
async function viaGoogle(who: Parameters<typeof atProvider>[1], q = ""): Promise<string> {
  const authorize = await redirectOf(start(req(`/api/auth/google/start${q}`)));
  const back = await atProvider(authorize, who);
  return redirectOf(callback(req(`${back.pathname}${back.search}`)));
}

async function account(label: string, o: { password?: boolean; email?: string } = {}) {
  const t = await makeTenant(label);
  const email = o.email ?? `${t.userId}@test.local`;
  await db.update(schema.users).set({ email, passwordHash: o.password === false ? null : await hashPassword(PASSWORD) }).where(eq(schema.users.id, t.userId));
  return { id: t.userId, name: `Utilisateur ${label}`, email, tenantId: t.tenantId };
}
async function linked(u: { id: string }, sub = `sub-${uniq()}`, email = `g-${uniq()}@gmail.test`) {
  await db.insert(schema.userIdentities).values({ id: newId("idn"), userId: u.id, provider: "google", subject: sub, email });
  return { sub, email };
}
const userByEmail = async (email: string) => (await db.select().from(schema.users).where(eq(schema.users.email, email)))[0];
async function sessionRows(userId: string) { return db.select().from(schema.sessions).where(eq(schema.sessions.userId, userId)); }

describe("flux OIDC (code + PKCE) contre le faux fournisseur", () => {
  it("aller-retour complet : claims validés, e-mail normalisé", async () => {
    const authorize = await beginAuthorization(cfg(), { mode: "login" });
    const a = new URL(authorize);
    expect(a.searchParams.get("code_challenge_method")).toBe("S256");
    expect(a.searchParams.get("response_type")).toBe("code");
    expect(a.searchParams.get("scope")).toBe("openid email profile");
    expect(a.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/google/callback`);
    for (const k of ["state", "nonce", "code_challenge"]) expect(a.searchParams.get(k)?.length ?? 0).toBeGreaterThan(20);
    const back = await atProvider(authorize, { email: "  Alice@Gmail.Test ", name: "Alice" });
    const st = await takeState();
    const claims = await completeAuthorization(cfg(), st!, back.searchParams);
    expect(claims).toMatchObject({ email: "alice@gmail.test", emailVerified: true, name: "Alice" });
    expect(claims.sub).toMatch(/^fake-/);
    expect(claims.authTime).toBeGreaterThan(0);
  });
  it("le cookie est chiffré, à usage unique et expire", async () => {
    await beginAuthorization(cfg(), { mode: "login" });
    const raw = jar.get("ns_oidc")!;
    expect(raw).toMatch(/^v1\./);
    expect(raw).not.toContain("codeVerifier");
    expect(await takeState()).not.toBeNull();
    expect(jar.has("ns_oidc")).toBe(false); // supprimé à la lecture
    jar.set("ns_oidc", raw); // un cookie recopié ne passe pas une seconde fois
    expect(await takeState()).toBeNull();
    // expiré
    vi.useFakeTimers({ toFake: ["Date"] });
    try { await beginAuthorization(cfg(), { mode: "login" }); vi.setSystemTime(Date.now() + 11 * 60_000); expect(await takeState()).toBeNull(); } finally { vi.useRealTimers(); }
    // illisible ou altéré
    jar.set("ns_oidc", "v1.AAAA.BBBB.CCCC");
    expect(await takeState()).toBeNull();
  });
  it("refuse un state, un nonce ou un vérificateur PKCE qui ne correspondent pas", async () => {
    const authorize = await beginAuthorization(cfg(), { mode: "login" });
    const back = await atProvider(authorize, { email: "a@gmail.test" });
    const st = (await takeState())!;
    await expect(completeAuthorization(cfg(), { ...st, state: "autre" }, back.searchParams)).rejects.toThrow();
    // le code est à usage unique chez le fournisseur : une nouvelle autorisation pour chacun des cas suivants
    for (const bad of [{ nonce: "autre-nonce" }, { codeVerifier: "x".repeat(60) }]) {
      const au = await beginAuthorization(cfg(), { mode: "login" });
      const b = await atProvider(au, { email: "a@gmail.test" });
      const s = (await takeState())!;
      await expect(completeAuthorization(cfg(), { ...s, ...bad }, b.searchParams), JSON.stringify(Object.keys(bad))).rejects.toThrow();
    }
  });
  it("refuse un mauvais secret de client et un code déjà utilisé", async () => {
    const authorize = await beginAuthorization(cfg(), { mode: "login" });
    const back = await atProvider(authorize, { email: "a@gmail.test" });
    const st = (await takeState())!;
    await completeAuthorization(cfg(), st, back.searchParams);
    await expect(completeAuthorization(cfg(), st, back.searchParams)).rejects.toThrow();
    const prev = process.env.OIDC_GOOGLE_CLIENT_SECRET;
    process.env.OIDC_GOOGLE_CLIENT_SECRET = "mauvais";
    try {
      const au = await beginAuthorization(googleConfig()!, { mode: "login" });
      const b = await atProvider(au, { email: "a@gmail.test" });
      await expect(completeAuthorization(googleConfig()!, (await takeState())!, b.searchParams)).rejects.toThrow();
    } finally { process.env.OIDC_GOOGLE_CLIENT_SECRET = prev; }
  });
  it("le faux fournisseur refuse prompt=login (non documenté par Google) et accepte select_account", async () => {
    const base = await beginAuthorization(cfg(), { mode: "login" });
    const u = new URL(base);
    u.searchParams.set("prompt", "login");
    const bad = await fetch(u);
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("invalid_request");
    u.searchParams.set("prompt", "select_account");
    expect((await fetch(u)).status).toBe(200);
  });
  it("sans jwks_uri dans les métadonnées : échec, la signature n'est jamais sautée", async () => {
    const odd = await startFakeOidcServer({ omitJwksUri: true });
    try {
      const c = { ...cfg(), issuer: odd.url };
      const authorize = await beginAuthorization(c, { mode: "login" });
      const st = (await takeState())!;
      const back = await atProvider(authorize, { email: `nojwks-${uniq()}@gmail.test` });
      await expect(completeAuthorization(c, st, back.searchParams)).rejects.toThrow(/jwks_uri/);
    } finally { await odd.close(); }
  });
  it("les clés publiques sont mises en cache : un seul chargement pour plusieurs retours", async () => {
    const hits0 = fake.jwksHits();
    for (let i = 0; i < 3; i++) {
      const authorize = await beginAuthorization(cfg(), { mode: "login" });
      const st = (await takeState())!;
      const back = await atProvider(authorize, { email: `cache-${i}-${uniq()}@gmail.test` });
      await completeAuthorization(cfg(), st, back.searchParams);
    }
    expect(fake.jwksHits() - hits0).toBeLessThanOrEqual(1);
  });
  it("usage unique du cookie d'état atomique : des retours simultanés, un seul passe", async () => {
    await beginAuthorization(cfg(), { mode: "login" });
    const raw = jar.get("ns_oidc")!;
    const spy = vi.spyOn(jar, "delete").mockImplementation(() => false); // tous lisent le même cookie
    try {
      const results = await Promise.all(Array.from({ length: 8 }, () => takeState()));
      expect(results.filter((r) => r !== null)).toHaveLength(1);
    } finally { spy.mockRestore(); }
    jar.set("ns_oidc", raw);
    expect(await takeState()).toBeNull();
  });
  it("e-mail non vérifié : le drapeau est faux (l'application le refuse)", async () => {
    const back = await atProvider(await beginAuthorization(cfg(), { mode: "login" }), { email: "nv@gmail.test", verified: false });
    expect((await completeAuthorization(cfg(), (await takeState())!, back.searchParams)).emailVerified).toBe(false);
  });
});

describe("règles de liaison (service)", () => {
  const claims = (email: string, sub = `sub-${uniq()}`, o: { verified?: boolean; name?: string } = {}) => ({ sub, email, emailVerified: o.verified !== false, name: o.name ?? "Personne Google", authTime: null });

  it("(c) inscription : compte et espace créés SANS mot de passe, audit account.created (google)", async () => {
    const email = `new-${uniq()}@gmail.test`;
    const r = await signInWithGoogle(claims(email, "sub-new", { name: "Nina Neuve" }));
    expect(r).toMatchObject({ kind: "signed-in", created: true });
    const u = await userByEmail(email);
    expect(u).toMatchObject({ name: "Nina Neuve", passwordHash: null, role: "OWNER" });
    const [t] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, u.tenantId));
    expect(t.name).toBe("Nina Neuve");
    const [idn] = await db.select().from(schema.userIdentities).where(eq(schema.userIdentities.userId, u.id));
    expect(idn).toMatchObject({ provider: "google", subject: "sub-new", email });
    const [ev] = await db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.tenantId, u.tenantId), eq(schema.auditEvents.type, "account.created")));
    expect(ev.payload).toMatchObject({ confirmation: "google" });
  });
  it("(a) identité déjà liée : connexion au même compte, même si l'e-mail a changé chez Google", async () => {
    const u = await account("lié");
    const { sub } = await linked(u);
    const r = await signInWithGoogle(claims(`autre-${uniq()}@gmail.test`, sub));
    expect(r).toMatchObject({ kind: "signed-in", created: false, user: { id: u.id } });
    const idn = await googleIdentityOf(u.id);
    expect(idn?.lastLoginAt).not.toBeNull();
    // le compte reste sur son adresse : rien n'est réécrit à partir de Google
    expect((await userByEmail(u.email)).id).toBe(u.id);
  });
  it("(b) un compte existe avec cet e-mail : refus, JAMAIS de liaison automatique", async () => {
    const u = await account("existant");
    const r = await signInWithGoogle(claims(u.email.toUpperCase().toLowerCase(), "sub-intrus"));
    expect(r).toEqual({ kind: "email-taken" });
    expect(await db.select().from(schema.userIdentities).where(eq(schema.userIdentities.subject, "sub-intrus"))).toHaveLength(0);
    expect(await googleIdentityOf(u.id)).toBeNull();
    // même refus pour un compte déjà protégé par un second facteur ou sans mot de passe
    const nopw = await account("sans-mdp", { password: false });
    expect(await signInWithGoogle(claims(nopw.email, "sub-intrus-2"))).toEqual({ kind: "email-taken" });
  });
  it("e-mail non vérifié : rien n'est créé", async () => {
    const email = `nv-${uniq()}@gmail.test`;
    expect(await signInWithGoogle(claims(email, "sub-nv", { verified: false }))).toEqual({ kind: "unverified" });
    expect(await userByEmail(email)).toBeUndefined();
  });
  it("deux inscriptions simultanées pour la même adresse : une seule réussit", async () => {
    const email = `course-${uniq()}@gmail.test`;
    const [a, b] = await Promise.all([signInWithGoogle(claims(email, "sub-c1")), signInWithGoogle(claims(email, "sub-c2"))]);
    expect([a.kind, b.kind].sort()).toEqual(["email-taken", "signed-in"]);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(1);
  });
  it("liaison : réservée à un compte connecté ; une identité ne sert qu'à un compte ; un seul Google par compte", async () => {
    const a = await account("a"), b = await account("b");
    expect(await linkGoogleIdentity(a, claims("a@gmail.test", "sub-a"))).toEqual({ ok: true });
    expect(await auditTypes(a.tenantId)).toContain("identity.linked");
    expect(await linkGoogleIdentity(a, claims("a@gmail.test", "sub-a"))).toEqual({ ok: true, already: true });
    expect(await linkGoogleIdentity(b, claims("a@gmail.test", "sub-a"))).toMatchObject({ ok: false, code: "deja-lie" });
    expect(await linkGoogleIdentity(a, claims("a2@gmail.test", "sub-a2"))).toMatchObject({ ok: false, code: "autre-google" });
    expect(await linkGoogleIdentity(b, claims("b@gmail.test", "sub-b", { verified: false }))).toMatchObject({ ok: false, code: "non-verifie" });
    // l'adresse Google peut différer de celle du compte : rien n'est déduit de l'e-mail
    expect((await googleIdentityOf(a.id))?.email).toBe("a@gmail.test");
  });
  it("le compte de démonstration ne se lie jamais", async () => {
    const d = await account("démo");
    process.env.DEMO_ACCOUNT_ENABLED = "true"; process.env.DEMO_ACCOUNT_EMAIL = d.email;
    try { expect(await linkGoogleIdentity(d, claims("d@gmail.test", "sub-d"))).toMatchObject({ ok: false, code: "demo" }); }
    finally { delete process.env.DEMO_ACCOUNT_ENABLED; delete process.env.DEMO_ACCOUNT_EMAIL; }
  });
});

describe("délier Google : jamais le dernier moyen de connexion", () => {
  it("compte Google seul : refusé ; avec mot de passe : permis (audit identity.unlinked)", async () => {
    const solo = await account("solo", { password: false });
    await linked(solo);
    expect(await unlinkGoogleIdentity(solo)).toMatchObject({ ok: false, error: expect.stringContaining("dernier moyen de connexion") });
    expect(await googleIdentityOf(solo.id)).not.toBeNull();
    const pw = await account("avec-mdp");
    await linked(pw);
    expect(await unlinkGoogleIdentity(pw)).toEqual({ ok: true });
    expect(await googleIdentityOf(pw.id)).toBeNull();
    expect(await auditTypes(pw.tenantId)).toContain("identity.unlinked");
    expect(await unlinkGoogleIdentity(pw)).toMatchObject({ ok: false });
  });
  it("une passkey suffit à délier ; et Google lié permet de retirer la dernière passkey", async () => {
    const u = await account("passkey", { password: false });
    await linked(u);
    await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: u.id, credentialId: `cred-${uniq()}`, publicKey: "x", name: "Téléphone" });
    // Google + une passkey, sans mot de passe : délier Google est permis tant que la passkey reste
    const v = await account("passkey2", { password: false });
    await linked(v);
    const [pk] = await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: v.id, credentialId: `cred-${uniq()}`, publicKey: "x", name: "Clé" }).returning();
    expect(await removePasskey(v, pk.id)).toEqual({ ok: true }); // Google reste : retrait de la dernière passkey permis
    expect(await unlinkGoogleIdentity(v)).toMatchObject({ ok: false }); // maintenant Google est le dernier moyen
    expect(await unlinkGoogleIdentity(u)).toEqual({ ok: true });
    // sans Google ni mot de passe, la dernière passkey ne se retire plus
    const [pk2] = await db.select().from(schema.webauthnCredentials).where(eq(schema.webauthnCredentials.userId, u.id));
    expect(await removePasskey(u, pk2.id)).toMatchObject({ ok: false, error: expect.stringContaining("dernier moyen de connexion") });
  });
  it("deux retraits simultanés (Google et passkey) ne laissent jamais le compte sans moyen", async () => {
    const u = await account("course", { password: false });
    await linked(u);
    const [pk] = await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: u.id, credentialId: `cred-${uniq()}`, publicKey: "x", name: "Clé" }).returning();
    const [a, b] = await Promise.all([unlinkGoogleIdentity(u), removePasskey(u, pk.id)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
  });
});

describe("callback : connexion, inscription et refus", () => {
  it("inscription par Google : session ouverte, sans mot de passe vérifié, destination interne", async () => {
    const email = `ins-${uniq()}@gmail.test`;
    expect(await viaGoogle({ email, name: "Ines Google" })).toBe("/");
    const u = await userByEmail(email);
    expect(u.passwordHash).toBeNull();
    const user = (await getUser())!;
    expect(user).toMatchObject({ id: u.id, passwordVerified: false });
    expect(user.idpVerifiedAt).not.toBeNull();
    expect(await auditTypes(u.tenantId)).toEqual(expect.arrayContaining(["account.created", "account.login"]));
    const [s] = await sessionRows(u.id);
    expect(s).toMatchObject({ mfaPending: false, passwordVerifiedAt: null });
  });
  it("reconnexion : même compte, pas de doublon", async () => {
    const who = { email: `re-${uniq()}@gmail.test`, name: "Rémi", sub: `sub-${uniq()}` };
    await viaGoogle(who);
    const first = await userByEmail(who.email);
    jar.clear();
    expect(await viaGoogle(who)).toBe("/");
    expect((await getUser())?.id).toBe(first.id);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, who.email))).toHaveLength(1);
  });
  it("e-mail déjà inscrit : refus avec le message prévu, aucune session, rien de lié", async () => {
    const u = await account("occupé");
    expect(await viaGoogle({ email: u.email, sub: "sub-intrus-3" })).toBe("/connexion?google=email-existant");
    expect(await getUser()).toBeNull();
    expect(await sessionRows(u.id)).toHaveLength(0);
    expect(await googleIdentityOf(u.id)).toBeNull();
  });
  it("e-mail non vérifié chez Google : refus", async () => {
    const email = `nv2-${uniq()}@gmail.test`;
    expect(await viaGoogle({ email, verified: false })).toBe("/connexion?google=non-verifie");
    expect(await userByEmail(email)).toBeUndefined();
    expect(await getUser()).toBeNull();
  });
  it("annulation chez Google : retour sur la connexion, sans détail", async () => {
    expect(await viaGoogle({ email: "x@gmail.test", deny: true })).toBe("/connexion?google=annule");
  });
  it("rejeu du retour, state falsifié, cookie absent : échec", async () => {
    const authorize = await redirectOf(start(req("/api/auth/google/start")));
    const saved = jar.get("ns_oidc")!;
    const back = await atProvider(authorize, { email: `rj-${uniq()}@gmail.test` });
    const url = `${back.pathname}${back.search}`;
    expect(await redirectOf(callback(req(url)))).toBe("/");
    jar.clear();
    expect(await redirectOf(callback(req(url)))).toBe("/connexion?google=echec"); // plus de cookie
    jar.set("ns_oidc", saved); // cookie recopié : déjà consommé côté serveur
    expect(await redirectOf(callback(req(url)))).toBe("/connexion?google=echec");
    // state falsifié
    jar.clear();
    const a2 = await redirectOf(start(req("/api/auth/google/start")));
    const b2 = await atProvider(a2, { email: `rj2-${uniq()}@gmail.test` });
    b2.searchParams.set("state", "falsifie");
    expect(await redirectOf(callback(req(`${b2.pathname}${b2.search}`)))).toBe("/connexion?google=echec");
    expect(await getUser()).toBeNull();
  });
  it("destination `next` : chemin interne uniquement", async () => {
    expect(await viaGoogle({ email: `n1-${uniq()}@gmail.test` }, "?next=%2Fportefeuille")).toBe("/portefeuille");
    jar.clear();
    expect(await viaGoogle({ email: `n2-${uniq()}@gmail.test` }, `?next=${encodeURIComponent("https://evil.example/")}`)).toBe("/");
    jar.clear();
    expect(await viaGoogle({ email: `n3-${uniq()}@gmail.test` }, `?next=${encodeURIComponent("//evil.example")}`)).toBe("/");
  });
  it("indisponible : désactivé, identifiants absents, autre adresse (preview) ; limitation de débit", async () => {
    process.env.OIDC_GOOGLE_ENABLED = "false";
    expect(await redirectOf(start(req("/api/auth/google/start")))).toBe("/connexion?google=indisponible");
    expect(await redirectOf(callback(req("/api/auth/google/callback?code=x&state=y")))).toBe("/connexion?google=indisponible");
    process.env.OIDC_GOOGLE_ENABLED = "true";
    process.env.OIDC_GOOGLE_CLIENT_SECRET = "non-configure";
    expect(await redirectOf(start(req("/api/auth/google/start")))).toBe("/connexion?google=indisponible");
    process.env.OIDC_GOOGLE_CLIENT_SECRET = "fake-client-secret";
    reqHeaders = { ...reqHeaders, host: "nuit-signal.rosyops.io" };
    expect(await redirectOf(start(req("/api/auth/google/start")))).toBe("/connexion?google=indisponible");
    reqHeaders = { ...reqHeaders, host: "localhost:3000", "x-forwarded-for": "198.51.100.250" };
    let last = "";
    for (let i = 0; i < 62; i++) last = await redirectOf(start(req("/api/auth/google/start")));
    expect(last).toBe("/connexion?google=trop-de-tentatives");
  });
  it("démo publique en lecture seule : jamais de Google", async () => {
    process.env.DEMO_READONLY = "true";
    try { expect(await redirectOf(start(req("/api/auth/google/start")))).toBe("/connexion"); } finally { delete process.env.DEMO_READONLY; }
  });
  it("le compte de démonstration lié n'est pas ouvert par Google", async () => {
    const d = await account("démo2");
    const { sub, email } = await linked(d);
    process.env.DEMO_ACCOUNT_ENABLED = "true"; process.env.DEMO_ACCOUNT_EMAIL = d.email;
    try { expect(await viaGoogle({ email, sub })).toBe("/connexion?google=echec"); expect(await getUser()).toBeNull(); }
    finally { delete process.env.DEMO_ACCOUNT_ENABLED; delete process.env.DEMO_ACCOUNT_EMAIL; }
  });
});

describe("double authentification après Google", () => {
  async function withTotp(label: string) {
    const u = await account(label, { password: false });
    const who = await linked(u);
    await startEnrollment(u.id);
    const [f] = await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id));
    const { decryptSecret } = await import("@/lib/secret");
    const secret = decryptSecret(f.secretEnc);
    const sid = (await (async () => { await createSession(u.id, { idpVerified: true }); return (await sessionRows(u.id))[0].id; })());
    const codes = await confirmEnrollment({ ...u }, sid, totpAt(secret, Date.now()));
    expect(codes).not.toBeNull();
    await db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
    jar.clear();
    return { u, who, secret };
  }
  it("session en attente : aucun accès avant le second facteur, pas de jeton « Rester connecté »", async () => {
    const { u, who } = await withTotp("mfa");
    expect(await viaGoogle({ email: who.email, sub: who.sub }, "?remember=1")).toBe("/connexion/verification?memoriser=1");
    expect(await getUser()).toBeNull();
    expect((await getPendingMfaUser())?.id).toBe(u.id);
    const [s] = await sessionRows(u.id);
    expect(s).toMatchObject({ mfaPending: true, passwordVerifiedAt: null });
    expect(s.idpVerifiedAt).not.toBeNull();
    expect(jar.has("ns_remember")).toBe(false);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(0);
    expect(await auditTypes(u.tenantId)).not.toContain("account.login"); // la connexion s'écrit après le second facteur
  });
  it("sans la case : adresse de vérification sans « memoriser »", async () => {
    const { who } = await withTotp("mfa2");
    expect(await viaGoogle({ email: who.email, sub: who.sub })).toBe("/connexion/verification");
  });
});

describe("délai de grâce d'une suppression de compte", () => {
  async function pending(u: { id: string; tenantId: string }, purgeAt: Date) {
    await db.insert(schema.accountDeletions).values({ id: newId("del"), tenantId: u.tenantId, userId: u.id, purgeAt, cancelTokenHash: uniq() + uniq() });
  }
  it("délai de grâce : confirmation exigée, puis connexion qui annule la suppression", async () => {
    const u = await account("grâce", { password: false });
    const who = await linked(u);
    await pending(u, new Date(Date.now() + 20 * 86_400_000));
    const r = await viaGoogle({ email: who.email, sub: who.sub });
    expect(r).toMatch(/^\/connexion\?google=suppression&date=\d{4}-\d{2}-\d{2}$/);
    expect(await getUser()).toBeNull();
    jar.clear();
    expect(await viaGoogle({ email: who.email, sub: who.sub }, "?cancel_deletion=1")).toBe("/?suppression=annulee");
    expect((await getUser())?.id).toBe(u.id);
    expect(await auditTypes(u.tenantId)).toContain("account.deletion_cancelled");
  });
  it("échéance passée : connexion refusée", async () => {
    const u = await account("échue", { password: false });
    const who = await linked(u);
    await pending(u, new Date(Date.now() - 60_000));
    expect(await viaGoogle({ email: who.email, sub: who.sub }, "?cancel_deletion=1")).toBe("/connexion?google=suppression-due");
    expect(await getUser()).toBeNull();
  });
});

describe("liaison depuis Sécurité (actions) et confirmation d'identité", () => {
  const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
  async function login(u: { id: string }, o: Parameters<typeof createSession>[1] = { passwordVerified: true }) { await createSession(u.id, o); }

  it("liaison : mot de passe exigé, puis Google, puis callback ; l'e-mail du compte n'est jamais déduit", async () => {
    const u = await account("lier");
    await login(u);
    expect(await startGoogleLinkAction({}, fd({ password: "faux" }))).toMatchObject({ error: "Mot de passe incorrect." });
    expect(await startGoogleLinkAction({}, fd({}))).toMatchObject({ error: expect.stringContaining("saisissez votre mot de passe") });
    const authorize = await redirectOf(startGoogleLinkAction({}, fd({ password: PASSWORD })));
    expect(authorize.startsWith(fake.url)).toBe(true);
    expect(new URL(authorize).searchParams.get("prompt")).toBe("select_account");
    // Google d'une autre adresse que celle du compte : liaison permise, pour ce compte seulement
    const back = await atProvider(authorize, { email: `perso-${uniq()}@gmail.test`, sub: "sub-lier" });
    expect(await redirectOf(callback(req(`${back.pathname}${back.search}`)))).toBe("/parametres/compte?google=lie#securite");
    expect((await googleIdentityOf(u.id))?.subject).toBe("sub-lier");
    expect(await auditTypes(u.tenantId)).toContain("identity.linked");
    // l'adresse Google n'est écrite ni dans le résumé ni dans la charge de l'audit : le fournisseur seulement
    const audits = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, u.tenantId));
    for (const a of audits.filter((x) => x.type === "identity.linked")) { expect(JSON.stringify([a.summary, a.payload])).not.toContain("gmail.test"); expect(a.payload).toMatchObject({ fournisseur: "google" }); }
    // déjà lié : refus propre
    expect(await startGoogleLinkAction({}, fd({ password: PASSWORD }))).toMatchObject({ error: expect.stringContaining("déjà lié") });
  });
  it("le retour de liaison exige la même session : une autre personne ne lie rien", async () => {
    const a = await account("la"), b = await account("lb");
    await login(a);
    const authorize = await redirectOf(startGoogleLinkAction({}, fd({ password: PASSWORD })));
    const back = await atProvider(authorize, { email: "x@gmail.test", sub: "sub-vol" });
    jar.delete("ns_session"); await login(b);
    expect(await redirectOf(callback(req(`${back.pathname}${back.search}`)))).toBe("/connexion");
    expect(await googleIdentityOf(a.id)).toBeNull();
    expect(await googleIdentityOf(b.id)).toBeNull();
  });
  it("la liaison de la démo est refusée avant l'aller chez Google", async () => {
    const d = await account("démo3");
    await login(d);
    process.env.DEMO_ACCOUNT_ENABLED = "true"; process.env.DEMO_ACCOUNT_EMAIL = d.email;
    try { expect(await startGoogleLinkAction({}, fd({ password: PASSWORD }))).toMatchObject({ error: expect.stringContaining("démonstration") }); }
    finally { delete process.env.DEMO_ACCOUNT_ENABLED; delete process.env.DEMO_ACCOUNT_EMAIL; }
  });
  it("déliaison par l'action : mot de passe exigé, refus du dernier moyen", async () => {
    const u = await account("délier");
    await linked(u);
    await login(u);
    expect(await unlinkGoogleAction({}, fd({ password: "faux" }))).toMatchObject({ error: "Mot de passe incorrect." });
    expect(await unlinkGoogleAction({}, fd({ password: PASSWORD }))).toMatchObject({ ok: expect.any(String) });
    const un = (await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, u.tenantId))).filter((a) => a.type === "identity.unlinked");
    expect(un).toHaveLength(1);
    expect(JSON.stringify([un[0].summary, un[0].payload])).not.toContain("@");
    const s = await account("solo2", { password: false });
    await linked(s);
    jar.clear(); await login(s, { idpVerified: true });
    expect(await unlinkGoogleAction({}, fd({}))).toMatchObject({ error: expect.stringContaining("dernier moyen de connexion") });
  });

  describe("réauth d'un compte sans mot de passe", () => {
    async function current(u: { id: string }, o: Parameters<typeof createSession>[1]) { jar.clear(); await createSession(u.id, o); return (await getUser())!; }
    it("sans second facteur : une confirmation Google récente est exigée", async () => {
      const u = await account("sans", { password: false });
      await linked(u);
      const old = await current(u, { idpVerified: true });
      expect(await verifyPasswordNow(old, "", "exporter vos données")).toBeNull(); // connexion Google toute fraîche
      expect(await confirmPasswordIfNeeded(old, fd({}))).toBeNull();
      await db.update(schema.sessions).set({ idpVerifiedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(schema.sessions.id, old.sessionId));
      const stale = (await getUser())!;
      expect(await verifyPasswordNow(stale, "n'importe quoi", "exporter vos données")).toMatchObject({ field: "google", error: expect.stringContaining("Confirmer avec Google") });
      expect(await confirmPasswordIfNeeded(stale, fd({}))).toMatchObject({ google: true });
      // session rétablie (aucune confirmation) : pareil
      const restored = await current(u, {});
      expect(await verifyPasswordNow(restored, "", "supprimer votre compte")).toMatchObject({ field: "google" });
    });
    it("avec un second facteur : c'est lui qui confirme, sans mot de passe ni Google", async () => {
      const u = await account("avec", { password: false });
      await linked(u);
      await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: u.id, credentialId: `cred-${uniq()}`, publicKey: "x", name: "Clé" });
      const s = await current(u, {});
      expect(await verifyPasswordNow(s, "", "exporter vos données")).toBeNull();
      expect(await confirmPasswordIfNeeded(s, fd({}))).toMatchObject({ mfa: true });
      expect(await confirmPasswordIfNeeded(s, fd({}))).not.toMatchObject({ google: true });
    });
    it("compte avec mot de passe ouvert par Google : le mot de passe est redemandé pour les actions sensibles", async () => {
      const u = await account("mdp-google");
      await linked(u);
      const s = await current(u, { idpVerified: true });
      expect(s.passwordVerified).toBe(false);
      expect(await confirmPasswordIfNeeded(s, fd({}))).toMatchObject({ reauth: true });
      expect(await confirmPasswordIfNeeded(s, fd({ confirmPassword: PASSWORD }))).toBeNull();
    });
    it("« Confirmer avec Google » : prompt=select_account, bon compte Google exigé, session marquée", async () => {
      const u = await account("reauth", { password: false });
      const who = await linked(u);
      await current(u, {});
      const authorize = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
      const url = new URL(authorize);
      expect(url.searchParams.get("prompt")).toBe("select_account");
      expect(url.searchParams.get("max_age")).toBe("0");
      expect(url.searchParams.get("login_hint")).toBe(who.email);
      // mauvais compte Google : refus, session non marquée
      const wrong = await atProvider(authorize, { email: who.email, sub: "sub-autre" });
      expect(await redirectOf(callback(req(`${wrong.pathname}${wrong.search}`)))).toBe("/parametres/compte?google=autre-compte#securite");
      expect((await sessionRows(u.id))[0].idpVerifiedAt).toBeNull();
      const a2 = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
      const good = await atProvider(a2, { email: who.email, sub: who.sub });
      expect(await redirectOf(callback(req(`${good.pathname}${good.search}`)))).toBe("/parametres/compte#securite");
      const fresh = (await getUser())!;
      expect(fresh.idpVerifiedAt).not.toBeNull();
      expect(await verifyPasswordNow(fresh, "", "exporter vos données")).toBeNull();
    });
    it("un membre bloqué par MFA_REQUIRED_ROLES (aucun second facteur) peut confirmer avec Google, de bout en bout", async () => {
      process.env.MFA_REQUIRED_ROLES = "ANALYST";
      try {
        const u = await account("gate-reauth", { password: false });
        await db.update(schema.users).set({ role: "ANALYST" }).where(eq(schema.users.id, u.id));
        const who = await linked(u);
        await current(u, {});
        expect(await getUser()).toBeNull(); // bloqué par la garde MFA
        const authorize = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
        expect(authorize).not.toBe("/connexion");
        const good = await atProvider(authorize, { email: who.email, sub: who.sub });
        expect(await redirectOf(callback(req(`${good.pathname}${good.search}`)))).toBe("/parametres/compte#securite");
        expect((await sessionRows(u.id))[0].idpVerifiedAt).not.toBeNull();
      } finally { delete process.env.MFA_REQUIRED_ROLES; }
    });
    it("sans auth_time (Google ne l'envoie pas toujours) : acceptée si c'est le compte lié", async () => {
      const u = await account("sans-auth-time", { password: false });
      const who = await linked(u);
      await current(u, {});
      fake.omitAuthTime(true);
      try {
        const a = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
        const back = await atProvider(a, { email: who.email, sub: who.sub });
        expect(await redirectOf(callback(req(`${back.pathname}${back.search}`)))).toBe("/parametres/compte#securite");
        expect((await getUser())!.idpVerifiedAt).not.toBeNull();
        // même sans auth_time, un autre compte Google reste refusé
        const a2 = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
        const wrong = await atProvider(a2, { email: who.email, sub: "sub-intrus" });
        expect(await redirectOf(callback(req(`${wrong.pathname}${wrong.search}`)))).toBe("/parametres/compte?google=autre-compte#securite");
      } finally { fake.omitAuthTime(false); }
    });
    it("auth_time présent mais ancien (plus de 5 minutes) : refusé", async () => {
      const u = await account("auth-time-ancien", { password: false });
      const who = await linked(u);
      await current(u, {});
      const a = await redirectOf(start(req("/api/auth/google/start?mode=reauth&next=%2Fparametres%2Fcompte%23securite")));
      const back = await atProvider(a, { email: who.email, sub: who.sub });
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
      try { expect(await redirectOf(callback(req(`${back.pathname}${back.search}`)))).toBe("/parametres/compte?google=echec#securite"); } finally { vi.useRealTimers(); }
      expect((await getUser())!.idpVerifiedAt).toBeNull();
    });
    it("compte sans mot de passe avec second facteur : le code est exigé à chaque fois, même session fraîche", async () => {
      const u = await account("toujours", { password: false });
      await linked(u);
      await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: u.id, credentialId: `cred-${uniq()}`, publicKey: "x", name: "Clé" });
      const s = await current(u, {});
      await db.update(schema.sessions).set({ mfaVerifiedAt: new Date() }).where(eq(schema.sessions.id, s.sessionId));
      const fresh = (await getUser())!;
      expect(await verifySecondFactorNow(fresh, "")).toMatchObject({ field: "mfaCode" });
      expect(await verifySecondFactorNow(fresh, "123456")).toMatchObject({ field: "mfaCode" });
      // un compte avec mot de passe, même session fraîche mais sans MFA : rien à fournir
      const p = await account("avec-mdp");
      const ps = await current(p, { passwordVerified: true });
      expect(await verifySecondFactorNow(ps, "")).toBeNull();
    });
    it("la confirmation exige d'être connecté et d'avoir un Google lié", async () => {
      expect(await redirectOf(start(req("/api/auth/google/start?mode=reauth")))).toBe("/connexion");
      const u = await account("sans-lien", { password: false });
      await current(u, {});
      expect(await redirectOf(start(req("/api/auth/google/start?mode=reauth")))).toBe("/connexion");
    });
  });
});
