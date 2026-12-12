import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";
import { addDays } from "../dates";
import { usePriceLabsAdapter } from "../integrations/pricelabs";
import { FakePriceLabs } from "../integrations/pricelabs-fake";
import { buildScenario, FAKE_LISTING_ID } from "../integrations/pricelabs-scenarios";
import { WITNESS_BLOCKED_ROLLBACK_HINT, witnessDates } from "../integrations/pricelabs-witness";
import { usePriceLabsWriter } from "../integrations/pricelabs-write";
import { FakePriceLabsWriter } from "../integrations/pricelabs-write-fake";
import { loadProviderFacts } from "./capabilities";
import { connectPriceLabs, selectListing } from "./pricelabs-sync";
import { preparePriceLabsWrite, sendPriceLabsWrite, WriteError, writesOfWitness } from "./pricelabs-write";
import { latestVerifiedWitness, retryWitnessRollback, settleWitnessRow, startWitness, witnessesOf, witnessView, WitnessError } from "./pricelabs-witness";
import { setFlag } from "./flags";

// Écriture témoin : de bout en bout sur une base réelle, avec les faux adaptateurs (aucun réseau). Le verrou d'environnement est posé par chaque test qui en a besoin.
const TODAY = "2026-11-21", KEY = "fake-nominal-0000000000000001", WIN = witnessDates(TODAY);
const { properties, externalWrites, writeWitnesses, auditEvents, integrations } = schema;
beforeAll(() => { process.env.APP_SECRET = "test-secret-0123456789abcdef"; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(TODAY + "T10:00:00Z")); });
afterAll(() => { vi.useRealTimers(); });
afterEach(() => { usePriceLabsAdapter(null); usePriceLabsWriter(null); delete process.env.PRICELABS_WRITE_ENABLED; });
const openGate = () => { process.env.PRICELABS_WRITE_ENABLED = "true"; };

async function setup(label: string, opts: { demo?: boolean } = {}) {
  const t = await makeTenant(label), propId = await makeProperty(t.tenantId, "Logement " + label);
  const read = new FakePriceLabs(buildScenario("nominal", TODAY)), writer = new FakePriceLabsWriter(read);
  const priorities: (string | undefined)[] = [];
  usePriceLabsAdapter((_k, o) => { priorities.push(o?.priority); return read; }); usePriceLabsWriter(() => writer);
  await connectPriceLabs(t.tenantId, propId, KEY, "user:t");
  await selectListing(t.tenantId, propId, FAKE_LISTING_ID, "user:t");
  if (opts.demo) await db.update(properties).set({ isDemo: true }).where(eq(properties.id, propId));
  const prop = (await db.select().from(properties).where(eq(properties.id, propId)))[0];
  priorities.length = 0; read.calls.length = 0; writer.calls.length = 0;
  return { t, prop, read, writer, priorities };
}
const rowsOf = (tenantId: string) => db.select().from(externalWrites).where(eq(externalWrites.tenantId, tenantId));
const auditOf = async (tenantId: string, type: string) => (await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.type, type as any))));
const writeCalls = (w: FakePriceLabsWriter) => w.calls.filter((c) => c.method !== "getOverrides");

describe("écriture témoin : parcours complet", () => {
  it("écrit un prix daté égal au prix envoyé à SuperHote (≠ recommandé), le relit, le retire, relit : VERIFIED, journal, empreintes, audit", async () => {
    openGate();
    const { t, prop, read, writer, priorities } = await setup("ok");
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(w.verifiedAt).toBeTruthy();
    // la date est dans la fenêtre J+45 à J+89 (la première : J+45), le prix écrit est le prix envoyé à SuperHote (user_price), différent du recommandé dans le scénario nominal avant J+80
    expect(WIN).toContain(w.witnessDate);
    expect(w.witnessDate).toBe(WIN[0]);
    const day = (await read.getPrices(FAKE_LISTING_ID, "superhote", w.witnessDate as any, w.witnessDate as any)).data[0];
    expect(day.user_price).not.toBe(day.price);
    expect(w.priceCents).toBe(Math.round(day.user_price * 100));
    expect((w.steps[0] as any).detail).toContain("ce qui part vers SuperHote ne change pas");
    // un POST puis un DELETE, rien d'autre ; plus aucun prix daté à la fin (PriceLabs a repris son calcul)
    const calls = writeCalls(writer);
    expect(calls.map((c) => c.method)).toEqual(["setPriceOverrides", "deleteOverrides"]);
    expect((calls[0].args[2] as any[])[0]).toEqual({ date: w.witnessDate, priceCents: w.priceCents });
    expect([...(writer.overrides.get(FAKE_LISTING_ID)?.values() ?? [])]).toEqual([]);
    // déroulé : quatre étapes réussies, horodatées, avec reçus et empreintes
    expect(w.steps.map((s: any) => [s.id, s.status])).toEqual([["PRECONDITION", "OK"], ["WRITE", "OK"], ["READBACK", "OK"], ["ROLLBACK", "OK"]]);
    expect(w.steps.every((s: any) => !!s.at && !Number.isNaN(Date.parse(s.at)))).toBe(true);
    const write = w.steps[1] as any, back = w.steps[2] as any, roll = w.steps[3] as any;
    expect(write.receipt[0]).toMatchObject({ method: "POST", status: 200 });
    expect(roll.receipt[0]).toMatchObject({ method: "DELETE", status: 204 });
    expect(write.beforeHash).toMatch(/^[0-9a-f]{64}$/); expect(back.afterHash).toMatch(/^[0-9a-f]{64}$/); expect(back.afterHash).not.toBe(write.beforeHash);
    // journal des écritures : mêmes lignes que pour une action, rattachées au témoin
    const rows = await writesOfWitness(t.tenantId, w.id);
    expect(rows.map((r) => [r.phase, r.kind, r.status, r.actionId, r.witnessId])).toEqual([["APPLY", "OVERRIDES_SET", "CONFIRMED", null, w.id], ["ROLLBACK", "OVERRIDES_DELETE", "CONFIRMED", null, w.id]]);
    expect(rows[0].idempotencyKey).toBe(`${w.id}:APPLY`);
    expect([rows[0].stateBeforeHash, rows[0].stateAfterHash]).toEqual([write.beforeHash, back.afterHash]);
    expect(rows[0].adapter).toBe("FAKE");
    expect(JSON.stringify(rows)).not.toContain(KEY);
    expect(JSON.stringify(w)).not.toContain(KEY);
    // audit : lancement puis vérification, avec les mêmes empreintes que l'écran
    expect(await auditOf(t.tenantId, "witness.started")).toHaveLength(1);
    const [verified] = await auditOf(t.tenantId, "witness.verified");
    expect(verified.payload).toMatchObject({ witnessId: w.id, date: w.witnessDate, beforeHash: write.beforeHash, afterHash: back.afterHash, applyReceipt: { method: "POST" } });
    expect(JSON.stringify(verified)).not.toContain(KEY);
    // priorité « write » dans la file d'appels : toutes les lectures du témoin
    expect(priorities.length).toBeGreaterThan(0);
    expect(priorities.every((p) => p === "write")).toBe(true);
    // conservé pour être consulté ensuite, et indicateur « Écriture vérifiée »
    expect((await witnessesOf(t.tenantId, prop.id))[0].id).toBe(w.id);
    expect((await witnessView(t.tenantId, prop)).verified?.id).toBe(w.id);
    const latest = await latestVerifiedWitness(t.tenantId);
    expect(latest).toMatchObject({ id: w.id, propertyId: prop.id, propertyName: "Logement ok" });
    const facts = await loadProviderFacts(t.tenantId);
    expect(facts.pricelabs.witness).toMatchObject({ propertyId: prop.id, verifiedAt: w.verifiedAt!.toISOString() });
    expect(facts.superhote.witness).toBeUndefined();
  });

  it("choisit une date sans réservation ni prix daté : saute celles qui n'en remplissent pas les conditions", async () => {
    openGate();
    const { t, prop, writer } = await setup("date");
    await db.update(schema.calendarDays).set({ state: "BOOKED" }).where(and(eq(schema.calendarDays.propertyId, prop.id), eq(schema.calendarDays.date, WIN[0])));
    await writer.setPriceOverrides(FAKE_LISTING_ID, "superhote", [{ date: WIN[1] as any, priceCents: 15000 }], { currency: "EUR", reason: "manuel" });
    writer.calls.length = 0;
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(WIN.slice(2)).toContain(w.witnessDate);
    // le prix daté de quelqu'un d'autre n'a pas bougé
    expect(writer.overrides.get(FAKE_LISTING_ID)?.get(WIN[1])).toMatchObject({ price: "150" });
  });

  it("écrit le prix envoyé même quand il diffère du recommandé ; la relecture compare à ce prix écrit, avec ses décimales", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("sentPrice");
    const row = (read.scenario.prices[FAKE_LISTING_ID] as any).data.find((d: any) => d.date === WIN[0]);
    row.user_price = 97.57; // 9757 centimes : le flottant 97,57 × 100 n'est pas entier, l'arrondi le corrige
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(w.witnessDate).toBe(WIN[0]);
    expect(w.priceCents).toBe(9757);
    expect((writeCalls(writer)[0].args[2] as any[])[0]).toEqual({ date: WIN[0], priceCents: 9757 });
    expect((w.steps[0] as any).detail).toContain("Source du prix écrit : prix envoyé à SuperHote (user_price");
    expect((w.steps[1] as any).detail).toContain("97,57");
    expect((w.steps[2] as any).detail).toContain("identique à celui écrit");
  });

  it("prix envoyé inconnu (user_price −1 ou absent) : la date est sautée, aucun repli sur le recommandé", async () => {
    openGate();
    const { t, prop, read } = await setup("sentUnknown");
    const data = (read.scenario.prices[FAKE_LISTING_ID] as any).data;
    data.find((d: any) => d.date === WIN[0]).user_price = -1;
    delete data.find((d: any) => d.date === WIN[1]).user_price;
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(w.witnessDate).toBe(WIN[2]);
  });

  it("aucun prix envoyé connu : refus « prix envoyé à SuperHote inconnu », rien n'est écrit", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("sentNone");
    for (const d of (read.scenario.prices[FAKE_LISTING_ID] as any).data) d.user_price = -1;
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REFUSED");
    expect(w.error).toContain("prix envoyé à SuperHote inconnu");
    expect(writeCalls(writer)).toEqual([]);
  });

  it("date réservée ou bloquée côté PriceLabs (user_price −1) mais libre localement : écartée", async () => {
    openGate();
    const { t, prop, read } = await setup("plBooked");
    const data = (read.scenario.prices[FAKE_LISTING_ID] as any).data;
    Object.assign(data.find((d: any) => d.date === WIN[0]), { booking_status: "Booked", user_price: -1 });
    Object.assign(data.find((d: any) => d.date === WIN[1]), { unbookable: 1, user_price: -1 });
    const local = await db.select().from(schema.calendarDays).where(and(eq(schema.calendarDays.propertyId, prop.id), eq(schema.calendarDays.date, WIN[0])));
    expect(local[0].state).toBe("FREE"); // libre côté NuitSignal
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(w.witnessDate).toBe(WIN[2]);
  });

  it("prix envoyé hors des bornes de l'annonce : la date est sautée ; si toutes le sont, le refus le dit", async () => {
    openGate();
    const { t, prop, read } = await setup("sentBounds");
    const data = (read.scenario.prices[FAKE_LISTING_ID] as any).data;
    data.find((d: any) => d.date === WIN[0]).user_price = 99999;
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("VERIFIED");
    expect(w.witnessDate).toBe(WIN[1]);
    const other = await setup("sentBoundsAll");
    for (const d of (other.read.scenario.prices[FAKE_LISTING_ID] as any).data) d.user_price = 99999;
    const r = await startWitness(other.t.actor, other.prop.id, { confirmed: true });
    expect(r.status).toBe("REFUSED");
    expect(r.error).toContain("le prix envoyé à SuperHote dépasse le prix maximum de l'annonce");
    expect(writeCalls(other.writer)).toEqual([]);
  });

  it("aucune date convenable : refus, rien n'est écrit, trace au journal", async () => {
    openGate();
    const { t, prop, writer } = await setup("nodate");
    await db.update(schema.calendarDays).set({ state: "BLOCKED" }).where(and(eq(schema.calendarDays.propertyId, prop.id), eq(schema.calendarDays.state, "FREE")));
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REFUSED");
    expect(w.error).toContain("Aucune date de J+45 à J+89 ne convient");
    expect(w.error).toMatch(/\d+ dates écartées \(\d+ × date bloquée\)/);
    expect(writeCalls(writer)).toEqual([]);
    expect(await rowsOf(t.tenantId)).toEqual([]);
    expect(await auditOf(t.tenantId, "witness.refused")).toHaveLength(1);
  });
});

describe("écriture témoin : garde-fous (mêmes conditions que les vraies écritures)", () => {
  it("verrou fermé : « Écriture désactivée sur cet environnement », aucun appel, aucune ligne, trace au journal d'audit", async () => {
    const { t, prop, read, writer } = await setup("closed");
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toMatchObject({ kind: "REFUSED", message: expect.stringMatching(/^Écriture désactivée sur cet environnement.*PRICELABS_WRITE_ENABLED/) });
    expect(read.calls).toEqual([]); expect(writer.calls).toEqual([]);
    expect(await rowsOf(t.tenantId)).toEqual([]);
    expect(await db.select().from(writeWitnesses).where(eq(writeWitnesses.tenantId, t.tenantId))).toEqual([]);
    expect(await auditOf(t.tenantId, "witness.refused")).toHaveLength(1);
    const view = await witnessView(t.tenantId, prop);
    expect(view.gateOpen).toBe(false); expect(view.block).toContain("Écriture désactivée sur cet environnement");
  });

  it("verrou fermé par une valeur autre que « true »", async () => {
    process.env.PRICELABS_WRITE_ENABLED = "oui";
    const { t, prop, writer } = await setup("closed2");
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toBeInstanceOf(WitnessError);
    expect(writer.calls).toEqual([]);
  });

  it("coupe-circuit actif : refusé, aucun appel", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("kill");
    await db.insert(integrations).values({ id: newId("int"), tenantId: t.tenantId, provider: "pricelabs", status: "NOT_CONNECTED", capabilities: {}, killSwitch: true });
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toMatchObject({ message: expect.stringContaining("Coupe-circuit actif") });
    expect(read.calls).toEqual([]); expect(writer.calls).toEqual([]);
    expect(await rowsOf(t.tenantId)).toEqual([]);
  });

  it("coupe-circuit levé pendant la lecture : l'envoi est refusé après le journal, rien n'est écrit, le témoin est en échec", async () => {
    openGate();
    const { t, prop, writer } = await setup("kill2");
    const real = writer.getOverrides.bind(writer);
    writer.getOverrides = async (...a) => { const r = await real(...a); await db.insert(integrations).values({ id: newId("int"), tenantId: t.tenantId, provider: "pricelabs", status: "NOT_CONNECTED", capabilities: {}, killSwitch: true }).onConflictDoNothing(); return r; };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("FAILED");
    expect(writeCalls(writer)).toEqual([]);
    expect((w.steps[1] as any).detail).toContain("Coupe-circuit actif");
    expect((await rowsOf(t.tenantId)).map((r) => r.status)).toEqual(["FAILED"]);
  });

  it("un prix daté apparu sur la date choisie juste avant l'écriture : refusé, rien n'est envoyé, relecture limitée à cette seule date", async () => {
    openGate();
    const { t, prop, writer } = await setup("overrideRace");
    const real = writer.getOverrides.bind(writer);
    let injected = false;
    writer.getOverrides = async (id, pms, from, to, pr) => {
      if (from === to && !injected) { injected = true; writer.overrides.set(id, new Map([[from, { date: from, price: "321", price_type: "fixed" }]])); }
      return real(id, pms, from, to, pr);
    };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("FAILED");
    expect(injected).toBe(true);
    expect(writeCalls(writer)).toEqual([]);
    expect((w.steps[1] as any).detail).toContain("Un prix daté existe désormais");
    expect(writer.overrides.get(FAKE_LISTING_ID)?.get(w.witnessDate!)).toMatchObject({ price: "321" }); // celui de quelqu'un d'autre n'est pas touché
    expect((await rowsOf(t.tenantId)).map((r) => r.status)).toEqual(["FAILED"]);
  });

  it("drapeau « écriture automatique » coupé pour le logement : refusé", async () => {
    openGate();
    const { t, prop, writer } = await setup("flag");
    await setFlag(t.actor, { flag: "write.api", scope: "PROPERTY", scopeId: prop.id, enabled: false });
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toBeInstanceOf(WitnessError);
    expect(writer.calls).toEqual([]);
  });

  it("jamais sur un logement de démonstration", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("demo", { demo: true });
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toMatchObject({ message: expect.stringContaining("démonstration") });
    expect(read.calls).toEqual([]); expect(writer.calls).toEqual([]);
  });

  it("sans le droit d'exécuter une écriture PriceLabs : refus consigné (accès), aucun appel ; un analyste ne peut pas non plus relancer un retrait", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("rights");
    const reader = { ...t.actor, role: "ANALYST" as const };
    await expect(startWitness(reader, prop.id, { confirmed: true })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(read.calls).toEqual([]); expect(writer.calls).toEqual([]);
    expect(await auditOf(t.tenantId, "access.denied")).toHaveLength(1);
    await expect(retryWitnessRollback(reader, "wit_inconnu")).rejects.toBeInstanceOf(WitnessError);
  });

  it("sans confirmation explicite : refusé avant toute lecture ou écriture", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("noconfirm");
    await expect(startWitness(t.actor, prop.id, { confirmed: false })).rejects.toMatchObject({ kind: "VALIDATION", message: expect.stringContaining("Confirmation explicite") });
    expect(read.calls).toEqual([]); expect(writer.calls).toEqual([]);
  });

  it("logement sans annonce rattachée : refus clair", async () => {
    openGate();
    const t = await makeTenant("bare"), id = await makeProperty(t.tenantId);
    await expect(startWitness(t.actor, id, { confirmed: true })).rejects.toMatchObject({ message: expect.stringContaining("Aucune annonce PriceLabs") });
  });
});

describe("écriture témoin : échecs, un seul à la fois, isolation", () => {
  it("lecture préalable impossible : aucun appel d'écriture, témoin refusé", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("readfail");
    read.listListings = async () => { throw new Error("panne"); };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REFUSED");
    expect((w.steps[0] as any)).toMatchObject({ status: "FAILED", detail: expect.stringContaining("Aucun appel d'écriture n'a été fait") });
    expect(writeCalls(writer)).toEqual([]);
    expect(await rowsOf(t.tenantId)).toEqual([]);
  });

  it("annonce dont la synchronisation est coupée chez PriceLabs : précondition refusée, rien n'est écrit", async () => {
    openGate();
    const { t, prop, read, writer } = await setup("push");
    (read.scenario.listings[0] as any).push_enabled = false;
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REFUSED");
    expect((w.steps[0] as any).detail).toContain("synchronisation des prix est désactivée");
    expect(writeCalls(writer)).toEqual([]);
  });

  it("refus de PriceLabs (403) : témoin en échec, journal FAILED, aucun prix daté, pas de retrait inutile", async () => {
    openGate();
    const { t, prop, writer } = await setup("403");
    writer.failWrites = { status: 403 };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("FAILED");
    expect(w.steps.map((s: any) => s.status)).toEqual(["OK", "FAILED", "SKIPPED", "SKIPPED"]);
    expect((await rowsOf(t.tenantId)).map((r) => r.status)).toEqual(["FAILED"]);
    expect(writer.calls.filter((c) => c.method === "deleteOverrides")).toEqual([]);
    expect(await latestVerifiedWitness(t.tenantId)).toBeNull();
    expect(await auditOf(t.tenantId, "witness.failed")).toHaveLength(1);
  });

  it("écriture non confirmée par la relecture : jamais vérifiée, mais le prix daté est retiré", async () => {
    openGate();
    const { t, prop, writer } = await setup("noconf");
    const real = writer.getOverrides.bind(writer);
    let reads = 0;
    // lectures des prix datés : 1 précondition, 2 juste avant l'écriture, 3 relecture après l'écriture (celle qui devient illisible)
    writer.getOverrides = async (...a) => { reads++; if (reads === 3) writer.brokenOverrideRead = true; try { return await real(...a); } finally { if (reads === 3) writer.brokenOverrideRead = false; } };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("FAILED");
    expect(w.steps.map((s: any) => s.status)).toEqual(["OK", "OK", "FAILED", "OK"]);
    expect([...(writer.overrides.get(FAKE_LISTING_ID)?.values() ?? [])]).toEqual([]);
    expect(await latestVerifiedWitness(t.tenantId)).toBeNull();
  });

  it("retrait en échec : REVERT_FAILED, alerte levée ; le retrait relancé réussit et le témoin devient vérifié", async () => {
    openGate();
    const { t, prop, writer } = await setup("revert");
    writer.deleteOverrides = async () => { throw new WriteError("PriceLabs ne répond pas"); };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REVERT_FAILED");
    expect(w.steps.map((s: any) => s.status)).toEqual(["OK", "OK", "OK", "FAILED"]);
    expect(writer.overrides.get(FAKE_LISTING_ID)?.get(w.witnessDate!)).toBeTruthy(); // le prix daté est resté
    const alerts = await db.select().from(schema.executionAlerts).where(eq(schema.executionAlerts.tenantId, t.tenantId));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: "ROLLBACK_FAILED", status: "OPEN", propertyId: prop.id });
    expect(await latestVerifiedWitness(t.tenantId)).toBeNull();
    // le retrait refuse de partir verrou fermé
    delete process.env.PRICELABS_WRITE_ENABLED;
    await expect(retryWitnessRollback(t.actor, w.id)).rejects.toMatchObject({ message: expect.stringContaining("Écriture désactivée") });
    openGate();
    // le retrait relancé : sain, le témoin est vérifié, l'alerte est résolue
    delete (writer as any).deleteOverrides;
    const again = await retryWitnessRollback(t.actor, w.id);
    expect(again.status).toBe("VERIFIED");
    expect([...(writer.overrides.get(FAKE_LISTING_ID)?.values() ?? [])]).toEqual([]);
    expect((await db.select().from(schema.executionAlerts).where(eq(schema.executionAlerts.tenantId, t.tenantId)))[0].status).toBe("RESOLVED");
    expect((await latestVerifiedWitness(t.tenantId))?.id).toBe(w.id);
  });

  it("retrait bloqué par le coupe-circuit : REVERT_FAILED, et l'alerte dit quoi faire", async () => {
    openGate();
    const { t, prop, writer } = await setup("blockedRollback");
    const real = writer.setPriceOverrides.bind(writer);
    writer.setPriceOverrides = async (...a) => { const r = await real(...a); await db.insert(integrations).values({ id: newId("int"), tenantId: t.tenantId, provider: "pricelabs", status: "NOT_CONNECTED", capabilities: {}, killSwitch: true }).onConflictDoNothing(); return r; };
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    expect(w.status).toBe("REVERT_FAILED");
    expect((w.steps[3] as any).detail).toContain("Coupe-circuit actif");
    expect((w.steps[3] as any).detail).toContain(WITNESS_BLOCKED_ROLLBACK_HINT);
    const [alert] = await db.select().from(schema.executionAlerts).where(eq(schema.executionAlerts.tenantId, t.tenantId));
    expect(alert.detail).toContain("Rétablir l'écriture (lever le coupe-circuit / rouvrir le verrou) puis relancer le retrait, ou supprimer le prix daté directement dans PriceLabs");
    expect(writer.overrides.get(FAKE_LISTING_ID)?.get(w.witnessDate!)).toBeTruthy(); // le prix daté est resté
  });

  it("la clôture ne met à jour qu'un témoin « en cours » ou « interrompu » : un statut terminal n'est jamais écrasé", async () => {
    const t = await makeTenant("settle"), propId = await makeProperty(t.tenantId, "Logement settle");
    const mk = async (status: any) => { const id = newId("wit"); await db.insert(writeWitnesses).values({ id, tenantId: t.tenantId, propertyId: propId, status, listingId: FAKE_LISTING_ID, startedBy: t.actor.id }); return id; };
    const done = new Date();
    for (const terminal of ["VERIFIED", "REVERT_FAILED", "FAILED", "REFUSED"]) {
      const id = await mk(terminal);
      expect(await settleWitnessRow(db, id, { status: "FAILED", error: "écrasé", finishedAt: done })).toBeNull();
      const [row] = await db.select().from(writeWitnesses).where(eq(writeWitnesses.id, id));
      expect(row.status).toBe(terminal);
      expect(row.error).toBeNull();
    }
    for (const open of ["RUNNING", "INTERRUPTED"]) {
      const id = await mk(open);
      expect(await settleWitnessRow(db, id, { status: "VERIFIED", finishedAt: done })).toMatchObject({ id, status: "VERIFIED" });
    }
  });

  it("un seul témoin à la fois par logement : un second est refusé tant que le premier est en cours ; un témoin oublié est libéré", async () => {
    openGate();
    const { t, prop, writer } = await setup("one");
    const runningId = newId("wit");
    await db.insert(writeWitnesses).values({ id: runningId, tenantId: t.tenantId, propertyId: prop.id, status: "RUNNING", startedBy: t.userId });
    await expect(startWitness(t.actor, prop.id, { confirmed: true })).rejects.toMatchObject({ kind: "CONFLICT", message: expect.stringContaining("déjà en cours") });
    expect(writer.calls).toEqual([]);
    // un autre logement n'est pas gêné (l'unicité est par logement)
    const other = await makeProperty(t.tenantId, "Autre");
    await expect(db.insert(writeWitnesses).values({ id: newId("wit"), tenantId: t.tenantId, propertyId: other, status: "RUNNING", startedBy: t.userId })).resolves.toBeDefined();
    // resté « en cours » depuis plus de huit minutes : interrompu, le suivant peut partir
    await db.update(writeWitnesses).set({ updatedAt: new Date(Date.now() - 9 * 60_000) }).where(eq(writeWitnesses.id, runningId));
    expect((await startWitness(t.actor, prop.id, { confirmed: true })).status).toBe("VERIFIED");
    expect((await db.select().from(writeWitnesses).where(eq(writeWitnesses.id, runningId)))[0].status).toBe("INTERRUPTED");
  });

  it("deux lancements simultanés : un seul passe", async () => {
    openGate();
    const { t, prop } = await setup("race");
    const res = await Promise.allSettled([startWitness(t.actor, prop.id, { confirmed: true }), startWitness(t.actor, prop.id, { confirmed: true })]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")[0]).toMatchObject({ reason: expect.objectContaining({ kind: "CONFLICT" }) });
  });

  it("idempotence : une seconde écriture pour le même témoin est refusée, jamais deux envois", async () => {
    openGate();
    const { t, prop, writer } = await setup("idem");
    const w = await startWitness(t.actor, prop.id, { confirmed: true });
    const sent = writeCalls(writer).length;
    // deux lignes (pose puis retrait) sans ordre garanti par la base : on retient celle de la pose
    const before = (await db.select().from(externalWrites).where(eq(externalWrites.witnessId, w.id))).find((r) => r.idempotencyKey === `${w.id}:APPLY`)!;
    const again = { actionId: null, witnessId: w.id, tenantId: t.tenantId, propertyId: prop.id, target: { apiKey: KEY, listingId: FAKE_LISTING_ID, pms: "superhote" }, plan: { kind: "OVERRIDES" as const, items: [{ date: w.witnessDate as any, priceCents: w.priceCents! }] }, before: { readAt: "", pushEnabled: true, currency: "EUR", limits: { minCents: null, baseCents: null, maxCents: null }, prices: {}, overrides: [] } };
    await expect(sendPriceLabsWrite(again)).rejects.toMatchObject({ code: "IDEMPOTENT", message: expect.stringContaining("ce témoin") });
    expect(writeCalls(writer)).toHaveLength(sent);
    expect((await rowsOf(t.tenantId))).toHaveLength(2);
    expect(before.idempotencyKey).toBe(`${w.id}:APPLY`);
    // un nouveau témoin est un nouvel essai : autre identifiant, autre clé, vérifié aussi
    expect((await startWitness(t.actor, prop.id, { confirmed: true })).status).toBe("VERIFIED");
    expect((await rowsOf(t.tenantId))).toHaveLength(4);
  });

  it("une ligne du journal sans action ni témoin est refusée par la base", async () => {
    const t = await makeTenant("orphan"), id = await makeProperty(t.tenantId);
    await expect(db.insert(externalWrites).values({ id: newId("xw"), tenantId: t.tenantId, propertyId: id, idempotencyKey: newId("k"), phase: "APPLY", kind: "OVERRIDES_SET", status: "PENDING", plan: {}, adapter: "FAKE" })).rejects.toThrow();
    await expect(sendPriceLabsWrite({ actionId: null, tenantId: t.tenantId, propertyId: id, target: { apiKey: "k", listingId: "1", pms: "p" }, plan: { kind: "OVERRIDES", items: [] }, before: {} as any })).rejects.toBeInstanceOf(WriteError);
  });

  it("isolation : un autre propriétaire ne voit, ne lance ni ne retire rien", async () => {
    openGate();
    const a = await setup("iso-a"), b = await makeTenant("iso-b");
    const w = await startWitness(a.t.actor, a.prop.id, { confirmed: true });
    expect(await witnessesOf(b.tenantId, a.prop.id)).toEqual([]);
    expect(await latestVerifiedWitness(b.tenantId)).toBeNull();
    expect((await loadProviderFacts(b.tenantId)).pricelabs.witness).toBeNull();
    expect(await writesOfWitness(b.tenantId, w.id)).toEqual([]);
    await expect(startWitness(b.actor, a.prop.id, { confirmed: true })).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(retryWitnessRollback(b.actor, w.id)).rejects.toMatchObject({ kind: "NOT_FOUND" });
  });

  it("la preuve ne vaut que pour le rattachement vérifié : annonce détachée ou clé remplacée, l'indicateur disparaît", async () => {
    openGate();
    const { t, prop } = await setup("stale");
    await startWitness(t.actor, prop.id, { confirmed: true });
    expect(await latestVerifiedWitness(t.tenantId)).not.toBeNull();
    await db.update(properties).set({ pricelabs: { ...prop.pricelabs!, keyHint: "autre-clé" } }).where(eq(properties.id, prop.id));
    expect(await latestVerifiedWitness(t.tenantId)).toBeNull();
    await db.update(properties).set({ pricelabs: prop.pricelabs }).where(eq(properties.id, prop.id));
    expect(await latestVerifiedWitness(t.tenantId)).not.toBeNull();
    await db.update(properties).set({ isDemo: true }).where(eq(properties.id, prop.id));
    expect(await latestVerifiedWitness(t.tenantId)).toBeNull();
  });
});
