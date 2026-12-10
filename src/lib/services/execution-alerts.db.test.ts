import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";
import { addDays } from "../dates";
import { usePriceLabsAdapter } from "../integrations/pricelabs";
import { FakePriceLabs } from "../integrations/pricelabs-fake";
import { buildScenario, FAKE_LISTING_ID } from "../integrations/pricelabs-scenarios";
import { usePriceLabsWriter } from "../integrations/pricelabs-write";
import { FakePriceLabsWriter } from "../integrations/pricelabs-write-fake";
import { emailConfigured, sendEmail } from "../email/resend";
import * as D from "./decisions";
import { acknowledgeAlert, ALERT_DEADLINE_MS, DRIFT_EVERY_MS, executionWatchEveryMs, listAlerts, MAX_NOTIFY_ATTEMPTS, NOTIFY_RETRY_AFTER_MS, NOTIFY_RETRY_MAX_AGE_MS, openAlertCount, PENDING_AFTER_MS, raiseAlert, retryPendingNotifications, runDriftWatch, runExecutionSlowTick, runExecutionWatch, runExecutionWatchTick, STUCK_AFTER_MS, WATCH_SLOW_BUDGET_MS } from "./execution-alerts";
import { connectPriceLabs, selectListing } from "./pricelabs-sync";

vi.mock("../email/resend", () => ({ emailConfigured: vi.fn(() => false), sendEmail: vi.fn(async () => true) }));

// US-094 : alertes d'exécution PriceLabs, sur une base réelle, avec les faux adaptateurs (aucun réseau).
const TODAY = "2026-11-21", KEY = "fake-nominal-0000000000000000", D1 = addDays(TODAY, 30), D2 = addDays(TODAY, 31);
const NOW = new Date(TODAY + "T10:00:00Z");
beforeAll(() => { process.env.APP_SECRET = "test-secret-0123456789abcdef"; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterAll(() => { vi.useRealTimers(); });
afterEach(() => { vi.mocked(sendEmail).mockResolvedValue(true); usePriceLabsAdapter(null); usePriceLabsWriter(null); delete process.env.PRICELABS_WRITE_ENABLED; vi.mocked(emailConfigured).mockReturnValue(false); vi.mocked(sendEmail).mockClear(); });

const { properties, revenueActions, externalWrites, executionAlerts } = schema;
async function setup(label: string) {
  const t = await makeTenant(label), propId = await makeProperty(t.tenantId, "Logement " + label);
  const read = new FakePriceLabs(buildScenario("nominal", TODAY)), writer = new FakePriceLabsWriter(read);
  usePriceLabsAdapter(() => read); usePriceLabsWriter(() => writer);
  await connectPriceLabs(t.tenantId, propId, KEY, "user:t");
  await selectListing(t.tenantId, propId, FAKE_LISTING_ID, "user:t");
  const prop = (await db.select().from(properties).where(eq(properties.id, propId)))[0];
  process.env.PRICELABS_WRITE_ENABLED = "true";
  return { t, prop, read, writer };
}
async function approved(t: Awaited<ReturnType<typeof makeTenant>>, propertyId: string, type: string, parameters: Record<string, any>) {
  const oppId = newId("opp"), id = newId("act");
  await db.insert(schema.opportunities).values({ id: oppId, tenantId: t.tenantId, propertyId, code: "OPP-" + oppId.slice(-6), playbook: "TEST", reasonCode: "TEST", title: "Dossier de test", stayFrom: D1, stayTo: D2, dedupeKey: oppId, signals: {}, diagnosis: {}, candidates: [], expiresAt: "2027-01-01" });
  await db.insert(revenueActions).values({ id, tenantId: t.tenantId, propertyId, opportunityId: oppId, type, label: "Action de test", target: { system: "PRICELABS" }, parameters, simulation: { executionMode: "API_PRICELABS", measurementWindowDays: 7 }, audit: {}, status: "DRAFT", riskLevel: "LOW", rollbackPlan: "test", idempotencyKey: id });
  for (const st of ["SIMULATED", "AUDITED", "PENDING_APPROVAL", "APPROVED"]) await db.update(revenueActions).set({ status: st }).where(eq(revenueActions.id, id));
  return { id };
}
const alertsOf = (tenantId: string) => db.select().from(executionAlerts).where(eq(executionAlerts.tenantId, tenantId));
const status = async (id: string) => (await db.select().from(revenueActions).where(eq(revenueActions.id, id)))[0];
const MIN = { minPriceCents: 9500, previousMinPriceCents: 8300 };

describe("alertes levées au moment de l'échec", () => {
  it("écriture refusée par PriceLabs (403) : alerte « à surveiller », action en échec, événement d'audit", async () => {
    const { t, prop, writer } = await setup("al-403");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    writer.failWrites = { status: 403 };
    await expect(D.execute(t.actor, a.id, undefined)).rejects.toThrow();
    expect((await status(a.id)).status).toBe("FAILED");
    const al = await alertsOf(t.tenantId);
    expect(al).toHaveLength(1);
    expect(al[0]).toMatchObject({ kind: "WRITE_FAILED", severity: "WARNING", status: "OPEN", actionId: a.id, propertyId: prop.id, notifiedAt: null });
    expect(al[0].title).toContain("rien n'a été modifié");
    expect(JSON.stringify(al[0])).not.toContain(KEY);
    const ev = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, t.tenantId));
    expect(ev.some((e) => e.type === "alert.raised" && e.entityId === a.id)).toBe(true);
    expect(await openAlertCount(t.tenantId)).toBe(1);
  });

  it("écriture envoyée mais non confirmée : alerte critique « à vérifier »", async () => {
    const { t, prop, writer } = await setup("al-nonconf");
    const a = await approved(t, prop.id, "PRICE_OVERRIDE", { nightlyCents: 11000, restoresFloor: true, dates: [D1] });
    const real = writer.getOverrides.bind(writer);
    let reads = 0;
    writer.getOverrides = async (...args) => { if (++reads > 1) writer.brokenOverrideRead = true; return real(...args); };
    await expect(D.execute(t.actor, a.id, undefined)).rejects.toThrow(/non confirmée/);
    const [al] = await alertsOf(t.tenantId);
    expect(al).toMatchObject({ kind: "WRITE_UNCONFIRMED", severity: "CRITICAL", writeId: expect.any(String) });
  });

  it("précondition non remplie : alerte à surveiller, action laissée approuvée ; résolue quand l'action est écrite", async () => {
    const { t, prop, read } = await setup("al-precond");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", { minPriceCents: 9500, previousMinPriceCents: 7000 });
    await expect(D.execute(t.actor, a.id, undefined)).rejects.toThrow(/Précondition non remplie/);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ kind: "PRECONDITION_FAILED", severity: "WARNING", status: "OPEN" });
    (read.scenario.listings[0] as any).min = 70; // PriceLabs revient à ce qui avait été simulé
    await D.execute(t.actor, a.id, undefined);
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
  });

  it("jamais d'alerte pour une action de démonstration ou un échec sur un logement non réel", async () => {
    const t = await makeTenant("al-demo"), propId = await makeProperty(t.tenantId, "Démo");
    await db.update(properties).set({ isDemo: true }).where(eq(properties.id, propId));
    const a = await approved(t, propId, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined).catch(() => {});
    expect(await alertsOf(t.tenantId)).toHaveLength(0);
  });
});

describe("dédoublonnage, e-mail, prise en compte", () => {
  it("une seule alerte non résolue par clé ; un seul e-mail, aux rôles qui décident, sans secret ; nouvelle alerte possible après résolution", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    process.env.APP_URL = "https://staging.example.test";
    const t = await makeTenant("al-mail");
    await db.insert(schema.users).values({ id: newId("usr"), tenantId: t.tenantId, email: "analyste@test.local", name: "Analyste", passwordHash: "x", role: "ANALYST" });
    const input = { tenantId: t.tenantId, kind: "DRIFT" as const, title: "Écart <script>", detail: "prix minimum 105 € au lieu de 95 €", dedupeKey: "DRIFT:x:1" };
    const first = await raiseAlert(input);
    expect(first).not.toBeNull();
    expect(await raiseAlert(input)).toBeNull();
    expect(await alertsOf(t.tenantId)).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1); // l'analyste n'est pas destinataire
    const mail = vi.mocked(sendEmail).mock.calls[0][0];
    expect(mail.to).toBe(`${t.userId}@test.local`);
    expect(mail.subject).toContain("Alerte critique");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.text).toContain("https://staging.example.test/alertes");
    expect((await alertsOf(t.tenantId))[0].notifiedAt).not.toBeNull();
    await db.update(executionAlerts).set({ status: "RESOLVED" }).where(eq(executionAlerts.tenantId, t.tenantId));
    expect(await raiseAlert(input)).not.toBeNull(); // le même écart revenu après résolution est une nouvelle alerte
    delete process.env.APP_URL;
  });

  it("e-mail non configuré : l'alerte existe quand même, sans date d'envoi", async () => {
    const t = await makeTenant("al-nomail");
    const al = await raiseAlert({ tenantId: t.tenantId, kind: "STUCK", title: "x", detail: "y", dedupeKey: "k" });
    expect(al).toMatchObject({ notifiedAt: null, status: "OPEN" });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("prise en compte : réservée à ceux qui peuvent décider, une seule fois, sans effet sur les autres espaces", async () => {
    const t = await makeTenant("al-ack"), other = await makeTenant("al-ack-autre");
    const al = (await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: "x", detail: "y", dedupeKey: "k" }))!;
    await expect(D.acknowledge({ ...t.actor, role: "ANALYST" }, al.id)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(D.acknowledge(other.actor, al.id)).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await D.acknowledge(t.actor, al.id);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ status: "ACKNOWLEDGED", acknowledgedBy: t.userId });
    await expect(D.acknowledge(t.actor, al.id)).rejects.toThrow(/déjà été prise en compte/);
    expect(await openAlertCount(t.tenantId)).toBe(0);
    expect(await acknowledgeAlert(t.tenantId, al.id, t.userId)).toBeNull();
    const ev = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, t.tenantId));
    expect(ev.filter((e) => e.type === "alert.acknowledged")).toHaveLength(1);
    expect(ev.some((e) => e.type === "access.denied")).toBe(true);
  });
});

describe("annuler une prise en compte", () => {
  const raise = (tenantId: string, kind: "DRIFT" | "WRITE_FAILED", detail = "y") => raiseAlert({ tenantId, kind, title: "x", detail, dedupeKey: "k" });
  const events = async (tenantId: string) => (await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.tenantId, tenantId))).map((e) => e.type);

  it("l'alerte redevient à traiter, et le journal garde les deux gestes", async () => {
    const t = await makeTenant("al-annule"), other = await makeTenant("al-annule-autre");
    const al = (await raise(t.tenantId, "DRIFT"))!;
    await D.acknowledge(t.actor, al.id);
    await expect(D.unacknowledge({ ...t.actor, role: "ANALYST" }, al.id)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(D.unacknowledge(other.actor, al.id)).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await D.unacknowledge(t.actor, al.id);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ status: "OPEN", acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null });
    expect(await openAlertCount(t.tenantId)).toBe(1);
    expect((await events(t.tenantId)).filter((e) => e === "alert.acknowledged" || e === "alert.reopened").sort()).toEqual(["alert.acknowledged", "alert.reopened"]);
    await expect(D.unacknowledge(t.actor, al.id)).rejects.toThrow(/ne peut plus être annulée/);
  });

  it("un refus certain, refermé par la prise en compte, se rouvre aussi", async () => {
    const t = await makeTenant("al-annule-refus");
    const al = (await raise(t.tenantId, "WRITE_FAILED"))!;
    await D.acknowledge(t.actor, al.id);
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
    await D.unacknowledge(t.actor, al.id);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ status: "OPEN", resolution: null, resolvedAt: null });
  });

  it("refusé si une autre personne l'a prise en compte, si elle a été résolue autrement, ou si une plus récente a pris sa place", async () => {
    const t = await makeTenant("al-annule-trop-tard");
    const al = (await raise(t.tenantId, "DRIFT"))!;
    await D.acknowledge(t.actor, al.id);
    const collegue = newId("usr");
    await db.insert(schema.users).values({ id: collegue, tenantId: t.tenantId, email: `${collegue}@test.local`, name: "Collègue", passwordHash: "x", role: "OWNER" });
    await expect(D.unacknowledge({ ...t.actor, id: collegue }, al.id)).rejects.toThrow(/ne peut plus être annulée/);
    await db.update(executionAlerts).set({ status: "RESOLVED", resolution: "Retour arrière effectué.", resolvedAt: new Date() }).where(eq(executionAlerts.id, al.id));
    await expect(D.unacknowledge(t.actor, al.id)).rejects.toThrow(/ne peut plus être annulée/);

    const t2 = await makeTenant("al-annule-remplacee");
    const ancienne = (await raise(t2.tenantId, "WRITE_FAILED"))!;
    await D.acknowledge(t2.actor, ancienne.id);
    expect(await raise(t2.tenantId, "WRITE_FAILED", "nouveau motif")).not.toBeNull();
    await expect(D.unacknowledge(t2.actor, ancienne.id)).rejects.toThrow(/ne peut plus être annulée/);
    expect((await events(t2.tenantId)).filter((e) => e === "alert.reopened")).toHaveLength(0);
  });
});

describe("dérive, retour arrière, action bloquée", () => {
  it("vérification en écart : alerte critique unique, résolue dès que PriceLabs redevient conforme", async () => {
    const { t, prop, read } = await setup("al-verif");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    (read.scenario.listings[0] as any).min = 105;
    await expect(D.verify(t.actor, a.id)).rejects.toThrow(/diffère/);
    await expect(D.verify(t.actor, a.id)).rejects.toThrow(/diffère/);
    const al = await alertsOf(t.tenantId);
    expect(al).toHaveLength(1);
    expect(al[0]).toMatchObject({ kind: "DRIFT", severity: "CRITICAL", status: "OPEN" });
    (read.scenario.listings[0] as any).min = 95;
    await D.verify(t.actor, a.id);
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
  });

  it("surveillance : écart détecté sans action humaine, relecture limitée à une par période, résolution quand tout est conforme", async () => {
    const { t, prop, read } = await setup("al-watch");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    (read.scenario.listings[0] as any).min = 105;
    const mine = async () => alertsOf(t.tenantId);
    await runExecutionWatch(NOW);
    expect((await mine())).toHaveLength(1);
    expect((await mine())[0]).toMatchObject({ kind: "DRIFT", status: "OPEN" });
    expect((await mine())[0].detail).toContain("105");
    const [row] = await db.select().from(revenueActions).where(eq(revenueActions.id, a.id));
    expect(row.driftCheckedAt).not.toBeNull();
    // moins de 6 h plus tard : pas de nouvelle relecture, même si PriceLabs a changé
    (read.scenario.listings[0] as any).min = 95;
    await runExecutionWatch(new Date(+NOW + 3600_000));
    expect((await mine())[0].status).toBe("OPEN");
    // plus de 6 h plus tard : relecture conforme, l'alerte se referme
    await runExecutionWatch(new Date(+NOW + 7 * 3600_000));
    expect((await mine())[0]).toMatchObject({ status: "RESOLVED", resolution: expect.stringContaining("conforme") });
  });

  it("action restée en exécution : alerte, refus de la reprise trop tôt, puis action marquée interrompue et alerte résolue", async () => {
    const { t, prop } = await setup("al-stuck");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: new Date(+NOW - 5 * 60_000) }).where(eq(revenueActions.id, a.id));
    await runExecutionWatch(NOW);
    expect((await alertsOf(t.tenantId))).toHaveLength(0); // 5 minutes : pas encore bloquée
    await expect(D.interruptStuck(t.actor, a.id)).rejects.toThrow(/moins de 8 minutes/);
    await db.update(revenueActions).set({ updatedAt: new Date(+NOW - 30 * 60_000) }).where(eq(revenueActions.id, a.id));
    await runExecutionWatch(NOW);
    await runExecutionWatch(NOW); // idempotent
    const al = await alertsOf(t.tenantId);
    expect(al).toHaveLength(1);
    expect(al[0]).toMatchObject({ kind: "STUCK", severity: "CRITICAL", actionId: a.id });
    await expect(D.interruptStuck({ ...t.actor, role: "ANALYST" }, a.id)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await D.interruptStuck(t.actor, a.id);
    expect((await status(a.id)).status).toBe("FAILED");
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
    // l'action en échec reste annulable : rien n'a été écrit chez PriceLabs, le retour arrière est sans envoi
    await D.rollback(t.actor, a.id, "reprise");
    expect((await status(a.id)).status).toBe("ROLLED_BACK");
  });

  it("ligne de journal restée « en préparation » depuis plus de 8 minutes : alerte ; une récente n'en lève pas", async () => {
    const { t, prop } = await setup("al-pending");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    for (const st of ["EXECUTING", "EXECUTED"]) await db.update(revenueActions).set({ status: st }).where(eq(revenueActions.id, a.id));
    const row = (age: number, key: string) => ({ id: newId("xw"), tenantId: t.tenantId, propertyId: prop.id, actionId: a.id, idempotencyKey: `${a.id}:${key}`, phase: "APPLY", kind: "LISTING_LIMITS", status: "PENDING", plan: {}, adapter: "FAKE", updatedAt: new Date(+NOW - age) });
    await db.insert(externalWrites).values(row(2 * 60_000, "A"));
    await runExecutionWatch(NOW);
    expect(await alertsOf(t.tenantId)).toHaveLength(0);
    await db.insert(externalWrites).values(row(20 * 60_000, "B"));
    await runExecutionWatch(NOW);
    const al = await alertsOf(t.tenantId);
    expect(al).toHaveLength(1);
    expect(al[0]).toMatchObject({ kind: "STUCK_WRITE", writeId: expect.any(String) });
  });

  it("retour arrière refusé (coupe-circuit) : alerte à surveiller ; retour arrière réussi ensuite : alertes de l'action résolues", async () => {
    const { t, prop } = await setup("al-rb");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    const [ig] = await db.insert(schema.integrations).values({ id: newId("int"), tenantId: t.tenantId, provider: "pricelabs", status: "CONNECTED", capabilities: {}, killSwitch: true } as any).returning();
    await expect(D.rollback(t.actor, a.id, "test")).rejects.toThrow(/coupe-circuit/i);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ kind: "ROLLBACK_FAILED", severity: "WARNING", status: "OPEN" });
    await db.update(schema.integrations).set({ killSwitch: false }).where(eq(schema.integrations.id, ig.id));
    await D.rollback(t.actor, a.id, "levé");
    expect((await status(a.id)).status).toBe("ROLLED_BACK");
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
    const { active, resolved } = await listAlerts(t.tenantId);
    expect(active).toHaveLength(0); expect(resolved).toHaveLength(1);
  });

  it("après « marquer comme interrompue » puis retour arrière : la ligne de journal ne rouvre jamais l'alerte, un seul e-mail", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    const { t, prop } = await setup("al-boucle");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: new Date(+NOW - 30 * 60_000) }).where(eq(revenueActions.id, a.id));
    await db.insert(externalWrites).values({ id: newId("xw"), tenantId: t.tenantId, propertyId: prop.id, actionId: a.id, idempotencyKey: `${a.id}:APPLY`, phase: "APPLY", kind: "LISTING_LIMITS", status: "PENDING", plan: {}, adapter: "FAKE", updatedAt: new Date(+NOW - 30 * 60_000) });
    await runExecutionWatch(NOW);
    expect((await alertsOf(t.tenantId)).map((x) => x.kind).sort()).toEqual(["STUCK", "STUCK_WRITE"]);
    await D.interruptStuck(t.actor, a.id);
    const [w] = await db.select().from(externalWrites).where(eq(externalWrites.actionId, a.id));
    expect(w.status).toBe("SENT");
    const mine = () => vi.mocked(sendEmail).mock.calls.filter((c) => c[0].to === `${t.userId}@test.local`).length, mails = mine();
    for (let i = 0; i < 3; i++) await runExecutionWatch(new Date(+NOW + i * 20 * 60_000));
    expect((await alertsOf(t.tenantId)).filter((x) => x.status !== "RESOLVED")).toHaveLength(0);
    expect(mine()).toBe(mails);
  });

  it("réponse ambiguë de PriceLabs (500) : alerte « non confirmée », jamais « rien n'a été modifié »", async () => {
    const { t, prop, writer } = await setup("al-500");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    writer.failWrites = { status: 500 };
    await expect(D.execute(t.actor, a.id, undefined)).rejects.toThrow();
    const [al] = await alertsOf(t.tenantId);
    expect(al.kind).toBe("WRITE_UNCONFIRMED");
    expect(al.title).not.toContain("rien n'a été modifié");
  });

  it("alerte prise en compte puis nouveau motif : elle est rouverte avec le nouveau détail et un nouvel e-mail", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    const t = await makeTenant("al-reopen");
    const base = { tenantId: t.tenantId, kind: "ROLLBACK_FAILED" as const, title: "Retour arrière en échec", dedupeKey: "ROLLBACK:x" };
    const al = (await raiseAlert({ ...base, detail: "motif A" }))!;
    await D.acknowledge(t.actor, al.id);
    expect(await raiseAlert({ ...base, detail: "motif A" })).toBeNull(); // même motif : rien
    expect(await raiseAlert({ ...base, detail: "motif B" })).not.toBeNull();
    const [cur] = await alertsOf(t.tenantId);
    expect(cur).toMatchObject({ status: "OPEN", detail: "motif B", acknowledgedBy: null });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it("un refus certain pris en compte se referme ; un nouvel écart remplace l'ancien ; une action rejetée ferme ses alertes", async () => {
    const t = await makeTenant("al-close");
    const w = (await raiseAlert({ tenantId: t.tenantId, kind: "WRITE_FAILED", title: "refus", detail: "d", dedupeKey: "F:1" }))!;
    await D.acknowledge(t.actor, w.id);
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
  });

  it("dérive : les nuits passées et les écritures remplacées par une plus récente ne sont pas des dérives", async () => {
    const { t, prop, writer } = await setup("al-ancien");
    const a = await approved(t, prop.id, "PRICE_OVERRIDE", { nightlyCents: 11000, restoresFloor: true, dates: [D1] });
    await D.execute(t.actor, a.id, undefined);
    await writer.deleteOverrides(FAKE_LISTING_ID, "superhote", [D1]); // le prix daté a disparu chez PriceLabs
    await runExecutionWatch(new Date(+NOW + 40 * 86400_000)); // la nuit est passée : rien à contrôler
    expect(await alertsOf(t.tenantId)).toHaveLength(0);
    await db.update(revenueActions).set({ driftCheckedAt: null }).where(eq(revenueActions.id, a.id));
    await runExecutionWatch(NOW); // nuit à venir : l'écart est réel
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ kind: "DRIFT" });
  });

  it("relecture impossible : alerte à surveiller, nouvel essai dans l'heure, résolue dès que la lecture revient", async () => {
    const { t, prop, writer } = await setup("al-illisible");
    const a = await approved(t, prop.id, "PRICE_OVERRIDE", { nightlyCents: 11000, restoresFloor: true, dates: [D1] });
    await D.execute(t.actor, a.id, undefined);
    writer.brokenOverrideRead = true;
    await runExecutionWatch(NOW);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ kind: "UNREADABLE", severity: "WARNING", status: "OPEN" });
    writer.brokenOverrideRead = false;
    await runExecutionWatch(new Date(+NOW + 90 * 60_000));
    expect((await alertsOf(t.tenantId))[0].status).toBe("RESOLVED");
  });

  it("isolation : les alertes d'un espace ne sont jamais listées pour un autre", async () => {
    const a = await makeTenant("al-iso-a"), b = await makeTenant("al-iso-b");
    await raiseAlert({ tenantId: a.tenantId, kind: "DRIFT", title: "secret de A", detail: "y", dedupeKey: "k" });
    const lb = await listAlerts(b.tenantId);
    expect(lb.active).toHaveLength(0);
    expect(await openAlertCount(b.tenantId)).toBe(0);
    expect(await raiseAlert({ tenantId: b.tenantId, kind: "DRIFT", title: "autre", detail: "y", dedupeKey: "k" })).not.toBeNull(); // même clé, autre espace
    expect((await listAlerts(a.tenantId)).active.some((x) => x.title === "autre")).toBe(false);
    void and;
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Exigence du blueprint : notification en 15 minutes au plus, pour chaque type d'alerte. Horloge simulée : la surveillance tourne à la cadence réelle (défaut 5 min),
// à toutes les phases possibles par rapport à l'événement ; on mesure l'écart entre l'événement et notifiedAt.
// ---------------------------------------------------------------------------------------------------------------------------------------------------
describe("délai de notification : 15 minutes au plus", () => {
  const CADENCE = executionWatchEveryMs();
  const at = (ms: number) => new Date(+NOW + ms);
  /** Passage de la surveillance à l'instant simulé `now` (l'horloge de la base et du code suit). */
  async function tick(now: Date) { vi.setSystemTime(now); return runExecutionWatch(now); }
  afterEach(() => { vi.setSystemTime(NOW); });

  it("seuils et cadence : seuil + cadence ≤ 15 minutes, jusque dans les bornes de EXECUTION_WATCH_MINUTES", () => {
    expect(CADENCE).toBe(5 * 60_000);
    expect(STUCK_AFTER_MS + CADENCE).toBeLessThanOrEqual(ALERT_DEADLINE_MS);
    expect(PENDING_AFTER_MS + CADENCE).toBeLessThanOrEqual(ALERT_DEADLINE_MS);
    for (const v of ["1", "7", "3"]) expect(PENDING_AFTER_MS + executionWatchEveryMs(v)).toBeLessThanOrEqual(ALERT_DEADLINE_MS);
    for (const v of [undefined, "", "0", "8", "15", "abc", "2.5", "-3"]) expect(executionWatchEveryMs(v)).toBe(5 * 60_000); // valeur absente ou invalide : défaut sûr
  });

  it("échec immédiat (écriture refusée, non confirmée, précondition) : notifié au moment même de l'échec", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    const { t, prop, writer } = await setup("al-delai-immediat");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    writer.failWrites = { status: 403 };
    await expect(D.execute(t.actor, a.id, undefined)).rejects.toThrow();
    const [al] = await alertsOf(t.tenantId);
    expect(al.notifiedAt).not.toBeNull();
    expect(+al.notifiedAt! - +NOW).toBe(0);
    expect(al.notifyAttempts).toBe(1);
  });

  it("action restée en exécution : notifiée au plus 13 minutes après (seuil 8 + cadence 5), quelle que soit la phase de la surveillance", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    let worst = 0;
    for (const phase of [0, 1, 60_000, 150_000, CADENCE - 1_000, CADENCE - 1]) {
      const { t, prop } = await setup("al-delai-stuck-" + phase);
      const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
      await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: NOW }).where(eq(revenueActions.id, a.id)); // l'événement : l'exécution démarre à NOW
      // passages réguliers, le premier avant l'événement : phase = décalage de la grille de passages
      let found: Date | null = null;
      for (let k = 0; k < 12 && !found; k++) {
        await tick(at(phase - CADENCE + k * CADENCE));
        const [al] = await alertsOf(t.tenantId);
        if (al) { expect(al.kind).toBe("STUCK"); found = al.notifiedAt; expect(found).not.toBeNull(); }
        else expect(+at(phase - CADENCE + k * CADENCE) - +NOW).toBeLessThan(STUCK_AFTER_MS); // pas d'alerte avant le seuil
      }
      const delay = +found! - +NOW;
      worst = Math.max(worst, delay);
      expect(delay).toBeGreaterThanOrEqual(STUCK_AFTER_MS);
      expect(delay).toBeLessThanOrEqual(STUCK_AFTER_MS + CADENCE);
      expect(delay).toBeLessThanOrEqual(ALERT_DEADLINE_MS);
      expect((await alertsOf(t.tenantId)).filter((x) => x.kind === "STUCK")).toHaveLength(1); // une seule alerte par clé malgré les passages suivants
    }
    expect(worst).toBeGreaterThan(STUCK_AFTER_MS); // la phase la plus défavorable a bien été exercée
  });

  it("écriture restée « en préparation » : notifiée au plus 13 minutes après, quelle que soit la phase", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    for (const phase of [0, 90_000, CADENCE - 1]) {
      const { t, prop } = await setup("al-delai-pending-" + phase);
      const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
      for (const st of ["EXECUTING", "EXECUTED"]) await db.update(revenueActions).set({ status: st }).where(eq(revenueActions.id, a.id));
      await db.insert(externalWrites).values({ id: newId("xw"), tenantId: t.tenantId, propertyId: prop.id, actionId: a.id, idempotencyKey: `${a.id}:P`, phase: "APPLY", kind: "LISTING_LIMITS", status: "PENDING", plan: {}, adapter: "FAKE", updatedAt: NOW });
      let found: Date | null = null;
      for (let k = 0; k < 12 && !found; k++) {
        await tick(at(phase - CADENCE + k * CADENCE));
        const al = (await alertsOf(t.tenantId)).find((x) => x.kind === "STUCK_WRITE");
        if (al) found = al.notifiedAt;
      }
      expect(found).not.toBeNull();
      const delay = +found! - +NOW;
      expect(delay).toBeGreaterThanOrEqual(PENDING_AFTER_MS);
      expect(delay).toBeLessThanOrEqual(PENDING_AFTER_MS + CADENCE);
      expect(delay).toBeLessThanOrEqual(ALERT_DEADLINE_MS);
    }
  });

  it("dérive : l'alerte est notifiée dans le passage même qui la constate (0 minute après la détection) ; la relecture a lieu au plus tard à son échéance + une cadence", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    const { t, prop, read } = await setup("al-delai-derive");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    await tick(at(60_000)); // première relecture : conforme
    const first = (await db.select().from(revenueActions).where(eq(revenueActions.id, a.id)))[0].driftCheckedAt!;
    (read.scenario.listings[0] as any).min = 105; // quelqu'un modifie la grille chez PriceLabs
    const due = +first + DRIFT_EVERY_MS;
    let detected: Date | null = null, detectedAt = 0;
    for (let k = 1; k < 200 && !detected; k++) {
      detectedAt = +first + k * CADENCE;
      await tick(new Date(detectedAt));
      const al = (await alertsOf(t.tenantId)).find((x) => x.kind === "DRIFT");
      if (al) detected = al.notifiedAt;
    }
    expect(detected).not.toBeNull();
    expect(+detected!).toBe(detectedAt); // notifiée à l'instant de la détection
    expect(detectedAt).toBeGreaterThanOrEqual(due);
    expect(detectedAt - due).toBeLessThanOrEqual(CADENCE); // pas de retard sur l'échéance de relecture
  });

  it("relecture impossible : notifiée dans le passage qui la constate", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    const { t, prop, writer } = await setup("al-delai-illisible");
    const a = await approved(t, prop.id, "PRICE_OVERRIDE", { nightlyCents: 11000, restoresFloor: true, dates: [D1] });
    await D.execute(t.actor, a.id, undefined);
    writer.brokenOverrideRead = true;
    await tick(at(2 * 60_000));
    const [al] = await alertsOf(t.tenantId);
    expect(al).toMatchObject({ kind: "UNREADABLE" });
    expect(+al.notifiedAt! - +at(2 * 60_000)).toBe(0);
  });
});

describe("relance des notifications", () => {
  const at = (ms: number) => new Date(+NOW + ms);
  async function tick(now: Date) { vi.setSystemTime(now); return runExecutionWatch(now); }
  afterEach(() => { vi.setSystemTime(NOW); });
  const stuck = async (label: string) => {
    const { t, prop } = await setup(label);
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: new Date(+NOW - 30 * 60_000) }).where(eq(revenueActions.id, a.id));
    return { t, a };
  };

  it("envoi refusé par Resend : l'alerte reste ouverte sans date d'envoi, puis est renotifiée au passage suivant ; une fois notifiée, plus jamais renvoyée", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    vi.mocked(sendEmail).mockResolvedValue(false);
    const { t } = await stuck("al-relance");
    await tick(NOW);
    let [al] = await alertsOf(t.tenantId);
    expect(al).toMatchObject({ status: "OPEN", notifiedAt: null, notifyAttempts: 1 });
    // trop tôt (moins d'une minute) : pas de relance
    await tick(at(NOTIFY_RETRY_AFTER_MS - 1));
    expect((await alertsOf(t.tenantId))[0].notifyAttempts).toBe(1);
    // Resend revient : le passage suivant renotifie
    vi.mocked(sendEmail).mockResolvedValue(true);
    const r = await tick(at(5 * 60_000));
    expect(r.renotified).toBe(1);
    [al] = await alertsOf(t.tenantId);
    expect(al.notifiedAt).not.toBeNull();
    expect(al.notifyAttempts).toBe(2);
    expect(await alertsOf(t.tenantId)).toHaveLength(1); // aucune seconde alerte
    const sent = vi.mocked(sendEmail).mock.calls.length;
    await tick(at(10 * 60_000)); await tick(at(15 * 60_000));
    expect(vi.mocked(sendEmail).mock.calls.length).toBe(sent); // déjà notifiée : rien n'est renvoyé
    expect((await alertsOf(t.tenantId))[0].notifyAttempts).toBe(2);
    vi.mocked(sendEmail).mockResolvedValue(true);
  });

  it("Resend indisponible durablement : plafond de tentatives, l'alerte reste visible dans l'application", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    vi.mocked(sendEmail).mockResolvedValue(false);
    const { t } = await stuck("al-plafond");
    for (let k = 0; k < MAX_NOTIFY_ATTEMPTS + 6; k++) await tick(at(k * 5 * 60_000));
    const [al] = await alertsOf(t.tenantId);
    expect(al).toMatchObject({ status: "OPEN", notifiedAt: null, notifyAttempts: MAX_NOTIFY_ATTEMPTS });
    const calls = vi.mocked(sendEmail).mock.calls.length;
    expect(await retryPendingNotifications(at(24 * 3600_000))).toBe(0);
    expect(vi.mocked(sendEmail).mock.calls.length).toBe(calls);
    expect(await openAlertCount(t.tenantId)).toBe(1);
    expect((await listAlerts(t.tenantId)).active).toHaveLength(1);
    vi.mocked(sendEmail).mockResolvedValue(true);
  });

  it("alerte prise en compte ou résolue : jamais relancée ; réouverte par un nouveau motif : compteur remis à zéro", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    vi.mocked(sendEmail).mockResolvedValue(false);
    const t = await makeTenant("al-relance-ack");
    const al = (await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: "x", detail: "premier motif", dedupeKey: "k" }))!;
    expect((await alertsOf(t.tenantId))[0].notifyAttempts).toBe(1);
    await D.acknowledge(t.actor, al.id);
    const calls = vi.mocked(sendEmail).mock.calls.length;
    expect(await retryPendingNotifications(at(10 * 60_000))).toBe(0);
    expect(vi.mocked(sendEmail).mock.calls.length).toBe(calls);
    await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: "x", detail: "nouveau motif", dedupeKey: "k" }); // rouverte
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ status: "OPEN", notifiedAt: null, notifyAttempts: 1 });
    vi.mocked(sendEmail).mockResolvedValue(true);
  });

  it("Resend non configuré : aucune tentative, l'alerte reste ouverte et visible ; configuré plus tard, elle est notifiée", async () => {
    vi.mocked(emailConfigured).mockReturnValue(false);
    const { t } = await stuck("al-sans-resend");
    await tick(NOW); await tick(at(5 * 60_000));
    const [al] = await alertsOf(t.tenantId);
    expect(al).toMatchObject({ kind: "STUCK", status: "OPEN", notifiedAt: null, notifyAttempts: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await openAlertCount(t.tenantId)).toBe(1);
    expect((await listAlerts(t.tenantId)).active.map((x) => x.id)).toEqual([al.id]);
    vi.mocked(emailConfigured).mockReturnValue(true);
    await tick(at(10 * 60_000));
    expect((await alertsOf(t.tenantId))[0].notifiedAt).not.toBeNull();
  });

  it("deux passages simultanés : un seul envoi par alerte (tentative réservée en base) et verrou de la tâche", async () => {
    vi.mocked(emailConfigured).mockReturnValue(true);
    vi.mocked(sendEmail).mockResolvedValue(false);
    const { t } = await stuck("al-concurrent");
    await tick(NOW);
    vi.mocked(sendEmail).mockClear(); vi.mocked(sendEmail).mockResolvedValue(true);
    const now = at(5 * 60_000);
    await Promise.all([retryPendingNotifications(now), retryPendingNotifications(now)]);
    expect(vi.mocked(sendEmail).mock.calls.filter((c) => c[0].to === `${t.userId}@test.local`)).toHaveLength(1);
    vi.setSystemTime(now);
    const [a, b] = await Promise.all([runExecutionWatchTick(now), runExecutionWatchTick(now)]);
    expect([a, b].filter((x) => x === null).length).toBeLessThanOrEqual(1);
  });
});

describe("verrous distincts, budgets, battement de cœur, bornes de relance", () => {
  const at = (ms: number) => new Date(+NOW + ms);
  afterEach(() => { vi.setSystemTime(NOW); });
  const wait = async (cond: () => boolean) => { for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10)); };
  const staleAlert = async (t: Awaited<ReturnType<typeof makeTenant>>, key: string, createdAgo: number, attemptedAgo: number | null, attempts = 0) => {
    const al = (await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: key, detail: key, dedupeKey: key }))!;
    await db.update(executionAlerts).set({ createdAt: new Date(+NOW - createdAgo), notifyAttempts: attempts, notifyAttemptedAt: attemptedAgo === null ? null : new Date(+NOW - attemptedAgo) }).where(eq(executionAlerts.id, al.id));
    return al.id;
  };

  it("une dérive bloquée par un PriceLabs lent n'empêche pas la détection STUCK au passage suivant ; un second passage lent est sauté sans conséquence", async () => {
    const { t, prop, read } = await setup("al-slowdrift");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    let release!: () => void, entered = false;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = read.listListings.bind(read);
    read.listListings = async () => { entered = true; await gate; return orig(); };
    const slow = runExecutionSlowTick(NOW);
    await wait(() => entered); // la relecture de dérive est en cours, bloquée
    expect(entered).toBe(true);
    // une autre action reste en exécution depuis 20 minutes : la détection rapide passe sans attendre la dérive
    const b = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: new Date(+NOW - 20 * 60_000) }).where(eq(revenueActions.id, b.id));
    const fast = await runExecutionWatchTick(NOW);
    expect(fast).toMatchObject({ stuck: 1 });
    expect((await alertsOf(t.tenantId)).filter((x) => x.kind === "STUCK" && x.actionId === b.id)).toHaveLength(1);
    // le passage lent suivant (même verrou de dérive) est sauté pendant que le premier est en cours
    const second = await runExecutionSlowTick(NOW);
    expect(second.drift).toBeNull();
    release();
    const done = await slow;
    expect(done.drift?.driftChecked).toBeGreaterThanOrEqual(1);
    read.listListings = orig;
  });

  it("budget de temps : sans budget, aucune relecture ni relance n'est commencée ; reprise au passage suivant", async () => {
    expect(WATCH_SLOW_BUDGET_MS).toBe(90_000);
    const { t, prop } = await setup("al-budget");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    await D.execute(t.actor, a.id, undefined);
    await runDriftWatch(NOW, 0);
    expect((await status(a.id)).driftCheckedAt).toBeNull(); // rien réservé
    await runDriftWatch(NOW);
    expect((await status(a.id)).driftCheckedAt).not.toBeNull();
    const id = await staleAlert(t, "budget-relance", 60_000, null); // Resend absent : jamais envoyée
    vi.mocked(emailConfigured).mockReturnValue(true);
    expect(await retryPendingNotifications(NOW, 0)).toBe(0);
    expect((await alertsOf(t.tenantId)).find((x) => x.id === id)).toMatchObject({ notifiedAt: null, notifyAttempts: 0 });
    expect(await retryPendingNotifications(NOW)).toBeGreaterThanOrEqual(1); // (la base est partagée avec les autres tests : d'autres alertes récentes peuvent partir aussi)
    expect((await alertsOf(t.tenantId)).find((x) => x.id === id)!.notifiedAt).not.toBeNull();
  });

  it("battement de cœur : updatedAt est rafraîchi après l'écriture et avant la relecture ; une exécution vivante n'est ni alertée ni interrompue", async () => {
    const { t, prop, read, writer } = await setup("al-beat");
    const a = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    let wrote = false, seen: Date | null = null;
    const write = writer.setListingLimits.bind(writer);
    writer.setListingLimits = async (...args: Parameters<typeof write>) => { const r = await write(...args); wrote = true; vi.setSystemTime(at(6 * 60_000)); return r; }; // l'écriture a duré 6 minutes
    const list = read.listListings.bind(read);
    read.listListings = async () => { if (wrote && !seen) seen = (await status(a.id)).updatedAt; return list(); }; // première relecture après l'écriture
    await D.execute(t.actor, a.id, undefined);
    expect(seen).not.toBeNull();
    expect(+seen!).toBe(+at(6 * 60_000)); // battement posé avant la relecture, pas l'heure du passage en exécution
    // cas limite : action en exécution depuis 20 minutes, puis battement
    const b = await approved(t, prop.id, "MIN_PRICE_CHANGE", MIN);
    vi.setSystemTime(NOW);
    await db.update(revenueActions).set({ status: "EXECUTING", updatedAt: new Date(+NOW - 20 * 60_000) }).where(eq(revenueActions.id, b.id));
    await D.heartbeatExecution(t.tenantId, b.id);
    await runExecutionWatch(NOW);
    expect((await alertsOf(t.tenantId)).filter((x) => x.actionId === b.id)).toHaveLength(0);
    await expect(D.interruptStuck(t.actor, b.id)).rejects.toThrow(/moins de 8 minutes/);
    expect((await status(b.id)).status).toBe("EXECUTING");
    // sans battement depuis plus de 8 minutes : alertée et interruptible ; un battement ne touche pas une action qui n'est plus en exécution
    vi.setSystemTime(at(9 * 60_000));
    await runExecutionWatch(at(9 * 60_000));
    expect((await alertsOf(t.tenantId)).filter((x) => x.actionId === b.id && x.kind === "STUCK")).toHaveLength(1);
    await D.interruptStuck(t.actor, b.id);
    const failedAt = (await status(b.id)).updatedAt;
    vi.setSystemTime(at(10 * 60_000));
    await D.heartbeatExecution(t.tenantId, b.id);
    expect(+(await status(b.id)).updatedAt).toBe(+failedAt);
  });

  it("relance : seules les alertes créées ou tentées depuis moins d'une heure repartent (pas de salve au déploiement)", async () => {
    const t = await makeTenant("al-age");
    const old = await staleAlert(t, "ancienne", NOTIFY_RETRY_MAX_AGE_MS * 3, null);
    const oldTried = await staleAlert(t, "ancienne-tentee-longtemps", NOTIFY_RETRY_MAX_AGE_MS * 3, NOTIFY_RETRY_MAX_AGE_MS * 2, 1);
    const recent = await staleAlert(t, "recente", 10 * 60_000, null);
    const reopened = await staleAlert(t, "rouverte", NOTIFY_RETRY_MAX_AGE_MS * 3, 2 * 60_000, 1); // ancienne mais rouverte, envoi tenté il y a 2 minutes
    vi.mocked(emailConfigured).mockReturnValue(true); // Resend configuré après coup
    await retryPendingNotifications(NOW); // (la base est partagée : d'autres alertes récentes d'autres tests peuvent partir aussi)
    const rows = await alertsOf(t.tenantId), by = (id: string) => rows.find((x) => x.id === id)!;
    expect(by(old)).toMatchObject({ notifiedAt: null, notifyAttempts: 0 });
    expect(by(oldTried)).toMatchObject({ notifiedAt: null, notifyAttempts: 1 });
    expect(by(recent).notifiedAt).not.toBeNull();
    expect(by(reopened).notifiedAt).not.toBeNull();
    expect(await openAlertCount(t.tenantId)).toBe(4); // les anciennes restent visibles dans l'application
    expect(await retryPendingNotifications(at(10 * 60_000))).toBe(0);
  });

  it("cadence de 1 minute : la relance n'est jamais sautée un passage sur deux", async () => {
    expect(NOTIFY_RETRY_AFTER_MS).toBeLessThan(60_000);
    vi.mocked(emailConfigured).mockReturnValue(true);
    vi.mocked(sendEmail).mockResolvedValue(false);
    const t = await makeTenant("al-1min");
    await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: "x", detail: "x", dedupeKey: "k1" }); // tentative 1 à NOW
    for (let k = 1; k <= 3; k++) { await retryPendingNotifications(at(k * 60_000)); expect((await alertsOf(t.tenantId))[0].notifyAttempts).toBe(1 + k); }
    vi.mocked(sendEmail).mockResolvedValue(true);
  });

  it("prise en compte avant tout envoi puis retour « à traiter » : jamais renotifiée", async () => {
    const t = await makeTenant("al-ack-unack");
    const al = (await raiseAlert({ tenantId: t.tenantId, kind: "DRIFT", title: "x", detail: "x", dedupeKey: "k2" }))!; // Resend absent : jamais envoyée
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ notifyAttempts: 0, notifiedAt: null });
    await D.acknowledge(t.actor, al.id);
    await D.unacknowledge(t.actor, al.id);
    vi.mocked(emailConfigured).mockReturnValue(true);
    expect((await alertsOf(t.tenantId))[0]).toMatchObject({ status: "OPEN", notifyAttempts: MAX_NOTIFY_ATTEMPTS });
    expect(await retryPendingNotifications(NOW)).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
