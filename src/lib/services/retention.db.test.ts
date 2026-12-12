import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { isPseudonym, pseudonym } from "@/lib/privacy/pseudonymize";
import { failure } from "@/test/errors";
import { makeProperty, makeTenant } from "@/test/db";
import { applyRetention, claimRetentionRun, latestRetentionRuns, runRetention, runRetentionTick } from "./retention";

const SECRET = "secret-de-test-assez-long-0123456789";
const NOW = new Date("2026-12-10T10:00:00Z"); // date limite : séjours partis au plus tard le 2023-12-10
const category = (r: Awaited<ReturnType<typeof applyRetention>>, key: string) => r.categories.find((c) => c.key === key)!;

/** Une livraison SuperHote « d'avant la liste blanche » : elle porte une identité, ce que l'ingestion actuelle n'écrit jamais. */
const delivery = (tenantId: string, over: Record<string, unknown>, error: string | null = null) => {
  const id = newId("whd");
  return db.insert(schema.webhookDeliveries).values({ id, tenantId, deliveryId: id, event: "reservation.created", status: "PROCESSED", error, payload: over }).then(() => id);
};
const rowOf = async (id: string) => (await db.select().from(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.id, id)))[0];

describe("tâche de conservation : rapport à blanc puis activation", () => {
  let tA: string, tB: string, oldId: string, recentId: string, otherId: string, pristine: string;
  beforeAll(async () => {
    process.env.APP_SECRET = SECRET;
    tA = (await makeTenant("A")).tenantId; tB = (await makeTenant("B")).tenantId;
    oldId = await delivery(tA, { id: 101, checkin: "2022-03-01", checkout: "2022-03-05", nights: 4, total_price: 480.5, platform_name: "Airbnb", guest: { first_name: "Marie", last_name: "Dupont", email: "marie@exemple.fr" }, guest_name: "Marie Dupont", price_details: [{ type: "cleaning_fee", label: "Ménage", total: 40 }] }, "échec pour marie@exemple.fr");
    recentId = await delivery(tA, { id: 102, checkin: "2026-11-01", checkout: "2026-11-05", nights: 4, total_price: 300, guest_name: "Jean Martin" });
    otherId = await delivery(tB, { id: 103, checkin: "2021-01-01", checkout: "2021-01-03", nights: 2, total_price: 90, guest_name: "Paul Durand" });
    pristine = await delivery(tB, { id: 104, checkin: "2021-02-01", checkout: "2021-02-03", nights: 2, total_price: 95 });
  });

  it("rapport à blanc : compte ce qu'il ferait, ne modifie RIEN (ni ligne, ni journal)", async () => {
    const before = JSON.stringify(await db.select().from(schema.webhookDeliveries).where(sql`id in (${oldId}, ${recentId}, ${otherId}, ${pristine})`));
    const auditBefore = Number((await db.execute(sql`select count(*)::int as n from audit_events`)).rows[0].n);
    const r = await applyRetention(NOW, "report");
    expect(r.mode).toBe("REPORT");
    expect(r.cutoff).toBe("2023-12-10");
    expect(category(r, "webhook_deliveries").eligible).toBeGreaterThanOrEqual(2); // la livraison de A (2022) et celle de B (2021) ; ni la récente ni la propre
    expect(r.categories.filter((c) => c.key !== "comptes_a_purger").every((c) => c.processed === 0)).toBe(true); // la purge des comptes échus ne dépend pas du mode
    expect(JSON.stringify(await db.select().from(schema.webhookDeliveries).where(sql`id in (${oldId}, ${recentId}, ${otherId}, ${pristine})`))).toBe(before);
    expect(Number((await db.execute(sql`select count(*)::int as n from audit_events`)).rows[0].n)).toBe(auditBefore);
  });

  it("le rapport ne contient aucune donnée personnelle", async () => {
    const r = await applyRetention(NOW, "report");
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/Marie|Dupont|Durand|exemple\.fr|@/);
    for (const c of r.categories) { expect(Number.isInteger(c.eligible)).toBe(true); expect(Object.keys(c).filter((k) => k !== "checkedAt").sort()).toEqual(["eligible", "key", "kind", "label", "processed"]); }
  });

  it("mode actif : identité pseudonymisée sur les séjours échus seulement ; montants, dates, nuits, canal conservés", async () => {
    const r = await applyRetention(NOW, "active");
    expect(r.mode).toBe("ACTIVE");
    expect(category(r, "webhook_deliveries").processed).toBeGreaterThanOrEqual(2);
    const old = await rowOf(oldId);
    const p = old.payload as any;
    expect(p).toMatchObject({ id: 101, checkin: "2022-03-01", checkout: "2022-03-05", nights: 4, total_price: 480.5, platform_name: "Airbnb", price_details: [{ type: "cleaning_fee", label: "Ménage", total: 40 }] });
    expect(p.guest_name).toBe(pseudonym("Marie Dupont", "name", SECRET));
    expect(isPseudonym(p.guest.email)).toBe(true);
    expect(JSON.stringify(old)).not.toMatch(/Marie|Dupont|exemple\.fr/);
    // séjour récent : intact (même nom) ; séjour sans identité : intact
    expect((await rowOf(recentId)).payload).toMatchObject({ guest_name: "Jean Martin" });
    expect((await rowOf(pristine)).payload).toEqual({ id: 104, checkin: "2021-02-01", checkout: "2021-02-03", nights: 2, total_price: 95 });
  });

  it("le même voyageur reçoit le même pseudonyme dans deux espaces : déterministe, mais sans lien lisible", async () => {
    const a = (await rowOf(oldId)).payload as any, b = (await rowOf(otherId)).payload as any;
    expect(isPseudonym(b.guest_name)).toBe(true);
    expect(b.guest_name).not.toBe(a.guest_name);
    expect(b.guest_name).toBe(pseudonym("Paul Durand", "name", SECRET));
  });

  it("idempotente : un second passage actif ne trouve plus rien à pseudonymiser et ne change aucune ligne", async () => {
    const before = JSON.stringify(await db.select().from(schema.webhookDeliveries).where(sql`id in (${oldId}, ${recentId}, ${otherId}, ${pristine})`));
    const r = await applyRetention(NOW, "active");
    expect(category(r, "webhook_deliveries")).toMatchObject({ eligible: 0, processed: 0 });
    expect(category(r, "statement_imports")).toMatchObject({ eligible: 0, processed: 0 });
    expect(JSON.stringify(await db.select().from(schema.webhookDeliveries).where(sql`id in (${oldId}, ${recentId}, ${otherId}, ${pristine})`))).toBe(before);
  });

  it("isolation : une trace par espace touché, sans donnée personnelle ; l'espace sans séjour échu n'en reçoit pas", async () => {
    const events = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.type, "retention.pseudonymized"));
    const mine = events.filter((e) => e.tenantId === tA || e.tenantId === tB);
    expect(mine.map((e) => e.tenantId).sort()).toEqual([tA, tB].sort());
    for (const e of mine) { expect(e.actor).toBe("system"); expect(`${e.summary} ${JSON.stringify(e.payload)}`).not.toMatch(/Marie|Paul|Dupont|Durand/); }
    const { tenantId: quiet } = await makeTenant("calme");
    await delivery(quiet, { id: 1, checkout: "2026-12-01", guest_name: "Récent Voyageur" });
    await applyRetention(NOW, "active");
    expect((await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, quiet))).filter((e) => e.type === "retention.pseudonymized")).toHaveLength(0);
  });

  it("relevés importés : libellés de régularisation des séjours échus pseudonymisés, montants conservés ; texte brut résiduel et inscriptions échues effacés", async () => {
    const { tenantId, userId } = await makeTenant("relevés"), propertyId = await makeProperty(tenantId);
    const line = (checkOut: string, label: string) => ({ channel: "AIRBNB", reference: "HMABC", listing: "Annonce", checkIn: checkOut, checkOut, cancelled: false, amountCents: 10000, commissionCents: 300, paymentFeeCents: null, taxWithheldCents: null, payoutCents: 9700, adjustments: [{ label, cents: -500 }], issues: [] });
    const importId = newId("stm");
    await db.insert(schema.statementImports).values({ id: importId, tenantId, propertyId, channel: "AIRBNB", lines: [line("2021-05-05", "Remboursement Marie D.") as any, line("2026-11-05", "Remboursement Récent R.") as any], ignored: {}, importedBy: userId, importedByName: "X" });
    const jobId = newId("job");
    await db.insert(schema.backgroundJobs).values({ id: jobId, tenantId, propertyId, userId, type: "STATEMENT_IMPORT", label: "Import", status: "SUCCEEDED", input: { text: "Marie Dupont;HMABC;100", listings: [] }, createdAt: new Date("2026-11-01T00:00:00Z"), finishedAt: new Date("2026-11-01T00:00:00Z") });
    const recentJob = newId("job");
    await db.insert(schema.backgroundJobs).values({ id: recentJob, tenantId, propertyId, userId, type: "STATEMENT_IMPORT", label: "Import", status: "SUCCEEDED", input: { text: "récent" }, createdAt: new Date("2026-12-09T00:00:00Z"), finishedAt: new Date("2026-12-09T00:00:00Z") });
    const signup = newId("sgc");
    await db.insert(schema.signupConfirmations).values({ id: signup, email: "ancien@exemple.fr", name: "Ancien Inscrit", passwordHash: "scrypt$x$y", tokenHash: signup, expiresAt: new Date("2026-11-01T00:00:00Z"), usedAt: new Date("2026-11-01T00:00:00Z"), createdAt: new Date("2026-11-01T00:00:00Z") });

    const oldInv = newId("inv"), freshInv = newId("inv"), pendingInv = newId("inv");
    await db.insert(schema.tenantInvitations).values([
      { id: oldInv, tenantId, email: "ancien-invite@exemple.fr", role: "ANALYST", tokenHash: oldInv, expiresAt: new Date("2026-10-01T00:00:00Z"), revokedAt: new Date("2026-10-02T00:00:00Z") },
      { id: freshInv, tenantId, email: "recent-invite@exemple.fr", role: "ANALYST", tokenHash: freshInv, expiresAt: new Date("2026-12-20T00:00:00Z"), acceptedAt: new Date("2026-12-05T00:00:00Z") },
      { id: pendingInv, tenantId, email: "en-attente@exemple.fr", role: "ANALYST", tokenHash: pendingInv, expiresAt: new Date("2026-12-20T00:00:00Z") },
    ]);
    const report = await applyRetention(NOW, "report");
    expect(category(report, "invitations_closes").eligible).toBeGreaterThanOrEqual(1);
    expect(category(report, "statement_imports").eligible).toBeGreaterThanOrEqual(1);
    expect(category(report, "releves_bruts_residuels").eligible).toBeGreaterThanOrEqual(1);
    expect(category(report, "inscriptions_echues").eligible).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(schema.signupConfirmations).where(eq(schema.signupConfirmations.id, signup))).length).toBe(1); // à blanc : rien d'effacé

    await applyRetention(NOW, "active");
    const [imp] = await db.select().from(schema.statementImports).where(eq(schema.statementImports.id, importId));
    expect(isPseudonym(imp.lines[0].adjustments[0].label)).toBe(true);
    expect(imp.lines[0].adjustments[0].cents).toBe(-500);
    expect(imp.lines[0].amountCents).toBe(10000);
    expect(imp.lines[1].adjustments[0].label).toBe("Remboursement Récent R.");
    expect((await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, jobId)))[0].input).toBeNull();
    expect((await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, recentJob)))[0].input).not.toBeNull();
    expect((await db.select().from(schema.signupConfirmations).where(eq(schema.signupConfirmations.id, signup))).length).toBe(0);
    const left = (await db.select({ id: schema.tenantInvitations.id }).from(schema.tenantInvitations).where(eq(schema.tenantInvitations.tenantId, tenantId))).map((r) => r.id);
    expect(left).not.toContain(oldInv); // close depuis plus de 30 jours : adresse supprimée
    expect(left).toEqual(expect.arrayContaining([freshInv, pendingInv])); // récente ou en attente : conservée
  });
});

describe("tables en ajout seul : contrôlées, jamais modifiées, protections intactes", () => {
  it("compte les identités échues sans toucher ni journal d'audit, ni snapshots, ni historique ; les déclencheurs refusent toujours la modification directe", async () => {
    process.env.APP_SECRET = SECRET;
    const { tenantId } = await makeTenant("ajout seul"), propertyId = await makeProperty(tenantId);
    // écritures « historiques » qui contournent les garde-fous d'écriture actuels (SQL direct), sur des dates échues
    const evt = newId("evt");
    await db.execute(sql`insert into audit_events (id, tenant_id, actor, type, entity, entity_id, summary, payload, created_at) values (${evt}, ${tenantId}, 'system', 'review.completed', 'ReviewRun', 'r1', 'Ancien événement', ${JSON.stringify({ guest_name: "Marie Dupont", montant: 12 })}::jsonb, '2020-01-01T00:00:00Z')`);
    const snap = newId("snap");
    await db.execute(sql`insert into source_snapshots (id, tenant_id, property_id, kind, source, adapter, observed_at, content_hash, payload, quality_score) values (${snap}, ${tenantId}, ${propertyId}, 'PRICING', 'PRICELABS', 'FAKE', '2020-01-01T00:00:00Z', 'h', ${JSON.stringify({ guest: { first_name: "Paul" }, prices: [1, 2] })}::jsonb, 100)`);
    const chg = newId("rch");
    await db.execute(sql`insert into reservation_changes (id, tenant_id, property_id, external_id, kind, source, after) values (${chg}, ${tenantId}, ${propertyId}, 'x1', 'CREATED', 'WEBHOOK', ${JSON.stringify({ checkOut: "2020-05-05", status: "CONFIRMED", guest_email: "a@b.fr" })}::jsonb)`);
    const snapshotOf = async () => JSON.stringify([
      (await db.execute(sql`select * from audit_events where id = ${evt}`)).rows, (await db.execute(sql`select * from source_snapshots where id = ${snap}`)).rows, (await db.execute(sql`select * from reservation_changes where id = ${chg}`)).rows]);
    const before = await snapshotOf();

    const report = await applyRetention(NOW, "active");
    expect(category(report, "audit_events").eligible).toBeGreaterThanOrEqual(1);
    expect(category(report, "source_snapshots").eligible).toBeGreaterThanOrEqual(1);
    expect(category(report, "reservation_changes").eligible).toBeGreaterThanOrEqual(1);
    for (const k of ["audit_events", "source_snapshots", "reservation_changes"]) { expect(category(report, k).kind).toBe("controle"); expect(category(report, k).processed).toBe(0); }
    expect(report.errors).toEqual([]);
    expect(await snapshotOf()).toBe(before); // pas un octet modifié

    // les protections sont toujours là
    expect(await failure(db.execute(sql`update audit_events set summary = 'x' where id = ${evt}`))).toMatch(/ajout seul/);
    expect(await failure(db.execute(sql`update source_snapshots set quality_score = 1 where id = ${snap}`))).toMatch(/ajout seul/);
    expect(await failure(db.execute(sql`delete from audit_events where id = ${evt}`))).toMatch(/ajout seul/);
  });

  it("une valeur déjà pseudonymisée ou masquée n'est pas comptée ; une identité l'est (comparaison avant/après)", async () => {
    const { tenantId } = await makeTenant("neutre");
    const put = (id: string, payload: object) => db.execute(sql`insert into audit_events (id, tenant_id, actor, type, entity, entity_id, summary, payload, created_at) values (${id}, ${tenantId}, 'system', 'review.completed', 'ReviewRun', 'r1', 'Ancien', ${JSON.stringify(payload)}::jsonb, '2019-01-01T00:00:00Z')`);
    const count = async () => category(await applyRetention(NOW, "report"), "audit_events").eligible;
    const base = await count();
    await put(newId("evt"), { guest_name: "ps_0123456789abcdef01234567", guest_email: "[masqué]", guest: { first_name: "ps_0123456789abcdef01234567" } });
    expect(await count()).toBe(base);
    await put(newId("evt"), { guest: { first_name: "Marie" } });
    expect(await count()).toBe(base + 1);
    await put(newId("evt"), { montant: 12, nights: 3, guests_count: 2 });
    expect(await count()).toBe(base + 1);
  });
});

describe("mémoire et durée bornées", () => {
  it("livraisons : lues par pages (plus d'une page), pseudonymisées par lots, marquées une fois examinées et plus relues ; rien n'est marqué en rapport à blanc", async () => {
    process.env.APP_SECRET = SECRET;
    const { tenantId } = await makeTenant("pages");
    const total = 1_130; // plus de deux pages de 500
    const mkRow = (i: number) => { const id = `whd_p_${String(i).padStart(5, "0")}_${Math.random().toString(36).slice(2, 7)}`; return { id, tenantId, deliveryId: id, event: "reservation.created", status: i % 10 === 0 ? "FAILED" : "PROCESSED", payload: { id: i, checkout: "2020-01-05", total_price: 100, guest_name: `Voyageur ${i}` } }; };
    const rows = Array.from({ length: total }, (_, i) => mkRow(i));
    for (let i = 0; i < rows.length; i += 400) await db.insert(schema.webhookDeliveries).values(rows.slice(i, i + 400));
    const mine = sql`tenant_id = ${tenantId}`;
    const count = async (where: ReturnType<typeof sql>) => Number((await db.execute(sql`select count(*)::int as n from webhook_deliveries where ${mine} and ${where}`)).rows[0].n);

    const blank = await applyRetention(NOW, "report");
    expect(category(blank, "webhook_deliveries").eligible).toBeGreaterThanOrEqual(total);
    expect(await count(sql`retention_checked_at is not null`)).toBe(0);
    expect(await count(sql`payload->>'guest_name' like 'Voyageur %'`)).toBe(total); // à blanc : rien de modifié

    const first = await applyRetention(NOW, "active");
    expect(category(first, "webhook_deliveries").processed).toBeGreaterThanOrEqual(total);
    expect(await count(sql`payload->>'guest_name' like 'Voyageur %'`)).toBe(0);
    expect(await count(sql`retention_checked_at is not null`)).toBe(total - rows.filter((r) => r.status === "FAILED").length); // les terminées seulement
    // deuxième passage : seules les livraisons en échec (pas terminées) sont relues, et elles sont déjà pseudonymisées : rien à faire
    const second = await applyRetention(NOW, "active");
    expect(category(second, "webhook_deliveries")).toMatchObject({ eligible: 0, processed: 0 });
  }, 120_000);

  it("relevés : le filtre est en SQL (seuls les relevés concernés sont lus), par pages d'au plus 50 ; idempotent", async () => {
    process.env.APP_SECRET = SECRET;
    const { tenantId, userId } = await makeTenant("relevés nombreux");
    const n = 130;
    const props = Array.from({ length: n }, (_, i) => ({ id: newId("prop"), tenantId, name: `Logement ${i}`, city: "Paris", kind: "T2", status: "ACTIVE" }));
    await db.insert(schema.properties).values(props);
    const line = (checkOut: string, label: string) => ({ channel: "AIRBNB", reference: "HM1", listing: "A", checkIn: checkOut, checkOut, cancelled: false, amountCents: 100, commissionCents: 3, paymentFeeCents: null, taxWithheldCents: null, payoutCents: 97, adjustments: [{ label, cents: -5 }], issues: [] });
    await db.insert(schema.statementImports).values(props.map((p, i) => ({ id: newId("stm"), tenantId, propertyId: p.id, channel: "AIRBNB", lines: [line(i % 2 ? "2021-01-01" : "2026-11-01", "Régularisation Jean Dupont") as any], ignored: {}, importedBy: userId, importedByName: "X" })));
    const concerned = n / 2;
    const blank = await applyRetention(NOW, "report");
    expect(category(blank, "statement_imports").eligible).toBeGreaterThanOrEqual(concerned);
    const run = await applyRetention(NOW, "active");
    expect(category(run, "statement_imports").processed).toBeGreaterThanOrEqual(concerned);
    const labels = (await db.select({ l: schema.statementImports.lines }).from(schema.statementImports).where(eq(schema.statementImports.tenantId, tenantId))).map((r) => r.l[0].adjustments[0].label);
    expect(labels.filter((l) => isPseudonym(l))).toHaveLength(concerned);
    expect(labels.filter((l) => l === "Régularisation Jean Dupont")).toHaveLength(n - concerned); // séjours récents : intacts
    expect(category(await applyRetention(NOW, "active"), "statement_imports")).toMatchObject({ eligible: 0, processed: 0 });
  }, 120_000);

  it("contrôles des tables en ajout seul : par tranches, et la valeur est reprise pendant 7 jours (un seul comptage réel par semaine)", async () => {
    process.env.APP_SECRET = SECRET;
    const first = await runRetention(new Date());
    const c1 = first.report!.categories.find((c) => c.key === "audit_events")!;
    expect(c1.checkedAt).toBeDefined();
    const again = await runRetention(new Date(Date.now() + 5_000));
    const c2 = again.report!.categories.find((c) => c.key === "audit_events")!;
    expect(c2.checkedAt).toBe(c1.checkedAt); // repris, pas recompté
    expect(c2.eligible).toBe(c1.eligible);
    // au-delà de 7 jours : recompté
    const later = await applyRetention(new Date(Date.now() + 8 * 86_400_000), "report", { previous: { audit_events: { eligible: 999, checkedAt: c1.checkedAt! } } });
    expect(category(later, "audit_events").eligible).not.toBe(999);
  });

  it("tâche `retention` : un passage par jour, une erreur levée (battement en erreur) si le passage échoue", async () => {
    await db.delete(schema.retentionRuns); // le verrou quotidien dépend des passages précédents
    try {
      expect(await runRetentionTick(new Date())).toMatchObject({ ran: 1, errors: 0 });
      expect(await runRetentionTick(new Date())).toEqual({ ran: 0, purged: 0, errors: 0 }); // déjà fait aujourd'hui
      await db.delete(schema.retentionRuns);
      const saved = process.env.APP_SECRET; delete process.env.APP_SECRET;
      process.env.RETENTION_MODE = "active";
      try { await expect(runRetentionTick(new Date())).rejects.toThrow(/passage en échec/); }
      finally { process.env.APP_SECRET = saved; delete process.env.RETENTION_MODE; }
    } finally { await db.delete(schema.retentionRuns); }
  });
});

describe("passages planifiés : verrou, battement de cœur, mode, échec sûr", () => {
  it("un passage est enregistré (début, battement de cœur, fin, rapport) ; en l'absence de RETENTION_MODE : rapport seul", async () => {
    process.env.APP_SECRET = SECRET;
    delete process.env.RETENTION_MODE;
    const r = await runRetention(NOW);
    expect(r.ok).toBe(true);
    const [row] = await db.select().from(schema.retentionRuns).where(eq(schema.retentionRuns.id, r.id));
    expect(row.mode).toBe("REPORT");
    expect(row.finishedAt).not.toBeNull();
    expect(+row.heartbeatAt).toBeGreaterThanOrEqual(+row.startedAt);
    expect((row.report as any).mode).toBe("REPORT");
    expect((await latestRetentionRuns(3, new Date())).runs.length).toBeGreaterThan(0);
  });

  it("une valeur inconnue de RETENTION_MODE n'active jamais : rapport seul, signalé", async () => {
    process.env.RETENTION_MODE = "true";
    try {
      const r = await runRetention(NOW);
      expect((r.report as any).mode).toBe("REPORT");
      expect((r.report as any).modeInvalid).toBe(true);
    } finally { delete process.env.RETENTION_MODE; }
  });

  it("verrou : deux passages ne partent pas ensemble ; un autre mode part tout de suite", async () => {
    const later = new Date(Date.now() + 40 * 86_400_000); // loin des passages précédents
    const first = await claimRetentionRun(later, "report");
    expect(first).not.toBeNull();
    expect(await claimRetentionRun(later, "report")).toBeNull(); // un passage en cours (battement récent)
    await db.update(schema.retentionRuns).set({ finishedAt: later, ok: true }).where(eq(schema.retentionRuns.id, first!));
    expect(await claimRetentionRun(new Date(+later + 3_600_000), "report")).toBeNull(); // réussi il y a 1 h : rien avant 24 h
    expect(await claimRetentionRun(new Date(+later + 3_600_000), "active")).not.toBeNull(); // activation : sans attendre
    expect(await claimRetentionRun(new Date(+later + 25 * 3_600_000), "report")).not.toBeNull();
  });

  it("actif sans clé de pseudonymisation : échec enregistré, aucune donnée de voyageur modifiée", async () => {
    const id = await delivery((await makeTenant("sans clé")).tenantId, { id: 7, checkout: "2020-01-01", guest_name: "Garde Moi" });
    const saved = process.env.APP_SECRET; delete process.env.APP_SECRET;
    try {
      const r = await runRetention(NOW, { mode: "active", secret: "" });
      expect(r.ok).toBe(false);
      const [row] = await db.select().from(schema.retentionRuns).where(eq(schema.retentionRuns.id, r.id));
      expect(row.ok).toBe(false);
      expect(row.error).toMatch(/APP_SECRET/);
      expect((await rowOf(id)).payload).toMatchObject({ guest_name: "Garde Moi" });
    } finally { process.env.APP_SECRET = saved; }
  });
});
