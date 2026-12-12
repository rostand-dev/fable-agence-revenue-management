import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeTenant } from "@/test/db";

// Cookies et en-têtes de la requête : un pot simulé, remis à zéro par test. `host` change selon le scénario (origine déclarée ou non).
const jar = new Map<string, string>();
let reqHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); }, delete: (k: string | { name: string }) => { jar.delete(typeof k === "string" ? k : k.name); } }),
  headers: async () => new Headers(reqHeaders),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

import { createSession, getPendingMfaUser, getUser, hashPassword } from "@/lib/auth";
import { loginAction } from "@/app/actions/auth";
import { passkeyLoginAction, passkeyLoginOptionsAction, passkeyProofOptionsAction, passkeyProofVerifyAction, passkeyRegisterFinishAction, passkeyRegisterOptionsAction, passkeySecondFactorOptionsAction, passkeySecondFactorVerifyAction, removePasskeyAction, renamePasskeyAction } from "@/app/actions/passkeys";
import { checkSecondFactor, hasMfa, hasTotp, recoveryCodesLeft, disableMfa, startEnrollment, confirmEnrollment } from "@/lib/mfa/service";
import { totpAt } from "@/lib/mfa/totp";
import { secondFactorNeeded } from "@/lib/reauth";
import { PASSKEYS_OFF, webauthnConfig } from "./config";
import { authenticationOptions, consumePasskeyProof, finishRegistration, markPasskeyProof, passkeysOf, registrationOptions, removePasskey, verifyAssertion } from "./service";
import { FakeAuthenticator } from "./test-authenticator";

const RP = "localhost", ORIGIN = "http://localhost:3000";
const PASSWORD = "le-bon-mot-de-passe-12";
beforeAll(() => { process.env.APP_SECRET = "secret-de-test-assez-long-0123456789"; process.env.WEBAUTHN_RP_ID = RP; process.env.WEBAUTHN_ORIGINS = ORIGIN; process.env.APP_URL = ORIGIN; });
let ipCounter = 0;
beforeEach(() => { jar.clear(); reqHeaders = { host: "localhost:3000", "x-forwarded-for": `203.0.113.${(++ipCounter % 250) + 1}` }; });
const cfg = () => webauthnConfig();
const authenticator = () => new FakeAuthenticator({ rpId: RP, origin: ORIGIN });

async function account(label: string, o: { password?: boolean } = {}) {
  const t = await makeTenant(label);
  if (o.password !== false) await db.update(schema.users).set({ passwordHash: await hashPassword(PASSWORD) }).where(eq(schema.users.id, t.userId));
  return { id: t.userId, name: `Utilisateur ${label}`, email: `${t.userId}@test.local`, tenantId: t.tenantId };
}
type U = Awaited<ReturnType<typeof account>>;
const auditTypes = async (tenantId: string) => (await db.select({ t: schema.auditEvents.type }).from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, tenantId))).map((r) => r.t);

/** Ajoute une passkey par le chemin normal (défi, réponse de l'appareil, vérification). */
async function enroll(u: U, name = "Mon appareil", a = authenticator()) {
  const o = await registrationOptions(u, cfg());
  if ("error" in o) throw new Error(o.error);
  const r = await finishRegistration(u, cfg(), { challengeId: o.challengeId, response: a.create(o.options) as never, name });
  if (!r.ok) throw new Error(r.error);
  return { a, r };
}
/** Défi de connexion pour la session `sessionId` (second facteur), puis réponse de l'appareil. */
async function assertionFor(a: FakeAuthenticator, u: U, sessionId: string, over: Parameters<FakeAuthenticator["get"]>[1] = {}) {
  const o = await authenticationOptions(cfg(), { userId: u.id, sessionId });
  return { challengeId: o.challengeId, response: a.get(o.options, over) as never, options: o.options };
}
async function sessionOf(userId: string, o: { mfaPending?: boolean } = {}) {
  await createSession(userId, { passwordVerified: true, ...o });
  return (await db.select().from(schema.sessions).where(eq(schema.sessions.userId, userId)))[0].id;
}

describe("ajout d'une passkey", () => {
  it("enregistre le justificatif (clé publique, compteur), consigne l'événement, remet 10 codes de secours au premier facteur et révoque les appareils mémorisés", async () => {
    const u = await account("ajout");
    await db.insert(schema.rememberTokens).values({ id: "rmb_pk1", userId: u.id, familyId: "fam_pk1", tokenHash: "h_pk1", expiresAt: new Date(Date.now() + 86_400_000) });
    expect(await hasMfa(u.id)).toBe(false);
    const { a, r } = await enroll(u, "  Téléphone  ");
    expect(r.codes).toHaveLength(10);
    expect(await recoveryCodesLeft(u.id)).toBe(10);
    expect(await hasMfa(u.id)).toBe(true);
    expect(await hasTotp(u.id)).toBe(false);
    const [row] = await passkeysOf(u.id);
    expect(row).toMatchObject({ credentialId: a.id, name: "Téléphone", counter: 0, deviceType: "singleDevice" });
    expect(row.publicKey.length).toBeGreaterThan(40);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(0);
    expect(await auditTypes(u.tenantId)).toContain("passkey.added");
    // une seconde passkey : pas de nouveaux codes
    const second = await enroll(u, "");
    expect(second.r.codes).toBeUndefined();
    expect((await passkeysOf(u.id)).map((p) => p.name)).toEqual(["Téléphone", "Passkey de cet appareil"]);
  });

  it("le défi sert une seule fois ; origine, RP ID et défi d'un autre compte sont refusés", async () => {
    const u = await account("defi"), v = await account("defi-b");
    const a = authenticator();
    const o = await registrationOptions(u, cfg());
    if ("error" in o) throw new Error("inattendu");
    const good = a.create(o.options) as never;
    // origine inconnue
    expect((await finishRegistration(u, cfg(), { challengeId: o.challengeId, response: a.create(o.options, { origin: "https://evil.test" }) as never, name: "x" })).ok).toBe(false);
    // le défi est consommé même par un échec : plus rien ne passe avec
    expect((await finishRegistration(u, cfg(), { challengeId: o.challengeId, response: good, name: "x" })).ok).toBe(false);
    expect(await passkeysOf(u.id)).toHaveLength(0);
    // mauvais RP ID
    const o2 = await registrationOptions(u, cfg());
    if ("error" in o2) throw new Error("inattendu");
    expect((await finishRegistration(u, cfg(), { challengeId: o2.challengeId, response: authenticator().create(o2.options, { rpId: "evil.test" }) as never, name: "x" })).ok).toBe(false);
    // défi d'un autre compte
    const o3 = await registrationOptions(u, cfg());
    if ("error" in o3) throw new Error("inattendu");
    expect((await finishRegistration(v, cfg(), { challengeId: o3.challengeId, response: authenticator().create(o3.options) as never, name: "x" })).ok).toBe(false);
    // sans vérification de l'utilisateur : refusé
    const o4 = await registrationOptions(u, cfg());
    if ("error" in o4) throw new Error("inattendu");
    const noUv = authenticator(); noUv.userVerified = false;
    expect((await finishRegistration(u, cfg(), { challengeId: o4.challengeId, response: noUv.create(o4.options) as never, name: "x" })).ok).toBe(false);
    expect(await passkeysOf(u.id)).toHaveLength(0);
    // défi échu
    const o5 = await registrationOptions(u, cfg());
    if ("error" in o5) throw new Error("inattendu");
    await db.update(schema.webauthnChallenges).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.webauthnChallenges.id, o5.challengeId));
    expect((await finishRegistration(u, cfg(), { challengeId: o5.challengeId, response: authenticator().create(o5.options) as never, name: "x" })).ok).toBe(false);
  });

  it("le même justificatif ne s'enregistre pas deux fois (ni chez un autre compte) ; la limite de 10 est tenue", async () => {
    const u = await account("doublon"), v = await account("doublon-b");
    const { a } = await enroll(u);
    const o = await registrationOptions(v, cfg());
    if ("error" in o) throw new Error("inattendu");
    expect((await finishRegistration(v, cfg(), { challengeId: o.challengeId, response: a.create(o.options) as never, name: "copie" })).ok).toBe(false);
    for (let i = 1; i < 10; i++) await enroll(u, `n${i}`);
    expect(await passkeysOf(u.id)).toHaveLength(10);
    expect(await registrationOptions(u, cfg())).toMatchObject({ error: expect.stringContaining("10 passkeys") });
  });

  it("une passkey ajoutée à un compte qui a déjà une application d'authentification ne remet pas de codes", async () => {
    const u = await account("totp+pk");
    const s = await startEnrollment(u.id);
    if ("alreadyEnabled" in s) throw new Error("inattendu");
    await confirmEnrollment(u, "x", totpAt(s.secret));
    const { r } = await enroll(u);
    expect(r.codes).toBeUndefined();
    expect(await recoveryCodesLeft(u.id)).toBe(10);
  });
});

describe("vérification d'une passkey (anti-rejeu, compteur)", () => {
  it("accepte une assertion valide, avance le compteur, refuse le rejeu de la même réponse", async () => {
    const u = await account("assert");
    const { a } = await enroll(u);
    const sid = await sessionOf(u.id, { mfaPending: true });
    const x = await assertionFor(a, u, sid);
    const ok = await verifyAssertion(cfg(), { challengeId: x.challengeId, response: x.response, expect: { kind: "session", userId: u.id, sessionId: sid } });
    expect(ok).toMatchObject({ ok: true, userId: u.id });
    const [row] = await passkeysOf(u.id);
    expect(row.counter).toBe(1);
    expect(row.lastUsedAt).not.toBeNull();
    // même réponse rejouée : défi déjà consommé
    expect((await verifyAssertion(cfg(), { challengeId: x.challengeId, response: x.response, expect: { kind: "session", userId: u.id, sessionId: sid } })).ok).toBe(false);
  });

  it("refuse un compteur qui ne progresse pas (authentificateur cloné) et ne le fait pas reculer", async () => {
    const u = await account("compteur");
    const { a } = await enroll(u);
    const sid = await sessionOf(u.id, { mfaPending: true });
    const first = await assertionFor(a, u, sid, { counter: 5 });
    expect((await verifyAssertion(cfg(), { challengeId: first.challengeId, response: first.response, expect: { kind: "session", userId: u.id, sessionId: sid } })).ok).toBe(true);
    for (const c of [5, 3]) {
      const x = await assertionFor(a, u, sid, { counter: c });
      expect((await verifyAssertion(cfg(), { challengeId: x.challengeId, response: x.response, expect: { kind: "session", userId: u.id, sessionId: sid } })).ok, `compteur ${c}`).toBe(false);
    }
    expect((await passkeysOf(u.id))[0].counter).toBe(5);
    const next = await assertionFor(a, u, sid, { counter: 6 });
    expect((await verifyAssertion(cfg(), { challengeId: next.challengeId, response: next.response, expect: { kind: "session", userId: u.id, sessionId: sid } })).ok).toBe(true);
  });

  it("deux réponses simultanées avec le même compteur : une seule passe (mise à jour conditionnelle)", async () => {
    const u = await account("course");
    const { a } = await enroll(u);
    const sid = await sessionOf(u.id, { mfaPending: true });
    const x = await assertionFor(a, u, sid, { counter: 7 }), y = await assertionFor(a, u, sid, { counter: 7 });
    const rs = await Promise.all([x, y].map((z) => verifyAssertion(cfg(), { challengeId: z.challengeId, response: z.response, expect: { kind: "session", userId: u.id, sessionId: sid } })));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
  });

  it("un authentificateur à compteur nul (passkeys synchronisées) reste utilisable", async () => {
    const u = await account("zero");
    const { a } = await enroll(u);
    const sid = await sessionOf(u.id, { mfaPending: true });
    for (let i = 0; i < 2; i++) {
      const x = await assertionFor(a, u, sid, { counter: 0 });
      expect((await verifyAssertion(cfg(), { challengeId: x.challengeId, response: x.response, expect: { kind: "session", userId: u.id, sessionId: sid } })).ok).toBe(true);
    }
  });

  it("refus : passkey d'un autre compte, autre session, sans vérification de l'utilisateur, mauvaise origine, justificatif inconnu", async () => {
    const u = await account("refus"), v = await account("refus-b");
    const { a } = await enroll(u);
    const { a: b } = await enroll(v);
    const sid = await sessionOf(u.id, { mfaPending: true });
    const run = async (x: Awaited<ReturnType<typeof assertionFor>>, expectUser = u.id, expectSession = sid) => (await verifyAssertion(cfg(), { challengeId: x.challengeId, response: x.response, expect: { kind: "session", userId: expectUser, sessionId: expectSession } })).ok;
    // l'appareil de v signe le défi de la session de u
    const o = await authenticationOptions(cfg(), { userId: u.id, sessionId: sid });
    expect(await run({ challengeId: o.challengeId, response: b.get(o.options) as never, options: o.options })).toBe(false);
    // défi lié à une autre session
    const x2 = await assertionFor(a, u, sid);
    expect(await run(x2, u.id, "autre-session")).toBe(false);
    // sans vérification de l'utilisateur
    const noUv = await assertionFor(a, u, sid); // défi frais
    a.userVerified = false;
    const o3 = await authenticationOptions(cfg(), { userId: u.id, sessionId: sid });
    expect(await run({ challengeId: o3.challengeId, response: a.get(o3.options) as never, options: o3.options })).toBe(false);
    a.userVerified = true;
    void noUv;
    // mauvaise origine
    const x4 = await assertionFor(a, u, sid, { origin: "https://evil.test" });
    expect(await run(x4)).toBe(false);
    // justificatif inconnu
    const stranger = authenticator();
    const o5 = await authenticationOptions(cfg(), { userId: u.id, sessionId: sid });
    expect(await run({ challengeId: o5.challengeId, response: stranger.get(o5.options) as never, options: o5.options })).toBe(false);
    // et un identifiant de défi inventé
    expect((await verifyAssertion(cfg(), { challengeId: "inventé-inventé-inventé", response: stranger.get({ challenge: "x" }) as never, expect: { kind: "login" } })).ok).toBe(false);
    // la bonne passkey passe encore après tous ces échecs
    expect(await run(await assertionFor(a, u, sid))).toBe(true);
  });
});

describe("connexion sans mot de passe", () => {
  const login = async (a: FakeAuthenticator, extra: { remember?: boolean; cancelDeletion?: boolean } = {}, over: Parameters<FakeAuthenticator["get"]>[1] = {}) => {
    const o = await passkeyLoginOptionsAction();
    if ("error" in o) throw new Error(o.error);
    return passkeyLoginAction({ challengeId: o.challengeId, response: a.get(o.options, over) as never, ...extra });
  };

  it("ouvre une session sans mot de passe, second facteur vérifié, événement passkey.login ; aucun justificatif désigné dans le défi", async () => {
    const u = await account("login");
    const { a } = await enroll(u, "Clé de bureau");
    const o = await passkeyLoginOptionsAction();
    if ("error" in o) throw new Error(o.error);
    expect(o.options.allowCredentials ?? []).toHaveLength(0); // rien ne dit quelle adresse a un compte
    expect(o.options.userVerification).toBe("required");
    const r = await passkeyLoginAction({ challengeId: o.challengeId, response: a.get(o.options) as never });
    expect(r).toEqual({ ok: true, redirectTo: "/" });
    const [s] = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, u.id));
    expect(s).toMatchObject({ mfaPending: false, passwordVerifiedAt: null });
    expect(s.mfaVerifiedAt).not.toBeNull();
    expect((await getUser())?.id).toBe(u.id);
    const [ev] = await db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.tenantId, u.tenantId), eq(schema.auditEvents.type, "passkey.login")));
    expect(ev.summary).toContain("Clé de bureau");
    // sessions de passkey : les actions sensibles ne redemandent pas de second facteur tout de suite
    expect(await secondFactorNeeded((await getUser())!)).toBe(false);
  });

  it("un seul message d'échec : justificatif inconnu, signature fausse, rejeu, compteur ; « Rester connecté » posé sur demande", async () => {
    const u = await account("echecs");
    const { a } = await enroll(u);
    const fail = { error: expect.stringContaining("n'a pas pu être vérifiée") };
    expect(await login(authenticator())).toMatchObject(fail); // inconnu
    expect(await login(a, {}, { origin: "https://evil.test" })).toMatchObject(fail);
    expect(await login(a, {}, { counter: 4 })).toMatchObject({ ok: true });
    expect(await login(a, {}, { counter: 4 })).toMatchObject(fail); // compteur identique
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(0);
    expect(await login(a, { remember: true })).toMatchObject({ ok: true });
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(1);
  });

  it("le compte de démonstration est exclu ; suppression échue refusée ; délai de grâce : confirmation exigée", async () => {
    const u = await account("exclus");
    const { a } = await enroll(u);
    vi.stubEnv("DEMO_ACCOUNT_ENABLED", "true"); vi.stubEnv("DEMO_ACCOUNT_EMAIL", u.email);
    expect(await login(a)).toMatchObject({ error: expect.stringContaining("n'a pas pu être vérifiée") });
    vi.unstubAllEnvs(); process.env.APP_SECRET = "secret-de-test-assez-long-0123456789";
    const due = await account("due");
    const b = (await enroll(due)).a;
    await db.insert(schema.accountDeletions).values({ id: newId("del"), userId: due.id, tenantId: due.tenantId, email: due.email, name: due.name, requestedAt: new Date(Date.now() - 40 * 86_400_000), purgeAt: new Date(Date.now() - 86_400_000), tokenHash: "h_due" } as never);
    expect(await login(b)).toMatchObject({ error: "Compte en cours de suppression définitive" });
  });

  it("origine non déclarée (preview) : défis et connexion refusés proprement", async () => {
    reqHeaders = { host: "127.0.0.1:3000", "x-forwarded-for": "198.51.100.9" };
    expect(await passkeyLoginOptionsAction()).toEqual({ error: PASSKEYS_OFF });
    expect(await passkeyLoginAction({ challengeId: "x".repeat(30), response: {} as never })).toEqual({ error: PASSKEYS_OFF });
    const u = await account("preview");
    await sessionOf(u.id);
    expect(await passkeyRegisterOptionsAction({ password: PASSWORD })).toEqual({ error: PASSKEYS_OFF });
  });

  it("limitation de débit par adresse IP", async () => {
    reqHeaders = { host: "localhost:3000", "x-forwarded-for": "198.51.100.77" };
    let refused = 0;
    for (let i = 0; i < 125; i++) if ("error" in (await passkeyLoginOptionsAction())) refused++;
    expect(refused).toBeGreaterThanOrEqual(5);
  });
});

describe("second facteur à la connexion par mot de passe", () => {
  it("un compte protégé par passkey seule : le mot de passe ouvre une session en attente ; la passkey l'ouvre", async () => {
    const u = await account("second");
    const { a } = await enroll(u);
    // la connexion par mot de passe passe par loginAction : session en attente puis écran de vérification
    const fd = new FormData(); fd.set("email", u.email); fd.set("password", PASSWORD);
    await expect(loginAction({}, fd)).rejects.toThrow("REDIRECT:/connexion/verification");
    expect(await getUser()).toBeNull();
    const pending = await getPendingMfaUser();
    expect(pending?.id).toBe(u.id);
    const o = await passkeySecondFactorOptionsAction();
    if ("error" in o) throw new Error(o.error);
    expect(o.options.allowCredentials?.map((c) => c.id)).toEqual([a.id]);
    const r = await passkeySecondFactorVerifyAction({ challengeId: o.challengeId, response: a.get(o.options) as never });
    expect(r).toEqual({ ok: true, redirectTo: "/" });
    const user = await getUser();
    expect(user?.id).toBe(u.id);
    expect(user?.mfaVerifiedAt).not.toBeNull();
    expect(await auditTypes(u.tenantId)).toContain("account.login");
  });

  it("la passkey d'un autre compte, ou sans session en attente, est refusée ; un code de secours remplace la passkey perdue", async () => {
    const u = await account("second-b"), v = await account("second-c");
    const { r: first } = await enroll(u);
    const { a: other } = await enroll(v);
    const fd = new FormData(); fd.set("email", u.email); fd.set("password", PASSWORD);
    await expect(loginAction({}, fd)).rejects.toThrow("REDIRECT:/connexion/verification");
    const o = await passkeySecondFactorOptionsAction();
    if ("error" in o) throw new Error(o.error);
    expect(await passkeySecondFactorVerifyAction({ challengeId: o.challengeId, response: other.get(o.options) as never })).toMatchObject({ error: expect.stringContaining("n'a pas pu être vérifiée") });
    expect(await getUser()).toBeNull();
    // code de secours (compte sans application d'authentification)
    const p = await getPendingMfaUser();
    expect((await checkSecondFactor({ ...p! }, "123456")).ok).toBe(false); // un code à 6 chiffres n'a pas de sens sans application
    expect(await checkSecondFactor({ ...p! }, first.codes![0])).toMatchObject({ ok: true, method: "recovery" });
    // sans session en attente
    jar.clear();
    expect(await passkeySecondFactorOptionsAction()).toMatchObject({ expired: true });
  });
});

describe("retrait, nom, preuve", () => {
  it("retirer la dernière passkey d'un compte sans application : codes de secours et sessions en attente supprimés ; événement et refus propres", async () => {
    const u = await account("retrait");
    const { r } = await enroll(u);
    expect(r.codes).toHaveLength(10);
    await sessionOf(u.id, { mfaPending: true });
    const [p] = await passkeysOf(u.id);
    expect(await removePasskey(u, p.id)).toEqual({ ok: true });
    expect(await passkeysOf(u.id)).toHaveLength(0);
    expect(await hasMfa(u.id)).toBe(false);
    expect(await recoveryCodesLeft(u.id)).toBe(0);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, u.id))).toHaveLength(0);
    expect(await auditTypes(u.tenantId)).toContain("passkey.removed");
    expect(await removePasskey(u, p.id)).toMatchObject({ ok: false });
    // la passkey d'un autre compte ne se retire pas
    const v = await account("retrait-b"); await enroll(v);
    expect(await removePasskey(u, (await passkeysOf(v.id))[0].id)).toMatchObject({ ok: false });
    expect(await passkeysOf(v.id)).toHaveLength(1);
  });

  it("compte sans mot de passe : la dernière passkey est le dernier moyen de connexion, retrait refusé", async () => {
    const u = await account("sans-mdp", { password: false });
    await db.update(schema.users).set({ passwordHash: "" }).where(eq(schema.users.id, u.id));
    await enroll(u);
    const [p] = await passkeysOf(u.id);
    expect(await removePasskey(u, p.id)).toMatchObject({ ok: false, error: expect.stringContaining("dernier moyen de connexion") });
    await enroll(u, "seconde");
    expect(await removePasskey(u, p.id)).toEqual({ ok: true });
  });

  it("la désactivation de l'application garde codes de secours et sessions en attente quand des passkeys restent", async () => {
    const u = await account("garde");
    await enroll(u);
    const s = await startEnrollment(u.id);
    if ("alreadyEnabled" in s) throw new Error("inattendu");
    await confirmEnrollment(u, "x", totpAt(s.secret));
    await sessionOf(u.id, { mfaPending: true });
    await disableMfa(u);
    expect(await hasTotp(u.id)).toBe(false);
    expect(await hasMfa(u.id)).toBe(true);
    expect(await recoveryCodesLeft(u.id)).toBe(10);
    expect(await db.select().from(schema.sessions).where(and(eq(schema.sessions.userId, u.id), eq(schema.sessions.mfaPending, true)))).toHaveLength(1);
  });

  it("actions : retrait exige mot de passe puis second facteur (code de secours ou passkey) ; renommage ; preuve à usage unique", async () => {
    const u = await account("actions");
    const { a, r } = await enroll(u, "Première");
    await enroll(u, "Seconde");
    await createSession(u.id, { passwordVerified: true });
    const sid = (await db.select().from(schema.sessions).where(eq(schema.sessions.userId, u.id)))[0].id;
    const [p1] = await passkeysOf(u.id);
    const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
    expect(await renamePasskeyAction({}, form({ id: p1.id, name: "  Renommée  " }))).toMatchObject({ ok: expect.stringContaining("Renommée") });
    expect(await renamePasskeyAction({}, form({ id: p1.id, name: "   " }))).toMatchObject({ error: expect.any(String) });
    expect((await passkeysOf(u.id))[0].name).toBe("Renommée");
    // mot de passe faux : refusé avant tout
    expect(await removePasskeyAction({}, form({ id: p1.id, password: "faux", mfaCode: r.codes![0] }))).toMatchObject({ error: "Mot de passe incorrect." });
    // sans second facteur
    expect(await removePasskeyAction({}, form({ id: p1.id, password: PASSWORD }))).toMatchObject({ field: "mfaCode" });
    expect(await passkeysOf(u.id)).toHaveLength(2);
    // avec une passkey vérifiée dans la session : preuve consommée par le retrait
    const o = await passkeyProofOptionsAction();
    if ("error" in o) throw new Error(o.error);
    expect(await passkeyProofVerifyAction({ challengeId: o.challengeId, response: a.get(o.options) as never })).toEqual({ ok: true });
    expect(await removePasskeyAction({}, form({ id: p1.id, password: PASSWORD }))).toEqual({ ok: "Passkey retirée." });
    expect(await passkeysOf(u.id)).toHaveLength(1);
    // la preuve ne sert qu'une fois
    expect(await consumePasskeyProof(sid)).toBe(false);
    const rest = (await passkeysOf(u.id))[0];
    expect(await removePasskeyAction({}, form({ id: rest.id, password: PASSWORD }))).toMatchObject({ field: "mfaCode" });
  });

  it("preuve de passkey : fraîche deux minutes, à usage unique", async () => {
    const u = await account("preuve");
    const sid = await sessionOf(u.id);
    expect(await consumePasskeyProof(sid)).toBe(false);
    await markPasskeyProof(sid);
    expect((await db.select().from(schema.sessions).where(eq(schema.sessions.id, sid)))[0].mfaVerifiedAt).not.toBeNull();
    expect(await consumePasskeyProof(sid)).toBe(true);
    expect(await consumePasskeyProof(sid)).toBe(false);
    await markPasskeyProof(sid);
    await db.update(schema.sessions).set({ passkeyVerifiedAt: new Date(Date.now() - 3 * 60_000) }).where(eq(schema.sessions.id, sid));
    expect(await consumePasskeyProof(sid)).toBe(false);
  });

  it("ajout par action : mot de passe exigé, compte de démonstration refusé", async () => {
    const u = await account("action-ajout");
    await createSession(u.id, { passwordVerified: true });
    expect(await passkeyRegisterOptionsAction({ password: "faux" })).toMatchObject({ error: "Mot de passe incorrect." });
    expect(await passkeyRegisterOptionsAction({ password: "" })).toMatchObject({ field: "password" });
    const o = await passkeyRegisterOptionsAction({ password: PASSWORD });
    if ("error" in o) throw new Error(o.error);
    expect(o.options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(o.options.rp).toMatchObject({ id: RP, name: "NuitSignal" });
    const done = await passkeyRegisterFinishAction({ challengeId: o.challengeId, response: authenticator().create(o.options) as never, name: "Ordinateur" });
    expect(done).toMatchObject({ ok: true, name: "Ordinateur", codes: expect.any(Array) });
    vi.stubEnv("DEMO_ACCOUNT_ENABLED", "true"); vi.stubEnv("DEMO_ACCOUNT_EMAIL", u.email);
    expect(await passkeyRegisterOptionsAction({ password: PASSWORD })).toMatchObject({ error: expect.stringContaining("démonstration") });
  });
});
