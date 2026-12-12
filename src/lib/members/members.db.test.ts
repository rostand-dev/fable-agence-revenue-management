import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeTenant } from "@/test/db";

// Cookies et en-têtes de la requête : un pot simulé ; courriers capturés (le jeton d'invitation n'existe que dans le lien envoyé).
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); }, delete: (k: string) => { jar.delete(k); } }),
  headers: async () => new Headers({ host: "localhost:3000", "x-forwarded-for": "198.51.100.7" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
const mails: { to: string; subject: string; text: string }[] = [];
vi.mock("@/lib/email/resend", () => ({ emailConfigured: () => true, sendEmail: async (m: { to: string; subject: string; text: string }) => { mails.push(m); return true; } }));

import { acceptInvitationAction } from "@/app/actions/invitation";
import { resendInvitationAction, revokeInvitationAction } from "@/app/actions/members";
import { changeMemberRoleAction, inviteMemberAction, removeMemberAction } from "@/app/actions/members";
import { createSession, getUser, getUserForSecurity, hashPassword, requireUser } from "@/lib/auth";
import { hashToken, rateKey } from "@/lib/password-reset";
import { allowAttempt } from "@/lib/rate-limit";
import { dueDeletions, purgeAccount, requestAccountDeletion } from "@/lib/services/account-deletion";
import type { Role } from "@/lib/rbac";
import { acceptInvitation, changeMemberRole, inviteMember, invitationForToken, listMembers, MemberError, removeMember, resendInvitation, revokeInvitation, type Actor } from "./service";

const uniq = () => Math.random().toString(36).slice(2, 10);
beforeEach(() => { jar.clear(); mails.length = 0; delete process.env.MFA_REQUIRED_ROLES; delete process.env.INVITATION_VALID_DAYS; delete process.env.DEMO_ACCOUNT_ENABLED; delete process.env.DEMO_ACCOUNT_EMAIL; delete process.env.DEMO_READONLY; });

async function addUser(tenantId: string, role: Role, label = role) {
  const id = newId("usr"), email = `${label.toLowerCase()}-${uniq()}@test.local`;
  await db.insert(schema.users).values({ id, tenantId, email, name: `Test ${label}`, passwordHash: await hashPassword("le-bon-mot-de-passe-12"), role });
  return { id, email, name: `Test ${label}`, tenantId, role } as Actor & { email: string };
}
const tokenFrom = (to: string): string => { const m = [...mails].reverse().find((x) => x.to === to); const t = m?.text.match(/\/invitation\/([A-Za-z0-9_-]{43})/)?.[1]; if (!t) throw new Error("aucun lien d'invitation envoyé à " + to); return t; };
const rows = (tenantId: string) => db.select().from(schema.tenantInvitations).where(eq(schema.tenantInvitations.tenantId, tenantId));
const auditOf = async (tenantId: string) => db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, tenantId));
const err = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { if (e instanceof MemberError) return e.message; throw e; } };

describe("invitation", () => {
  it("jeton jamais conservé en clair, aucune adresse au journal, e-mail envoyé avec le lien", async () => {
    const { actor } = await makeTenant("inv"); const to = `nouveau-${uniq()}@test.local`;
    await inviteMember(actor, { email: ` ${to.toUpperCase()} `, role: "ANALYST" });
    const [inv] = await rows(actor.tenantId);
    expect(inv).toMatchObject({ email: to, role: "ANALYST", invitedBy: actor.id, acceptedAt: null, revokedAt: null });
    const token = tokenFrom(to);
    expect(inv.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(inv)).not.toContain(token);
    const events = (await auditOf(actor.tenantId)).filter((e) => e.type === "member.invited");
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).not.toContain(to);
    expect(events[0].entityId).toBe(inv.id);
    expect(+inv.expiresAt - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
  });

  it("INVITATION_VALID_DAYS fixe la durée de validité", async () => {
    process.env.INVITATION_VALID_DAYS = "2";
    const { actor } = await makeTenant("jours");
    await inviteMember(actor, { email: `j-${uniq()}@test.local`, role: "ANALYST" });
    const [inv] = await rows(actor.tenantId);
    expect(+inv.expiresAt - Date.now()).toBeLessThan(2.01 * 86_400_000);
    expect(+inv.expiresAt - Date.now()).toBeGreaterThan(1.9 * 86_400_000);
  });

  it("une seule invitation en attente par adresse ; déjà membre refusé", async () => {
    const { actor } = await makeTenant("dup"); const to = `d-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "ANALYST" });
    expect(await err(inviteMember(actor, { email: to.toUpperCase(), role: "AUDITOR" }))).toMatch(/déjà en attente/);
    const member = await addUser(actor.tenantId, "ANALYST");
    expect(await err(inviteMember(actor, { email: member.email, role: "ANALYST" }))).toMatch(/déjà partie/);
    expect(await err(inviteMember(actor, { email: "pas-une-adresse", role: "ANALYST" }))).toMatch(/invalide/);
    expect(await rows(actor.tenantId)).toHaveLength(1);
  });

  it("seul un propriétaire invite, promeut ou révoque un rôle de direction ; un administrateur gère les autres rôles", async () => {
    const { tenantId, actor: owner } = await makeTenant("droits");
    const admin = await addUser(tenantId, "TENANT_ADMIN");
    expect(await err(inviteMember(admin, { email: `x-${uniq()}@test.local`, role: "OWNER" }))).toMatch(/Seul un propriétaire/);
    expect(await err(inviteMember(admin, { email: `y-${uniq()}@test.local`, role: "TENANT_ADMIN" }))).toMatch(/Seul un propriétaire/);
    await inviteMember(admin, { email: `z-${uniq()}@test.local`, role: "REVENUE_MANAGER" });
    await inviteMember(owner, { email: `w-${uniq()}@test.local`, role: "TENANT_ADMIN" });
    const adminInvite = (await rows(tenantId)).find((r) => r.role === "TENANT_ADMIN")!;
    expect(await err(revokeInvitation(admin, adminInvite.id))).toMatch(/Seul un propriétaire/);
    expect(await err(resendInvitation(admin, adminInvite.id))).toMatch(/Seul un propriétaire/);
    await revokeInvitation(owner, adminInvite.id);
    // un rôle sans le droit ne gère rien
    const rm = await addUser(tenantId, "REVENUE_MANAGER");
    expect(await err(inviteMember(rm, { email: `v-${uniq()}@test.local`, role: "ANALYST" }))).toMatch(/Seul un propriétaire/);
  });

  it("renvoyer remplace le jeton (l'ancien lien meurt) ; révoquer l'invalide ; une invitation d'un autre espace est introuvable", async () => {
    const { actor } = await makeTenant("renvoi"), other = await makeTenant("autre"); const to = `r-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "ANALYST" });
    const first = tokenFrom(to), [inv] = await rows(actor.tenantId);
    expect(await err(resendInvitation(other.actor, inv.id))).toMatch(/n'existe plus/);
    await resendInvitation(actor, inv.id);
    const second = tokenFrom(to);
    expect(second).not.toBe(first);
    expect(await invitationForToken(first)).toBeNull();
    expect(await invitationForToken(second)).toMatchObject({ email: to, role: "ANALYST" });
    await revokeInvitation(actor, inv.id);
    expect(await invitationForToken(second)).toBeNull();
    expect((await acceptInvitation(second, { name: "Zoé", passwordHash: "x" })).kind).toBe("invalid");
    const types = (await auditOf(actor.tenantId)).map((e) => e.type);
    expect(types.filter((t) => t === "member.invited")).toHaveLength(2);
    expect(types).toContain("member.invitation_revoked");
  });
});

describe("acceptation", () => {
  it("crée le membre avec l'adresse et le rôle de l'invitation, consomme le jeton, consigne member.joined", async () => {
    const { actor } = await makeTenant("accept"); const to = `a-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "OTA_OPERATOR" });
    const token = tokenFrom(to);
    const r = await acceptInvitation(token, { name: "Nina Test", passwordHash: await hashPassword("un-mot-de-passe-solide-1") });
    expect(r.kind).toBe("joined");
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, to));
    expect(u).toMatchObject({ tenantId: actor.tenantId, role: "OTA_OPERATOR", name: "Nina Test" });
    expect((await rows(actor.tenantId))[0].acceptedAt).not.toBeNull();
    expect((await acceptInvitation(token, { name: "Autre", passwordHash: "x" })).kind).toBe("invalid");
    const joined = (await auditOf(actor.tenantId)).find((e) => e.type === "member.joined")!;
    expect(joined.actor).toBe(`user:${u.id}`);
    expect(JSON.stringify(joined.payload)).toContain((await rows(actor.tenantId))[0].id);
  });

  it("deux acceptations simultanées du même jeton : une seule réussit", async () => {
    const { actor } = await makeTenant("atomique"); const to = `at-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "ANALYST" });
    const token = tokenFrom(to);
    const out = await Promise.all([1, 2, 3, 4].map((i) => acceptInvitation(token, { name: `Personne ${i}`, passwordHash: "x" }).catch((e) => ({ kind: "erreur" as const, e }))));
    expect(out.filter((o) => o.kind === "joined")).toHaveLength(1);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, to))).toHaveLength(1);
  });

  it("jeton expiré ou inconnu : refus ; durée écoulée contrôlée à l'horloge de la base", async () => {
    const { actor } = await makeTenant("expire"); const to = `e-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "ANALYST" });
    const token = tokenFrom(to);
    await db.update(schema.tenantInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.tenantInvitations.tenantId, actor.tenantId));
    expect(await invitationForToken(token)).toBeNull();
    expect((await acceptInvitation(token, { name: "Zoé", passwordHash: "x" })).kind).toBe("invalid");
    expect((await acceptInvitation("A".repeat(43), { name: "Zoé", passwordHash: "x" })).kind).toBe("invalid");
    expect((await acceptInvitation("court", { name: "Zoé", passwordHash: "x" })).kind).toBe("invalid");
    // l'invitation expirée apparaît encore dans la liste (à renvoyer ou révoquer), jamais acceptable
    expect(await err(inviteMember(actor, { email: to, role: "ANALYST" }))).toMatch(/déjà en attente/);
  });

  it("adresse déjà inscrite (autre espace) : l'invitant ne le sait pas, l'invité ne peut pas accepter, la ligne n'est pas consommée", async () => {
    const { actor } = await makeTenant("existe"), other = await makeTenant("ailleurs");
    const [existing] = await db.select().from(schema.users).where(eq(schema.users.id, other.userId));
    // même issue, même message, même e-mail envoyé que pour une adresse libre
    await inviteMember(actor, { email: existing.email, role: "ANALYST" });
    await inviteMember(actor, { email: `libre-${uniq()}@test.local`, role: "ANALYST" });
    expect(mails.filter((m) => m.subject === "Invitation à rejoindre un espace NuitSignal")).toHaveLength(2);
    const token = tokenFrom(existing.email);
    expect(await invitationForToken(token)).toMatchObject({ accountExists: true });
    expect((await acceptInvitation(token, { name: "Intrus", passwordHash: "x" })).kind).toBe("account-exists");
    expect((await acceptInvitation(token, { name: "Intrus", passwordHash: "x", google: { sub: "s1", email: existing.email } })).kind).toBe("account-exists");
    expect((await rows(actor.tenantId)).find((r) => r.email === existing.email)!.acceptedAt).toBeNull();
    expect(await db.select().from(schema.users).where(eq(schema.users.email, existing.email))).toHaveLength(1);
    expect((await db.select().from(schema.users).where(eq(schema.users.id, other.userId)))[0].tenantId).toBe(other.tenantId);
  });

  it("Google : l'adresse vérifiée doit être celle de l'invitation ; identité liée au nouveau compte, sans mot de passe", async () => {
    const { actor } = await makeTenant("google"); const to = `g-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "ANALYST" });
    const token = tokenFrom(to);
    expect((await acceptInvitation(token, { name: "Gaëlle", passwordHash: null, google: { sub: `sub-${uniq()}`, email: `autre-${uniq()}@test.local` } })).kind).toBe("email-mismatch");
    expect((await rows(actor.tenantId))[0].acceptedAt).toBeNull();
    const sub = `sub-${uniq()}`;
    const r = await acceptInvitation(token, { name: "Gaëlle", passwordHash: null, google: { sub, email: to } });
    expect(r.kind).toBe("joined");
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, to));
    expect(u.passwordHash).toBeNull();
    expect((await db.select().from(schema.userIdentities).where(eq(schema.userIdentities.userId, u.id)))[0]).toMatchObject({ provider: "google", subject: sub });
  });

  it("Google : sub déjà lié à un autre compte : « google-linked », rien n'est créé, l'invitation reste utilisable", async () => {
    const { actor } = await makeTenant("google-lie"); const to = `gl-${uniq()}@test.local`;
    const owner = await makeTenant("autre-compte"), sub = `sub-${uniq()}`;
    await db.insert(schema.userIdentities).values({ id: newId("idn"), userId: owner.userId, provider: "google", subject: sub, email: "x@gmail.test" });
    await inviteMember(actor, { email: to, role: "ANALYST" });
    const token = tokenFrom(to);
    expect((await acceptInvitation(token, { name: "Gaëlle", passwordHash: null, google: { sub, email: to } })).kind).toBe("google-linked");
    expect((await rows(actor.tenantId))[0].acceptedAt).toBeNull();
    expect((await db.select().from(schema.users).where(eq(schema.users.email, to))).length).toBe(0);
    expect((await acceptInvitation(token, { name: "Gaëlle", passwordHash: await hashPassword("le-bon-mot-de-passe-12") })).kind).toBe("joined");
  });

  it("l'invitant qui n'a plus le droit ou a quitté l'espace : l'invitation ne vaut plus", async () => {
    const { tenantId, actor: owner } = await makeTenant("invitant");
    const admin = await addUser(tenantId, "TENANT_ADMIN");
    const to = `i-${uniq()}@test.local`;
    await inviteMember(admin, { email: to, role: "ANALYST" });
    const token = tokenFrom(to);
    await changeMemberRole(owner, admin.id, "ANALYST");
    expect(await invitationForToken(token)).toBeNull();
    expect((await acceptInvitation(token, { name: "Zoé", passwordHash: "x" })).kind).toBe("invalid");
  });

  it("action : mot de passe trop court refusé, nom exigé, adresse et rôle jamais lus du formulaire", async () => {
    const { actor } = await makeTenant("action"); const to = `ac-${uniq()}@test.local`;
    await inviteMember(actor, { email: to, role: "AUDITOR" });
    const token = tokenFrom(to);
    const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
    expect(await acceptInvitationAction({}, form({ token, name: "Z", password: "long-mot-de-passe-1" }))).toMatchObject({ field: "name" });
    expect(await acceptInvitationAction({}, form({ token, name: "Zoé Test", password: "court" }))).toMatchObject({ field: "password" });
    expect(await acceptInvitationAction({}, form({ token: "x", name: "Zoé Test", password: "long-mot-de-passe-1" }))).toMatchObject({ invalidLink: true });
    await expect(acceptInvitationAction({}, form({ token, name: "Zoé Test", password: "long-mot-de-passe-1", email: "pirate@test.local", role: "OWNER" }))).rejects.toThrow("REDIRECT:/");
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, to));
    expect(u).toMatchObject({ role: "AUDITOR", tenantId: actor.tenantId });
    expect(await db.select().from(schema.users).where(eq(schema.users.email, "pirate@test.local"))).toHaveLength(0);
    expect(jar.get("ns_session")).toBeTruthy();
  });
});

describe("dernier propriétaire", () => {
  it("ni retiré ni rétrogradé", async () => {
    const { tenantId, actor: owner } = await makeTenant("dernier");
    const admin = await addUser(tenantId, "TENANT_ADMIN");
    expect(await err(changeMemberRole(owner, owner.id, "TENANT_ADMIN"))).toMatch(/dernier propriétaire/);
    expect(await err(removeMember(owner, owner.id))).toMatch(/vous retirer vous-même/);
    expect(await err(removeMember(admin, owner.id))).toMatch(/Seul un propriétaire/);
    expect((await listMembers(tenantId)).filter((m) => m.role === "OWNER")).toHaveLength(1);
  });

  it("deux propriétaires qui se rétrogradent en même temps : il en reste un", async () => {
    for (let i = 0; i < 5; i++) {
      const { tenantId, actor: a } = await makeTenant("course");
      const b = await addUser(tenantId, "OWNER");
      const out = await Promise.all([changeMemberRole(a, b.id, "ANALYST").then(() => "ok", (e) => e.message), changeMemberRole(b, a.id, "ANALYST").then(() => "ok", (e) => e.message)]);
      expect((await listMembers(tenantId)).filter((m) => m.role === "OWNER").length, JSON.stringify(out)).toBeGreaterThanOrEqual(1);
    }
  });

  it("deux propriétaires qui se retirent en même temps : il en reste un ; le dernier rôle ne tombe pas à zéro par un retrait", async () => {
    for (let i = 0; i < 5; i++) {
      const { tenantId, actor: a } = await makeTenant("course2");
      const b = await addUser(tenantId, "OWNER");
      await Promise.all([removeMember(a, b.id).catch(() => {}), removeMember(b, a.id).catch(() => {})]);
      expect((await listMembers(tenantId)).filter((m) => m.role === "OWNER").length).toBe(1);
    }
  });

  it("rétrograder un propriétaire quand un autre existe : permis, avec e-mail d'alerte et journal", async () => {
    const { tenantId, actor: a } = await makeTenant("deux"); const b = await addUser(tenantId, "OWNER");
    await changeMemberRole(a, b.id, "REVENUE_MANAGER");
    expect((await listMembers(tenantId)).find((m) => m.id === b.id)!.role).toBe("REVENUE_MANAGER");
    expect(mails.find((m) => m.to === b.email)?.subject).toMatch(/rôle .* a changé/);
    const ev = (await auditOf(tenantId)).find((e) => e.type === "member.role_changed")!;
    expect(ev.payload).toMatchObject({ userId: b.id, from: "OWNER", to: "REVENUE_MANAGER" });
  });
});

describe("suppression d'espace demandée et rôle", () => {
  const pendingOf = (userId: string) => db.select().from(schema.accountDeletions).where(eq(schema.accountDeletions.userId, userId));
  it("rétrograder ou retirer un propriétaire annule sa demande de suppression en attente", async () => {
    for (const how of ["role", "retrait"] as const) {
      const { tenantId, actor: a } = await makeTenant("del-" + how); const b = await addUser(tenantId, "OWNER");
      await requestAccountDeletion({ id: b.id, name: b.name, email: b.email, tenantId }, new Date());
      expect((await pendingOf(b.id))[0].cancelledAt).toBeNull();
      if (how === "role") await changeMemberRole(a, b.id, "ANALYST"); else await removeMember(a, b.id);
      const [d] = await pendingOf(b.id);
      expect(d.cancelledAt).not.toBeNull(); expect(d.cancelledVia).toBe("SYSTEM"); expect(d.cancelTokenHash).toBeNull();
      expect((await auditOf(tenantId)).some((e) => e.type === "account.deletion_cancelled")).toBe(true);
    }
  });
  it("un autre changement de rôle (propriétaire qui reste propriétaire, non-propriétaire) n'annule rien", async () => {
    const { tenantId, actor: a } = await makeTenant("del-ok"); const b = await addUser(tenantId, "OWNER");
    await requestAccountDeletion({ id: b.id, name: b.name, email: b.email, tenantId }, new Date());
    await changeMemberRole(a, b.id, "OWNER").catch(() => {});
    expect((await pendingOf(b.id))[0].cancelledAt).toBeNull();
  });
  it("purgeAccount : demandeur rétrogradé, déplacé ou disparu (demande restée en base) : rien n'est purgé, la demande est abandonnée", async () => {
    for (const how of ["retrograde", "autre-espace", "disparu"] as const) {
      const { tenantId } = await makeTenant("purge-" + how); const b = await addUser(tenantId, "OWNER");
      await requestAccountDeletion({ id: b.id, name: b.name, email: b.email, tenantId }, new Date(Date.now() - 31 * 86_400_000));
      await db.execute(sql`update account_deletions set purge_at = now() - interval '1 hour' where user_id = ${b.id}`);
      if (how === "retrograde") await db.update(schema.users).set({ role: "ANALYST" }).where(eq(schema.users.id, b.id));
      if (how === "autre-espace") { const o = await makeTenant("ailleurs"); await db.update(schema.users).set({ tenantId: o.tenantId }).where(eq(schema.users.id, b.id)); }
      if (how === "disparu") await db.delete(schema.users).where(eq(schema.users.id, b.id));
      const [d] = await pendingOf(b.id);
      const r = await purgeAccount(d.id);
      expect(r.purged, how).toBe(false);
      expect((await db.select().from(schema.tenants).where(eq(schema.tenants.id, tenantId))).length, how).toBe(1);
      expect((await pendingOf(b.id))[0].cancelledAt, how).not.toBeNull();
      expect((await dueDeletions(new Date())).some((x) => x.id === d.id)).toBe(false);
    }
  });
});

describe("compte de démonstration", () => {
  const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
  it("il ne gère pas l'équipe (actions et service) et aucun geste ne le vise", async () => {
    const { tenantId, actor: owner } = await makeTenant("demo");
    const demo = await addUser(tenantId, "OWNER");
    process.env.DEMO_ACCOUNT_ENABLED = "true"; process.env.DEMO_ACCOUNT_EMAIL = demo.email;
    // le compte de démo comme acteur : action et service refusent
    await createSession(demo.id, { passwordVerified: true });
    expect(await inviteMemberAction(null, form({ email: `x-${uniq()}@test.local`, role: "ANALYST" }))).toMatchObject({ error: expect.stringContaining("démonstration") });
    expect(await removeMemberAction(null, form({ userId: owner.id }))).toMatchObject({ error: expect.stringContaining("démonstration") });
    expect(await changeMemberRoleAction(null, form({ userId: owner.id, role: "ANALYST" }))).toMatchObject({ error: expect.stringContaining("démonstration") });
    expect(await resendInvitationAction(null, form({ invitationId: "inv_x" }))).toMatchObject({ error: expect.stringContaining("démonstration") });
    expect(await revokeInvitationAction(null, form({ invitationId: "inv_x" }))).toMatchObject({ error: expect.stringContaining("démonstration") });
    expect(await err(inviteMember({ ...demo, email: demo.email }, { email: `y-${uniq()}@test.local`, role: "ANALYST" }))).toMatch(/démonstration/);
    expect(await err(removeMember({ ...demo }, owner.id))).toMatch(/démonstration/);
    // le compte de démo comme cible : refusé même pour un propriétaire
    expect(await err(removeMember(owner, demo.id))).toMatch(/démonstration/);
    expect(await err(changeMemberRole(owner, demo.id, "ANALYST"))).toMatch(/démonstration/);
    expect(await err(inviteMember(owner, { email: demo.email, role: "ANALYST" }))).toMatch(/démonstration/);
    expect((await listMembers(tenantId)).find((m) => m.id === demo.id)?.role).toBe("OWNER");
    expect((await rows(tenantId)).length).toBe(0);
  });
});

describe("acteur relu sous verrou", () => {
  it("acteur rétrogradé entre-temps (rôle de session périmé) : refusé ; acteur retiré ou passé dans un autre espace : refusé", async () => {
    const { tenantId, actor: owner } = await makeTenant("acteur");
    const stale = await addUser(tenantId, "OWNER"); const target = await addUser(tenantId, "ANALYST");
    await db.update(schema.users).set({ role: "ANALYST" }).where(eq(schema.users.id, stale.id)); // la session croit encore « OWNER »
    expect(await err(changeMemberRole(stale, target.id, "TENANT_ADMIN"))).toMatch(/Seul un propriétaire|ne permet pas|propriétaire/);
    expect(await err(removeMember(stale, target.id))).toBeTruthy();
    expect((await listMembers(tenantId)).find((m) => m.id === target.id)?.role).toBe("ANALYST");
    const gone = await addUser(tenantId, "OWNER");
    await db.delete(schema.users).where(eq(schema.users.id, gone.id));
    expect(await err(removeMember(gone, target.id))).toMatch(/reconnectez-vous/);
    const moved = await addUser(tenantId, "OWNER"); const other = await makeTenant("autre");
    await db.update(schema.users).set({ tenantId: other.tenantId }).where(eq(schema.users.id, moved.id));
    expect(await err(changeMemberRole(moved, target.id, "OWNER"))).toMatch(/reconnectez-vous/);
    expect(owner.id).toBeTruthy();
  });
  it("course : l'acteur est rétrogradé pendant que son geste attend le verrou : le geste est jugé avec le rôle à jour", async () => {
    for (let i = 0; i < 5; i++) {
      const { tenantId, actor: boss } = await makeTenant("course-acteur");
      const admin = await addUser(tenantId, "OWNER"); const target = await addUser(tenantId, "ANALYST");
      const out = await Promise.all([changeMemberRole(boss, admin.id, "ANALYST").then(() => "ok", (e) => e.message), changeMemberRole(admin, target.id, "TENANT_ADMIN").then(() => "ok", (e) => e.message)]);
      const role = (await listMembers(tenantId)).find((m) => m.id === target.id)!.role;
      const adminRole = (await listMembers(tenantId)).find((m) => m.id === admin.id)!.role;
      // soit le geste de l'ex-propriétaire passe AVANT sa rétrogradation, soit il est refusé : jamais « rétrogradé ET a promu »
      if (adminRole !== "OWNER" && out[1] === "ok") expect(out[0], JSON.stringify(out)).toBe("ok");
      if (out[1] !== "ok") expect(role).toBe("ANALYST");
    }
  });
});

describe("quotas d'invitation", () => {
  const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
  it("par personne (en plus de l'espace) : un membre ne dépasse pas sa limite horaire ; les renvois comptent", async () => {
    const { tenantId, actor: owner } = await makeTenant("quota-user"); await createSession(owner.id, { passwordVerified: true });
    const out: (string | undefined)[] = [];
    for (let i = 0; i < 12; i++) out.push((await inviteMemberAction(null, form({ email: `q${i}-${uniq()}@test.local`, role: "ANALYST" })))?.error);
    expect(out.slice(0, 10).every((e) => !e)).toBe(true);
    expect(out.slice(10).every((e) => e?.includes("Trop d'invitations"))).toBe(true);
    expect((await rows(tenantId)).length).toBe(10);
  });
  it("renvoyer est décompté dans les limites de l'espace et de la personne", async () => {
    const { tenantId, actor: owner } = await makeTenant("quota-renvoi");
    await inviteMember(owner, { email: `r-${uniq()}@test.local`, role: "ANALYST" });
    const [inv] = await rows(tenantId);
    await createSession(owner.id, { passwordVerified: true });
    const out: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) out.push((await resendInvitationAction(null, form({ invitationId: inv.id })))?.error);
    expect(out[0]).toBeUndefined();
    expect(out.filter((e) => e?.includes("Trop d'invitations")).length).toBeGreaterThanOrEqual(1);
    const user = await allowAttempt("invite-user", rateKey("user", owner.id), 1000);
    expect(user).toBe(true);
  });
});

describe("administrateur", () => {
  it("ne modifie ni ne retire un propriétaire ou un autre administrateur, et ne promeut pas à un rôle de direction", async () => {
    const { tenantId, actor: owner } = await makeTenant("adm"); const admin = await addUser(tenantId, "TENANT_ADMIN"), admin2 = await addUser(tenantId, "TENANT_ADMIN"), analyst = await addUser(tenantId, "ANALYST");
    expect(await err(changeMemberRole(admin, owner.id, "ANALYST"))).toMatch(/Seul un propriétaire/);
    expect(await err(removeMember(admin, owner.id))).toMatch(/Seul un propriétaire/);
    expect(await err(changeMemberRole(admin, admin2.id, "ANALYST"))).toMatch(/Seul un propriétaire/);
    expect(await err(removeMember(admin, admin2.id))).toMatch(/Seul un propriétaire/);
    expect(await err(changeMemberRole(admin, analyst.id, "OWNER"))).toMatch(/Seul un propriétaire/);
    expect(await err(changeMemberRole(admin, analyst.id, "TENANT_ADMIN"))).toMatch(/Seul un propriétaire/);
    await changeMemberRole(admin, analyst.id, "AUDITOR");
    expect((await listMembers(tenantId)).find((m) => m.id === analyst.id)!.role).toBe("AUDITOR");
    // un membre d'un autre espace est introuvable
    const other = await makeTenant("hors");
    expect(await err(changeMemberRole(admin, other.userId, "ANALYST"))).toMatch(/n'existe plus/);
    expect(await err(removeMember(admin, other.userId))).toMatch(/n'existe plus/);
  });
});

describe("retrait d'un membre", () => {
  it("compte, sessions et jetons « Rester connecté » supprimés ; journal conservé ; e-mail d'alerte", async () => {
    const { tenantId, actor: owner } = await makeTenant("retrait"); const m = await addUser(tenantId, "ANALYST");
    await db.insert(schema.sessions).values({ id: `s-${uniq()}`, userId: m.id, expiresAt: new Date(Date.now() + 3_600_000) });
    await db.insert(schema.rememberTokens).values({ id: newId("rmb"), userId: m.id, familyId: "fam", tokenHash: `h-${uniq()}`, expiresAt: new Date(Date.now() + 3_600_000) });
    await db.insert(schema.userIdentities).values({ id: newId("idn"), userId: m.id, provider: "google", subject: `sub-${uniq()}`, email: m.email });
    // une action passée au journal, au nom du membre
    await db.insert(schema.auditEvents).values({ id: newId("evt"), tenantId, actor: `user:${m.id}`, type: "account.login", entity: "User", entityId: m.id, summary: "Test se connecte." });
    // invitation envoyée par le membre, encore en attente
    await db.insert(schema.tenantInvitations).values({ id: newId("inv"), tenantId, email: `x-${uniq()}@test.local`, role: "ANALYST", invitedBy: m.id, tokenHash: `h-${uniq()}`, expiresAt: new Date(Date.now() + 3_600_000) });
    await removeMember(owner, m.id);
    expect((await rows(tenantId)).filter((r) => r.revokedAt !== null)).toHaveLength(1);
    expect(await db.select().from(schema.users).where(eq(schema.users.id, m.id))).toHaveLength(0);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, m.id))).toHaveLength(0);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, m.id))).toHaveLength(0);
    expect(await db.select().from(schema.userIdentities).where(eq(schema.userIdentities.userId, m.id))).toHaveLength(0);
    const events = await auditOf(tenantId);
    expect(events.some((e) => e.actor === `user:${m.id}` && e.type === "account.login")).toBe(true);
    expect(events.find((e) => e.type === "member.removed")).toMatchObject({ entityId: m.id, actor: `user:${owner.id}` });
    expect(mails.find((x) => x.to === m.email)?.subject).toMatch(/ne faites plus partie/);
    // la personne peut être réinvitée plus tard : nouveau compte
    await inviteMember(owner, { email: m.email, role: "ANALYST" });
    expect((await acceptInvitation(tokenFrom(m.email), { name: "Retour", passwordHash: "x" })).kind).toBe("joined");
  });

  it("une session ouverte avant le retrait ne donne plus rien", async () => {
    const { tenantId, actor: owner } = await makeTenant("session"); const m = await addUser(tenantId, "ANALYST");
    await createSession(m.id, { passwordVerified: true });
    expect(await getUser()).toMatchObject({ id: m.id });
    await removeMember(owner, m.id);
    expect(await getUser()).toBeNull();
  });
});

describe("droits des actions", () => {
  const form = (o: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
  it("un rôle sans members.manage est refusé et la tentative est consignée ; un OWNER passe", async () => {
    const { tenantId, actor: owner } = await makeTenant("actions");
    for (const role of ["REVENUE_MANAGER", "ANALYST", "OTA_OPERATOR", "OWNER_VIEWER", "AUDITOR"] as const) {
      jar.clear();
      const u = await addUser(tenantId, role); await createSession(u.id, { passwordVerified: true });
      expect(await inviteMemberAction(null, form({ email: `n-${uniq()}@test.local`, role: "ANALYST" })), role).toMatchObject({ error: expect.stringContaining("ne permet pas") });
      expect(await removeMemberAction(null, form({ userId: owner.id })), role).toMatchObject({ error: expect.stringContaining("ne permet pas") });
      expect(await changeMemberRoleAction(null, form({ userId: owner.id, role: "ANALYST" })), role).toMatchObject({ error: expect.stringContaining("ne permet pas") });
    }
    expect((await auditOf(tenantId)).filter((e) => e.type === "access.denied").length).toBeGreaterThanOrEqual(15);
    expect((await rows(tenantId)).length).toBe(0);
    jar.clear(); await createSession(owner.id, { passwordVerified: true });
    expect(await inviteMemberAction(null, form({ email: `ok-${uniq()}@test.local`, role: "ANALYST" }))).toMatchObject({ ok: expect.stringContaining("Invitation envoyée") });
    expect(await inviteMemberAction(null, form({ email: `ok2-${uniq()}@test.local`, role: "SUPERADMIN" }))).toMatchObject({ field: "role" });
  });

  it("limitation de débit : au-delà de 3 envois par heure vers la même adresse", async () => {
    const { actor: owner } = await makeTenant("debit"); await createSession(owner.id, { passwordVerified: true });
    const to = `limite-${uniq()}@test.local`;
    const out: (string | undefined)[] = [];
    for (let i = 0; i < 5; i++) out.push((await inviteMemberAction(null, form({ email: to, role: "ANALYST" })))?.error);
    expect(out.filter((e) => e?.includes("Trop d'invitations")).length).toBeGreaterThanOrEqual(1);
  });

  it("session rétablie par « Rester connecté » (mot de passe non vérifié) : mot de passe redemandé", async () => {
    const { actor: owner } = await makeTenant("reauth"); await createSession(owner.id, { passwordVerified: false });
    expect(await inviteMemberAction(null, form({ email: `r-${uniq()}@test.local`, role: "ANALYST" }))).toMatchObject({ reauth: true });
  });
});

describe("MFA obligatoire par rôle (MFA_REQUIRED_ROLES)", () => {
  async function factor(userId: string) {
    await db.insert(schema.userMfaFactors).values({ id: newId("mfa"), userId, secretEnc: "x", confirmedAt: new Date() });
  }
  it("défaut « none » : personne n'est bloqué", async () => {
    const { tenantId } = await makeTenant("none"); const u = await addUser(tenantId, "OWNER");
    await createSession(u.id, { passwordVerified: true });
    expect(await getUser()).toMatchObject({ id: u.id, mfaGate: false });
  });
  it("rôle concerné sans second facteur : getUser ne le voit pas, requireUser le renvoie vers la page dédiée, la sécurité reste accessible", async () => {
    process.env.MFA_REQUIRED_ROLES = "OWNER,REVENUE_MANAGER";
    const { tenantId } = await makeTenant("gate");
    const rm = await addUser(tenantId, "REVENUE_MANAGER"), analyst = await addUser(tenantId, "ANALYST");
    await createSession(rm.id, { passwordVerified: true });
    expect(await getUser()).toBeNull();
    expect(await getUserForSecurity()).toMatchObject({ id: rm.id, mfaGate: true });
    await expect(requireUser()).rejects.toThrow("REDIRECT:/securite-obligatoire");
    await expect(requireUser({ security: true })).resolves.toMatchObject({ id: rm.id });
    // une action ordinaire est elle aussi bloquée
    await expect(inviteMemberAction(null, form({ email: "a@b.cd", role: "ANALYST" }))).rejects.toThrow("REDIRECT:/securite-obligatoire");
    // rôle non concerné : libre
    jar.clear(); await createSession(analyst.id, { passwordVerified: true });
    expect(await getUser()).toMatchObject({ id: analyst.id });
  });
  it("un second facteur (application ou passkey) lève le blocage ; le compte de démonstration est exempté", async () => {
    process.env.MFA_REQUIRED_ROLES = "OWNER";
    const { tenantId } = await makeTenant("lever");
    const o = await addUser(tenantId, "OWNER");
    await createSession(o.id, { passwordVerified: true });
    expect(await getUser()).toBeNull();
    await factor(o.id);
    expect(await getUser()).toMatchObject({ id: o.id, mfaGate: false });
    const p = await addUser(tenantId, "OWNER");
    jar.clear(); await createSession(p.id, { passwordVerified: true });
    expect(await getUser()).toBeNull();
    await db.insert(schema.webauthnCredentials).values({ id: newId("pk"), userId: p.id, credentialId: `c-${uniq()}`, publicKey: "x", counter: 0, transports: [], deviceType: "singleDevice", backedUp: false, name: "Clé" } as never);
    expect(await getUser()).toMatchObject({ id: p.id });
    const demo = await addUser(tenantId, "OWNER");
    process.env.DEMO_ACCOUNT_ENABLED = "true"; process.env.DEMO_ACCOUNT_EMAIL = demo.email;
    jar.clear(); await createSession(demo.id, { passwordVerified: true });
    expect(await getUser()).toMatchObject({ id: demo.id, mfaGate: false });
  });
  function form(o: Record<string, string>) { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; }
});

