import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { hashPassword } from "@/lib/auth";
import { ACCOUNT_DELETION_GRACE_DAYS } from "@/lib/privacy/retention";
import { failure } from "@/test/errors";
import { makeProperty, makeTenant } from "@/test/db";
import { cancelDeletionByToken, cancelDeletionOnLogin, deletionTokenValid, dueDeletions, pendingDeletionOf, purgeAccount, requestAccountDeletion, tenantsPendingDeletion } from "./account-deletion";
import { applyRetention } from "./retention";
import { seedDemo } from "./seed";

const SECRET = "secret-de-test-assez-long-0123456789";
const T0 = new Date("2026-12-10T10:00:00Z");
const day = 86_400_000;

async function account(label: string) {
  const t = await makeTenant(label);
  const email = `${label.toLowerCase().replace(/\W/g, "")}-${t.userId}@exemple.test`, name = `Prénom ${label}`;
  await db.update(schema.users).set({ email, name, passwordHash: hashPassword("mot-de-passe-solide-1") }).where(eq(schema.users.id, t.userId));
  await db.update(schema.tenants).set({ name: `Société ${label}` }).where(eq(schema.tenants.id, t.tenantId));
  return { ...t, email, name, user: { id: t.userId, name, email, tenantId: t.tenantId } };
}
const tokenOf = async (userId: string) => (await pendingDeletionOf(userId))!;
const tenantRows = async (tenantId: string) => {
  const r = await db.execute(sql`select table_name from information_schema.columns where table_schema = current_schema() and column_name = 'tenant_id' and table_name not in ('audit_events', 'account_deletions') order by table_name`);
  const out: Record<string, number> = {};
  for (const { table_name } of r.rows as { table_name: string }[]) { const n = Number((await db.execute(sql`select count(*)::int as n from ${sql.raw('"' + table_name + '"')} where tenant_id = ${tenantId}`)).rows[0].n); if (n) out[table_name] = n; }
  return out;
};

beforeAll(() => { process.env.APP_SECRET = SECRET; });

describe("demande de suppression", () => {
  it("enregistre la demande, ferme sessions et appareils, consigne l'événement sans donnée personnelle ; une seule demande en attente", async () => {
    const a = await account("Demande");
    await db.insert(schema.sessions).values({ id: newId("ses"), userId: a.userId, expiresAt: new Date(Date.now() + day) });
    await db.insert(schema.rememberTokens).values({ id: newId("rem"), userId: a.userId, familyId: "f", tokenHash: newId("h"), expiresAt: new Date(Date.now() + day) });
    const r = await requestAccountDeletion(a.user, T0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(+r.purgeAt).toBe(+T0 + ACCOUNT_DELETION_GRACE_DAYS * day);
    expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, a.userId))).toHaveLength(0);
    expect(await db.select().from(schema.rememberTokens).where(eq(schema.rememberTokens.userId, a.userId))).toHaveLength(0);
    const [evt] = (await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, a.tenantId))).filter((e) => e.type === "account.deletion_requested");
    expect(evt.actor).toBe(`user:${a.userId}`);
    expect(`${evt.summary} ${JSON.stringify(evt.payload)}`).not.toContain(a.name);
    const again = await requestAccountDeletion(a.user, T0);
    expect(again.ok).toBe(false);
    expect((await tenantsPendingDeletion()).has(a.tenantId)).toBe(true);
  });

  it("annulation par une reconnexion : le compte est rétabli, tracé, et une nouvelle demande reste possible", async () => {
    const a = await account("Reconnexion");
    await requestAccountDeletion(a.user);
    expect(await cancelDeletionOnLogin(a.userId)).toBe(true);
    expect(await pendingDeletionOf(a.userId)).toBeNull();
    expect((await tenantsPendingDeletion()).has(a.tenantId)).toBe(false);
    expect(await cancelDeletionOnLogin(a.userId)).toBe(false); // rien à annuler
    const events = (await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, a.tenantId))).map((e) => e.type);
    expect(events).toContain("account.deletion_cancelled");
    expect((await requestAccountDeletion(a.user)).ok).toBe(true);
  });

  it("annulation par le lien : jeton à usage unique, lecture sans effet, jeton inconnu refusé", async () => {
    const a = await account("Lien");
    // le jeton n'est connu que par l'e-mail : on le recrée comme la demande (hash seul en base)
    const { generateToken } = await import("@/lib/password-reset");
    const { token, hash } = generateToken();
    await db.insert(schema.accountDeletions).values({ id: newId("del"), tenantId: a.tenantId, userId: a.userId, purgeAt: new Date(Date.now() + 10 * day), cancelTokenHash: hash });
    expect(await deletionTokenValid(token)).not.toBeNull();
    expect(await pendingDeletionOf(a.userId)).not.toBeNull(); // la lecture n'annule rien
    expect(await cancelDeletionByToken("x".repeat(43))).toBe(false);
    expect(await cancelDeletionByToken("pas un jeton")).toBe(false);
    expect(await cancelDeletionByToken(token)).toBe(true);
    expect(await cancelDeletionByToken(token)).toBe(false);
    expect(await deletionTokenValid(token)).toBeNull();
    expect(await pendingDeletionOf(a.userId)).toBeNull();
  });

  it("un lien échu n'annule plus rien (la purge est due)", async () => {
    const a = await account("Échu");
    const { generateToken } = await import("@/lib/password-reset");
    const { token, hash } = generateToken();
    await db.insert(schema.accountDeletions).values({ id: newId("del"), tenantId: a.tenantId, userId: a.userId, purgeAt: new Date(Date.now() - day), cancelTokenHash: hash });
    expect(await cancelDeletionByToken(token)).toBe(false);
    expect(await cancelDeletionOnLogin(a.userId)).toBe(false);
  });
});

describe("purge définitive après 30 jours", () => {
  it("refusée tant que le délai de grâce court, ou si la demande est annulée", async () => {
    const a = await account("Grâce");
    await requestAccountDeletion(a.user, T0);
    const d = await tokenOf(a.userId);
    expect(await purgeAccount(d.id, new Date(+T0 + 29 * day))).toEqual({ purged: false, reason: "délai de grâce en cours" });
    expect((await db.select().from(schema.tenants).where(eq(schema.tenants.id, a.tenantId))).length).toBe(1);
    await cancelDeletionOnLogin(a.userId);
    expect(await purgeAccount(d.id, new Date(+T0 + 31 * day))).toEqual({ purged: false, reason: "demande annulée" });
  });

  it("efface l'espace entier (snapshots immuables, rapports, tables sans clé étrangère compris), garde l'audit sans nom ni adresse, laisse les autres espaces intacts", async () => {
    const a = await account("Purge"), b = await account("Voisin");
    await seedDemo(a.tenantId); await seedDemo(b.tenantId);
    const prop = await makeProperty(a.tenantId, "Chez Purge");
    await db.insert(schema.owners).values({ id: newId("own"), tenantId: a.tenantId, name: "Claire Propriétaire", email: "claire@proprio.test", notes: "x" });
    await db.insert(schema.llmCredentials).values({ tenantId: a.tenantId, provider: "anthropic", apiKeyEnc: "v1.x.y.z", keyHint: "••••1234" });
    await db.insert(schema.chatMessages).values({ id: newId("msg"), tenantId: a.tenantId, agentId: "direction", role: "user", content: "bonjour" });
    await db.execute(sql`insert into source_snapshots (id, tenant_id, property_id, kind, source, adapter, observed_at, content_hash, payload, quality_score) values (${newId("snap")}, ${a.tenantId}, ${prop}, 'PRICING', 'PRICELABS', 'FAKE', now(), 'h', '{}'::jsonb, 100)`);
    await db.insert(schema.signupConfirmations).values({ id: newId("sgc"), email: a.email.toUpperCase(), name: a.name, passwordHash: "scrypt$x$y", tokenHash: newId("h"), expiresAt: new Date(Date.now() + day), usedAt: new Date() });
    // journal : le nom et l'adresse de la personne, d'un propriétaire, dans le résumé et dans le détail ; une trace d'un autre espace qui cite aussi un nom
    await recordAudit(db, { tenantId: a.tenantId, actor: `user:${a.userId}`, type: "owner.created", entity: "Owner", entityId: "o1", summary: `${a.name} crée le propriétaire Claire Propriétaire (claire@proprio.test).`, payload: { name: "Claire Propriétaire", by: a.email, montant: 12 } });
    await recordAudit(db, { tenantId: a.tenantId, actor: `user:${a.userId}`, type: "tenant.renamed", entity: "Tenant", entityId: a.tenantId, summary: `${a.name} renomme l'espace en « Société Purge ».` });
    await recordAudit(db, { tenantId: b.tenantId, actor: `user:${b.userId}`, type: "account.login", entity: "User", entityId: b.userId, summary: `${b.name} se connecte.` });
    const voisinBefore = await tenantRows(b.tenantId);

    await requestAccountDeletion(a.user, T0);
    const auditBefore = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, a.tenantId));
    const d = await tokenOf(a.userId);
    const r = await purgeAccount(d.id, new Date(+T0 + 31 * day));
    expect(r).toMatchObject({ purged: true, tenantDeleted: true });

    // plus rien de l'espace, nulle part (hors journal d'audit et preuve)
    expect(await tenantRows(a.tenantId)).toEqual({});
    expect(await db.select().from(schema.users).where(eq(schema.users.id, a.userId))).toHaveLength(0);
    expect(await db.select().from(schema.tenants).where(eq(schema.tenants.id, a.tenantId))).toHaveLength(0);
    expect(await db.select().from(schema.signupConfirmations).where(sql`lower(email) = lower(${a.email})`)).toHaveLength(0);
    // le journal reste (aucun événement perdu), sans nom ni adresse ; auteur, type, objet et date inchangés
    const after = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, a.tenantId));
    expect(after.length).toBe(auditBefore.length + 1); // + « account.purged »
    const text = JSON.stringify(after.map((e) => [e.summary, e.payload]));
    for (const secret of [a.name, a.email, "Claire", "claire@proprio.test", "Société Purge"]) expect(text, secret).not.toContain(secret);
    expect(text).toContain("[compte supprimé]");
    for (const e0 of auditBefore) {
      const e1 = after.find((e) => e.id === e0.id)!;
      expect([e1.actor, e1.type, e1.entity, e1.entityId, +e1.createdAt]).toEqual([e0.actor, e0.type, e0.entity, e0.entityId, +e0.createdAt]);
    }
    expect(after.find((e) => e.type === "owner.created")!.payload).toMatchObject({ montant: 12 });
    const purged = after.find((e) => e.type === "account.purged")!;
    expect(purged.actor).toBe("system");
    expect(JSON.stringify(purged)).not.toContain(a.name);
    // preuve de purge, jeton effacé
    const [proof] = await db.select().from(schema.accountDeletions).where(eq(schema.accountDeletions.id, d.id));
    expect(proof.purgedAt).not.toBeNull(); expect(proof.cancelTokenHash).toBeNull();
    // isolation : l'espace voisin est intact, son journal aussi (nom conservé)
    expect(await tenantRows(b.tenantId)).toEqual(voisinBefore);
    expect(JSON.stringify((await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, b.tenantId))).map((e) => e.summary))).toContain(b.name);
    // idempotente : rejouée, la purge ne fait plus rien
    expect(await purgeAccount(d.id, new Date(+T0 + 32 * day))).toEqual({ purged: false, reason: "déjà purgée" });
  });

  it("la purge ne rouvre aucune brèche : le journal reste en ajout seul (UPDATE direct, DELETE et TRUNCATE refusés, même après la fonction de pseudonymisation)", async () => {
    const a = await account("Brèche");
    const id = await recordAudit(db, { tenantId: a.tenantId, actor: "system", type: "review.completed", entity: "ReviewRun", entityId: "r", summary: `Écrit par ${a.name}` });
    expect(await failure(db.execute(sql`update audit_events set summary = 'falsifié' where id = ${id}`))).toMatch(/ajout seul/);
    expect(await failure(db.execute(sql`update audit_events set summary = 'falsifié' where id = ${id}`))).toMatch(/UPDATE refusé/);
    // la fonction, elle, ne réécrit que le texte d'un espace
    const n = (await db.execute(sql`select ns_rgpd_pseudonymize_audit(${a.tenantId}, ARRAY[${a.name}]::text[], '[compte supprimé]') as n`)).rows[0].n;
    expect(Number(n)).toBe(1);
    const [row] = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.id, id));
    expect(row.summary).toBe("Écrit par [compte supprimé]");
    expect(await failure(db.execute(sql`update audit_events set summary = 'falsifié' where id = ${id}`))).toMatch(/ajout seul/);
    expect(await failure(db.execute(sql`delete from audit_events where id = ${id}`))).toMatch(/ajout seul/);
    expect(await failure(db.execute(sql`truncate audit_events`))).toMatch(/ajout seul/);
    // espace obligatoire, textes trop courts ignorés
    expect(await failure(db.execute(sql`select ns_rgpd_pseudonymize_audit('', ARRAY['abc']::text[], 'x')`))).toMatch(/espace obligatoire/);
    expect(Number((await db.execute(sql`select ns_rgpd_pseudonymize_audit(${a.tenantId}, ARRAY['ab', '  ']::text[], 'x') as n`)).rows[0].n)).toBe(0);
  });

  it("la tâche de conservation ne purge qu'en mode actif, et seulement les comptes échus", async () => {
    const due = await account("Échéance"), notYet = await account("Pas encore"), cancelled = await account("Annulé");
    await requestAccountDeletion(due.user, new Date(Date.now() - 31 * day));
    await requestAccountDeletion(notYet.user, new Date(Date.now() - 5 * day));
    await requestAccountDeletion(cancelled.user, new Date(Date.now() - 2 * day)); await cancelDeletionOnLogin(cancelled.userId);
    const exists = async (t: string) => (await db.select().from(schema.tenants).where(eq(schema.tenants.id, t))).length;

    const report = await applyRetention(new Date(), "report");
    expect(report.categories.find((c) => c.key === "comptes_a_purger")).toMatchObject({ processed: 0 });
    expect(report.categories.find((c) => c.key === "comptes_a_purger")!.eligible).toBeGreaterThanOrEqual(1);
    expect(report.categories.find((c) => c.key === "comptes_en_attente")!.eligible).toBeGreaterThanOrEqual(1);
    expect(await exists(due.tenantId)).toBe(1); // à blanc : rien n'est purgé
    expect((await dueDeletions(new Date())).some((d) => d.tenantId === due.tenantId)).toBe(true);

    const active = await applyRetention(new Date(), "active");
    expect(active.categories.find((c) => c.key === "comptes_a_purger")!.processed).toBeGreaterThanOrEqual(1);
    expect(await exists(due.tenantId)).toBe(0);
    expect(await exists(notYet.tenantId)).toBe(1);
    expect(await exists(cancelled.tenantId)).toBe(1);
    expect(active.errors).toEqual([]);
    // idempotente
    expect((await applyRetention(new Date(), "active")).categories.find((c) => c.key === "comptes_a_purger")).toMatchObject({ eligible: 0, processed: 0 });
  });
});
