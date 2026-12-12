import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/db";
import { makeTenant } from "@/test/db";
import { isoNowShift } from "./test-helpers";

// Cookies et en-têtes de la requête : un pot simulé, remis à zéro par test.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); }, delete: (k: string | { name: string }) => { jar.delete(typeof k === "string" ? k : k.name); } }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

import { completeMfaLogin, createSession, getPendingMfaUser, getUser } from "@/lib/auth";
import { confirmMfaEnrollmentAction } from "@/app/actions/mfa";
import { hashPassword, sessionDbId } from "@/lib/auth";
import { secondFactorNeeded, confirmPasswordIfNeeded } from "@/lib/reauth";
import { allowSecondFactorAttempt, checkSecondFactor, confirmEnrollment, confirmedFactor, disableMfa, hasMfa, pendingEnrollmentSecret, recoveryCodesLeft, regenerateRecoveryCodes, startEnrollment } from "./service";
import { stepAt, totpAt } from "./totp";

beforeAll(() => { process.env.APP_SECRET = "secret-de-test-assez-long-0123456789"; });
beforeEach(() => { jar.clear(); });

async function account(label: string) {
  const t = await makeTenant(label);
  const u = { id: t.userId, name: `Utilisateur ${label}`, email: `${t.userId}@test.local`, tenantId: t.tenantId };
  return u;
}
/** Active la MFA par le chemin normal ; retourne le secret et les codes de secours. */
async function enable(u: Awaited<ReturnType<typeof account>>, sessionId = "none") {
  const r = await startEnrollment(u.id);
  if ("alreadyEnabled" in r) throw new Error("déjà active");
  const codes = await confirmEnrollment(u, sessionId, totpAt(r.secret));
  if (!codes) throw new Error("activation refusée");
  return { secret: r.secret, codes };
}
const auditTypes = async (tenantId: string) => (await db.select({ t: schema.auditEvents.type }).from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, tenantId))).map((r) => r.t);

describe("activation", () => {
  it("n'est effective qu'après un premier code correct ; le secret est chiffré, les codes hachés", async () => {
    const u = await account("act");
    const r = await startEnrollment(u.id);
    if ("alreadyEnabled" in r) throw new Error("inattendu");
    expect(await hasMfa(u.id)).toBe(false);
    expect(await pendingEnrollmentSecret(u.id)).toBe(r.secret);
    expect(await confirmEnrollment(u, "x", "000000")).toBeNull();
    expect(await hasMfa(u.id)).toBe(false);
    const codes = await confirmEnrollment(u, "x", totpAt(r.secret));
    expect(codes).toHaveLength(10);
    expect(await hasMfa(u.id)).toBe(true);
    expect(await recoveryCodesLeft(u.id)).toBe(10);
    const [row] = await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id));
    expect(row.secretEnc).not.toContain(r.secret);
    expect(row.secretEnc.startsWith("v1.")).toBe(true);
    expect(row.lastUsedStep).toBe(stepAt());
    const stored = await db.select().from(schema.mfaRecoveryCodes).where(eq(schema.mfaRecoveryCodes.userId, u.id));
    for (const c of codes!) for (const s of stored) expect(s.codeHash).not.toContain(c.replace("-", ""));
    expect(await auditTypes(u.tenantId)).toContain("mfa.enabled");
  });
  it("activation : un jeton « Rester connecté » émis avant est révoqué ; un jeton émis après un second facteur reste valable", async () => {
    const u = await account("jeton");
    const tok = (id: string) => ({ id, userId: u.id, familyId: `fam_${id}`, tokenHash: `h_${id}`, expiresAt: new Date(Date.now() + 86_400_000) });
    await db.insert(schema.rememberTokens).values(tok("rmb_avant"));
    const { secret } = await enable(u);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(0);
    // connexion suivante avec second facteur, puis « Rester connecté » : le jeton n'est plus touché
    await db.insert(schema.rememberTokens).values(tok("rmb_apres"));
    expect((await checkSecondFactor(u, totpAt(secret, Date.now() + 30_000))).ok).toBe(true);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, u.id))).toHaveLength(1);
  });
  it("débuts d'activation simultanés : pas d'erreur, un seul facteur, jamais d'écrasement d'un facteur confirmé", async () => {
    const u = await account("conc");
    const rs = await Promise.all([startEnrollment(u.id), startEnrollment(u.id), startEnrollment(u.id)]);
    expect(rs.every((r) => "secret" in r)).toBe(true);
    expect(await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id))).toHaveLength(1);
    // un facteur confirmé surgi entre le contrôle et l'écriture n'est pas remplacé
    const [f] = await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id));
    await db.update(schema.userMfaFactors).set({ confirmedAt: new Date() }).where(eq(schema.userMfaFactors.id, f.id));
    expect(await startEnrollment(u.id)).toEqual({ alreadyEnabled: true });
    expect((await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id)))[0].secretEnc).toBe(f.secretEnc);
  });
  it("l'action d'activation exige le mot de passe, même sur une session ouverte par mot de passe ; le code n'est pas consommé", async () => {
    const u = await account("mdp");
    await db.update(schema.users).set({ passwordHash: await hashPassword("le-bon-mot-de-passe-12") }).where(eq(schema.users.id, u.id));
    await createSession(u.id, { passwordVerified: true });
    const r = await startEnrollment(u.id);
    if ("alreadyEnabled" in r) throw new Error("inattendu");
    const form = (password?: string) => { const fd = new FormData(); if (password !== undefined) fd.set("password", password); fd.set("mfaCode", totpAt(r.secret)); return fd; };
    expect(await confirmMfaEnrollmentAction({}, form())).toMatchObject({ field: "password" });
    expect(await confirmMfaEnrollmentAction({}, form("mauvais"))).toMatchObject({ error: "Mot de passe incorrect.", field: "password" });
    expect(await hasMfa(u.id)).toBe(false);
    expect(await confirmMfaEnrollmentAction({}, form("le-bon-mot-de-passe-12"))).toMatchObject({ ok: expect.any(String), codes: expect.any(Array) });
    expect(await hasMfa(u.id)).toBe(true);
  });
  it("un second début d'activation remplace le secret non confirmé ; refusé quand la MFA est déjà active", async () => {
    const u = await account("bis");
    const a = await startEnrollment(u.id), b = await startEnrollment(u.id);
    if ("alreadyEnabled" in a || "alreadyEnabled" in b) throw new Error("inattendu");
    expect(b.secret).not.toBe(a.secret);
    expect(await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id))).toHaveLength(1);
    expect(await confirmEnrollment(u, "x", totpAt(a.secret, Date.now() + 90_000))).toBeNull(); // code de l'ancien secret
    await enable(u);
    expect(await startEnrollment(u.id)).toEqual({ alreadyEnabled: true });
  });
});

describe("second facteur : TOTP, anti-rejeu, codes de secours", () => {
  it("un code TOTP ne sert qu'une fois, même en parallèle ; un pas plus ancien est refusé", async () => {
    const u = await account("rejeu");
    const { secret } = await enable(u);
    const next = totpAt(secret, Date.now() + 30_000); // pas suivant, dans la fenêtre
    const [a, b] = await Promise.all([checkSecondFactor(u, next), checkSecondFactor(u, next)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect((await checkSecondFactor(u, next)).ok).toBe(false);
    expect((await checkSecondFactor(u, totpAt(secret))).ok).toBe(false); // pas courant : plus ancien que le dernier accepté
  });
  it("code faux, trop court ou sans facteur : refusé", async () => {
    const u = await account("faux");
    expect(await checkSecondFactor(u, "123456")).toEqual({ ok: false, reason: "no_factor" });
    await enable(u);
    expect((await checkSecondFactor(u, "000000")).ok).toBe(false);
    expect((await checkSecondFactor(u, "12345")).ok).toBe(false);
    expect((await checkSecondFactor(u, "")).ok).toBe(false);
  });
  it("un code de secours ne sert qu'une fois, la saisie est tolérante, l'événement est consigné", async () => {
    const u = await account("secours");
    const { codes } = await enable(u);
    const r = await checkSecondFactor(u, codes[0].toLowerCase().replace("-", " "));
    expect(r).toMatchObject({ ok: true, method: "recovery", recoveryLeft: 9 });
    expect((await checkSecondFactor(u, codes[0])).ok).toBe(false);
    expect(await recoveryCodesLeft(u.id)).toBe(9);
    expect(await auditTypes(u.tenantId)).toContain("mfa.recovery_used");
    const [ev] = await db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.tenantId, u.tenantId), eq(schema.auditEvents.type, "mfa.recovery_used")));
    expect(JSON.stringify(ev)).not.toContain(codes[0].replace("-", ""));
    expect(ev.summary).toMatch(/utilise un code de secours/);
  });
  it("un code de secours d'un autre compte ne marche pas", async () => {
    const a = await account("a"), b = await account("b");
    const ea = await enable(a); await enable(b);
    expect((await checkSecondFactor(b, ea.codes[0])).ok).toBe(false);
  });
  it("régénération : les anciens codes cessent de fonctionner, dix nouveaux", async () => {
    const u = await account("regen");
    const { codes } = await enable(u);
    const fresh = await regenerateRecoveryCodes(u);
    expect(fresh).toHaveLength(10);
    expect(await recoveryCodesLeft(u.id)).toBe(10);
    expect((await checkSecondFactor(u, codes[1])).ok).toBe(false);
    expect((await checkSecondFactor(u, fresh[1])).ok).toBe(true);
    expect(await auditTypes(u.tenantId)).toContain("mfa.recovery_regenerated");
  });
  it("désactivation : facteur et codes supprimés, événement consigné", async () => {
    const u = await account("off");
    const { codes } = await enable(u);
    await disableMfa(u);
    expect(await hasMfa(u.id)).toBe(false);
    expect(await confirmedFactor(u.id)).toBeNull();
    expect(await recoveryCodesLeft(u.id)).toBe(0);
    expect((await checkSecondFactor(u, codes[0])).ok).toBe(false);
    expect(await auditTypes(u.tenantId)).toContain("mfa.disabled");
  });
  it("désactivation : une session encore en attente est supprimée (elle ne s'ouvre pas), les sessions ouvertes restent", async () => {
    const u = await account("offsess");
    await enable(u);
    await createSession(u.id, { passwordVerified: true, mfaPending: true });
    const pending = sessionDbId(jar.get("ns_session")!);
    await createSession(u.id, { passwordVerified: true });
    const open = sessionDbId(jar.get("ns_session")!);
    await disableMfa(u);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, pending))).toHaveLength(0);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, open))).toHaveLength(1);
    expect(await completeMfaLogin(pending)).toBe(false);
  });
  it("limitation de débit : au-delà du plafond horaire, plus d'essai, un seul événement au journal", async () => {
    const u = await account("debit");
    const h = new Headers({ "x-forwarded-for": "198.51.100.77" });
    let refused = 0;
    for (let i = 0; i < 25; i++) if (!(await allowSecondFactorAttempt(u.id, h))) refused++;
    expect(refused).toBe(5); // 20 essais par heure et par compte
    expect((await auditTypes(u.tenantId)).filter((x) => x === "mfa.attempts_limited")).toHaveLength(1);
  });
});

describe("machine d'état de la session", () => {
  it("sans MFA : session ouverte tout de suite, second facteur jamais vérifié", async () => {
    const u = await account("sans");
    await createSession(u.id, { passwordVerified: true });
    const cur = await getUser();
    expect(cur).toMatchObject({ id: u.id, passwordVerified: true, mfaVerifiedAt: null });
    expect(await getPendingMfaUser()).toBeNull();
  });
  it("en attente : getUser renvoie null, la route du second facteur la voit, expiration à 10 min sans prolongation", async () => {
    const u = await account("attente");
    await enable(u);
    await createSession(u.id, { passwordVerified: true, mfaPending: true });
    const sid = sessionDbId(jar.get("ns_session")!);
    expect(await getUser()).toBeNull();
    expect(await getPendingMfaUser()).toMatchObject({ id: u.id, sessionId: sid });
    const [row] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, sid));
    expect(row.mfaPending).toBe(true);
    expect(row.mfaVerifiedAt).toBeNull();
    const minutes = (row.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.5);
    expect(minutes).toBeLessThanOrEqual(10);
    // getUser ne prolonge pas la session en attente
    await db.update(schema.sessions).set({ expiresAt: new Date(Date.now() + 5 * 60_000) }).where(eq(schema.sessions.id, sid));
    await getUser();
    const [after] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, sid));
    expect(after.expiresAt.getTime() - Date.now()).toBeLessThan(5.1 * 60_000);
  });
  it("en attente puis échue : plus rien, la ligne est supprimée", async () => {
    const u = await account("echue");
    await enable(u);
    await createSession(u.id, { passwordVerified: true, mfaPending: true });
    const sid = sessionDbId(jar.get("ns_session")!);
    await db.update(schema.sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.sessions.id, sid));
    expect(await getPendingMfaUser()).toBeNull();
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, sid))).toHaveLength(0);
  });
  it("second facteur réussi : la session s'ouvre, garde l'heure de vérification et reprend l'expiration glissante", async () => {
    const u = await account("ouverture");
    await enable(u);
    await createSession(u.id, { passwordVerified: true, mfaPending: true });
    const sid = sessionDbId(jar.get("ns_session")!);
    expect(await completeMfaLogin(sid)).toBe(true);
    expect(await completeMfaLogin(sid)).toBe(false); // déjà ouverte : rien à refaire
    const cur = await getUser();
    expect(cur).toMatchObject({ id: u.id, sessionId: sid });
    expect(cur!.mfaVerifiedAt).toBeInstanceOf(Date);
    expect(await getPendingMfaUser()).toBeNull();
    const [row] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, sid));
    expect(row.mfaPending).toBe(false);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(10 * 60_000); // 15 min d'inactivité par défaut
  });
  it("session rétablie (« Rester connecté ») : ouverte sans second facteur ; les actions sensibles le redemandent", async () => {
    const u = await account("rappel");
    const { secret } = await enable(u);
    await createSession(u.id); // comme la route de restauration
    const cur = (await getUser())!;
    expect(cur.mfaVerifiedAt).toBeNull();
    expect(await secondFactorNeeded(cur)).toBe(true);
    const fd = new FormData();
    expect(await confirmPasswordIfNeeded(cur, fd)).toMatchObject({ mfa: true, reauth: true });
    // mot de passe faux : seul le mot de passe reste demandé en plus du code
    fd.set("confirmPassword", "mauvais"); fd.set("mfaCode", totpAt(secret, Date.now() + 30_000));
    expect(await confirmPasswordIfNeeded(cur, fd)).toMatchObject({ error: "Mot de passe incorrect.", reauth: true, mfa: true });
  });
  it("après un second facteur vérifié récemment, plus de code demandé ; passé 10 min, il revient", async () => {
    const u = await account("frais");
    await enable(u);
    await createSession(u.id, { passwordVerified: true });
    const sid = sessionDbId(jar.get("ns_session")!);
    await db.update(schema.sessions).set({ mfaVerifiedAt: new Date() }).where(eq(schema.sessions.id, sid));
    expect(await secondFactorNeeded((await getUser())!)).toBe(false);
    expect(await confirmPasswordIfNeeded((await getUser())!, new FormData())).toBeNull();
    await db.update(schema.sessions).set({ mfaVerifiedAt: isoNowShift(-11 * 60_000) }).where(eq(schema.sessions.id, sid));
    expect(await secondFactorNeeded((await getUser())!)).toBe(true);
  });
  it("un compte sans MFA n'a jamais de second facteur à redonner", async () => {
    const u = await account("libre");
    await createSession(u.id);
    expect(await secondFactorNeeded((await getUser())!)).toBe(false);
  });
  it("supprimer l'utilisateur supprime facteur et codes (cascade)", async () => {
    const u = await account("cascade");
    await enable(u);
    await db.delete(schema.users).where(eq(schema.users.id, u.id));
    expect(await db.select().from(schema.userMfaFactors).where(eq(schema.userMfaFactors.userId, u.id))).toHaveLength(0);
    expect(await db.select().from(schema.mfaRecoveryCodes).where(eq(schema.mfaRecoveryCodes.userId, u.id))).toHaveLength(0);
  });
});

// Audit SEC-012 : la base ne contient que le hachage du jeton du cookie, et une session de plus de SESSION_ABSOLUTE_HOURS est supprimée même active.
describe("sessions durcies", () => {
  it("le jeton du cookie n'est jamais une ligne de la base (seul son SHA-256 l'est)", async () => {
    const u = await account("hashsess");
    await createSession(u.id, { passwordVerified: true });
    const token = jar.get("ns_session")!;
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, token))).toHaveLength(0);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionDbId(token)))).toHaveLength(1);
    expect((await getUser())?.id).toBe(u.id);
  });
  it("durée de vie absolue : une session active mais trop ancienne est supprimée", async () => {
    const u = await account("abssess");
    await createSession(u.id, { passwordVerified: true });
    const id = sessionDbId(jar.get("ns_session")!);
    await db.update(schema.sessions).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(schema.sessions.id, id));
    expect(await getUser()).toBeNull();
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.id, id))).toHaveLength(0);
  });
});

// Audit SEC-005 : une session rétablie par « Rester connecté » (ni mot de passe, ni Google, ni second facteur) ne lance pas de geste à effet réel.
describe("gestes à effet réel et session rétablie", () => {
  const form = () => { const fd = new FormData(); fd.set("propertyId", "prop_inexistant"); fd.set("actionId", "act_inexistante"); fd.set("note", "x"); fd.set("version", "1"); return fd; };
  it("session rétablie : activation, publication, restauration de stratégie, exécution et retour arrière sont refusés avec la consigne de se reconnecter", async () => {
    const u = await account("restore");
    await createSession(u.id, {}); // ni passwordVerified, ni mfaVerified : ce que fait la route de restauration
    const { activatePropertyAction } = await import("@/app/actions/quality");
    const { publishStrategyAction, rollbackStrategyAction } = await import("@/app/actions/strategy");
    const { executeAction, rollbackAction } = await import("@/app/actions/decisions");
    for (const action of [activatePropertyAction, publishStrategyAction, rollbackStrategyAction, executeAction, rollbackAction]) {
      expect(((await action(null, form())) as { error?: string })?.error ?? "", action.name).toMatch(/nouvelle session.*Rester connecté/);
    }
  });
  it("session ouverte par mot de passe : le garde laisse passer (l'erreur vient d'ailleurs : logement ou action introuvable)", async () => {
    const u = await account("fresh");
    await createSession(u.id, { passwordVerified: true });
    const { activatePropertyAction } = await import("@/app/actions/quality");
    expect(((await activatePropertyAction(null, form())) as { error?: string })?.error ?? "").not.toMatch(/nouvelle session/);
  });
});

describe("cookie de session derrière HTTPS", () => {
  it("préfixe __Host- et ouverture normale ; en HTTP, nom simple", async () => {
    const avant = process.env.APP_URL;
    try {
      process.env.APP_URL = "https://nuitsignal.example";
      const u = await account("hosthttps");
      await createSession(u.id, { passwordVerified: true });
      expect([...jar.keys()]).toEqual(["__Host-ns_session"]);
      expect((await getUser())?.id).toBe(u.id);
      process.env.APP_URL = "http://localhost:3000";
      jar.clear();
      await createSession(u.id, { passwordVerified: true });
      expect([...jar.keys()]).toEqual(["ns_session"]);
    } finally { if (avant === undefined) delete process.env.APP_URL; else process.env.APP_URL = avant; }
  });
});
