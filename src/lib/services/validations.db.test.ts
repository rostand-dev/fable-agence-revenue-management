import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { floorFingerprint } from "@/lib/activation-gates";
import type { EconomicModel } from "@/lib/engine/types";
import { makeTenant } from "@/test/db";
import { confirmMapping, getMapping } from "./mapping";
import { createProperty, PortfolioError } from "./portfolio";
import { activateProperty, getQuality } from "./quality";
import { getValidations, validateFloors } from "./validations";
import { attestFromStatements, REFUNDED_CSV } from "@/test/statements-attested";
import { confirmRefund, importStatement } from "./statements";

type T = Awaited<ReturnType<typeof makeTenant>>;
let a: T, b: T;
beforeAll(async () => { a = await makeTenant("A-val"); b = await makeTenant("B-val"); });
const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof PortfolioError) return e.code + ": " + e.message; throw e; } throw new Error("aurait dû échouer"); };
const ECON = { cleaningFeeChargedCents: 5000, cleaningCostCents: 4000, linenCostCents: 1000, nightlyVariableCostCents: 500, hardContributionPerNightCents: 3000, strategyContributionPerNightCents: 4000, channels: { AIRBNB: { commissionPct: 15.5, paymentFeePct: 0 } } };
const fp = (e: object = ECON) => floorFingerprint(e as unknown as EconomicModel)!;
const rows = (t: T, id: string, kind?: string) => db.select().from(schema.activationValidations).where(and(eq(schema.activationValidations.tenantId, t.tenantId), eq(schema.activationValidations.propertyId, id), ...(kind ? [eq(schema.activationValidations.kind, kind)] : [])));
const events = (t: T, type: string) => db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.tenantId, t.tenantId), eq(schema.auditEvents.type, type)));

/** Logement en observation depuis `days` jours, économie complète, mapping confirmé : seules les validations manquent. */
async function shadow(t: T, name: string, days = 20) {
  const { id } = await createProperty(t.actor, { name, city: "Lille", kind: "T2", bedrooms: 2 });
  await db.update(schema.properties).set({
    status: "SHADOW", reconciliationRequired: true, economics: ECON as never, strategy: { basePriceCents: 12000, minPriceCents: 8000, maxPriceCents: 20000, minStay: 2 } as never,
    pricelabs: { apiKeyEnc: "x", listingId: "pl1", pms: "superhote", listingName: "Annonce", candidates: [{ id: "pl1", pms: "superhote", name: "Annonce", city: "Lille", bedrooms: 2 }], lastSync: { ok: true, at: new Date().toISOString(), days: 90 } } as never,
    onboarding: { step: "verification", completedAt: new Date(Date.now() - days * 86_400_000).toISOString() } as never,
  }).where(eq(schema.properties.id, id));
  await confirmMapping(t.actor, id, false, (await getMapping(t.tenantId, id)).fingerprint);
  return id;
}

describe("validations avant activation (US-024)", () => {
  it("sans validation : les trois points restent bloquants, l'activation est refusée avec le détail", async () => {
    const id = await shadow(a, "Sans validation", 3);
    const q = await getQuality(a.tenantId, id);
    expect(q.blockers).toEqual(["shadow", "floors", "reconciliation"]);
    expect(await code(activateProperty(a.actor, id))).toMatch(/Observation d'au moins 14 jours \(Observation depuis 3 jours sur 14/);
  });
  it("planchers : validation tracée, grille et empreinte conservées ; périmée dès que les coûts changent", async () => {
    const id = await shadow(a, "Planchers");
    await validateFloors(a.actor, id, fp(), "relu avec le propriétaire");
    const [r] = await rows(a, id, "FLOORS");
    expect(r).toMatchObject({ fingerprint: fp(), validatedBy: a.actor.id, note: "relu avec le propriétaire" });
    expect((r.payload as { grid: unknown[] }).grid).toHaveLength(3); // 1 canal × 2, 7 et 28 nuits
    expect((await events(a, "property.floors_validated")).filter((e) => e.entityId === id)).toHaveLength(1);
    expect((await getQuality(a.tenantId, id)).blockers).not.toContain("floors");
    await db.update(schema.properties).set({ economics: { ...ECON, cleaningCostCents: 4500 } as never }).where(eq(schema.properties.id, id));
    expect((await getQuality(a.tenantId, id)).blockers).toContain("floors");
    expect((await getValidations(a.tenantId, id)).floors.status).toBe("STALE");
  });
  it("planchers : refusée si la grille a changé depuis l'affichage, si le modèle est incomplet, ou si l'empreinte est absente", async () => {
    const id = await shadow(a, "Planchers refus");
    expect(await code(validateFloors(a.actor, id, undefined, ""))).toMatch(/^CONFLICT/);
    expect(await code(validateFloors(a.actor, id, "0".repeat(32), ""))).toMatch(/^CONFLICT: Les planchers ont changé/);
    expect(await code(validateFloors(a.actor, id, fp(), "x".repeat(301)))).toMatch(/300 caractères/);
    await db.update(schema.properties).set({ economics: {} as never }).where(eq(schema.properties.id, id));
    expect(await code(validateFloors(a.actor, id, fp(), ""))).toMatch(/^INVALID: .*incomplet/);
    expect(await rows(a, id)).toHaveLength(0);
  });
  it("relevés : activation refusée tant qu'un remboursement reste à confirmer, puis acceptée une fois confirmé", async () => {
    const id = await shadow(a, "Remboursement");
    await validateFloors(a.actor, id, fp(), ""); await attestFromStatements(a.actor, id);
    await importStatement(a.actor, id, REFUNDED_CSV, []);
    expect((await getQuality(a.tenantId, id)).blockers).toEqual(["reconciliation"]);
    expect(await code(activateProperty(a.actor, id))).toMatch(/en écart de plus de 1 %/);
    await confirmRefund(a.actor, id, "AIRBNB", "HMTEST0001", 12900);
    await activateProperty(a.actor, id);
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status).toBe("ACTIVE");
  });
  it("tout validé et observation de 14 jours écoulés : l'activation passe ; à 13 jours elle est refusée", async () => {
    const early = await shadow(a, "Treize jours", 13);
    await validateFloors(a.actor, early, fp(), ""); await attestFromStatements(a.actor, early);
    expect((await getQuality(a.tenantId, early)).blockers).toEqual(["shadow"]);
    expect(await code(activateProperty(a.actor, early))).toMatch(/Observation d'au moins 14 jours/);
    const ok = await shadow(a, "Quatorze jours", 14);
    await validateFloors(a.actor, ok, fp(), ""); await attestFromStatements(a.actor, ok);
    await activateProperty(a.actor, ok);
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, ok)))[0].status).toBe("ACTIVE");
  });
  it("logement actif : des coûts modifiés périment les planchers, qui se revalident (tracé), sans rouvrir l'activation", async () => {
    const id = await shadow(a, "Actif à revalider");
    await validateFloors(a.actor, id, fp(), "avant activation");
    await attestFromStatements(a.actor, id);
    await activateProperty(a.actor, id);
    const changed = { ...ECON, cleaningCostCents: 4500 };
    await db.update(schema.properties).set({ economics: changed as never }).where(eq(schema.properties.id, id));
    const stale = await getValidations(a.tenantId, id);
    expect(stale.status).toBe("ACTIVE");
    expect(stale.floors.status).toBe("STALE");
    expect(await code(validateFloors(a.actor, id, fp(), ""))).toMatch(/^CONFLICT/); // l'empreinte vue doit être celle de la grille courante
    await validateFloors(a.actor, id, fp(changed), "après changement de coûts");
    expect((await getValidations(a.tenantId, id)).floors.status).toBe("OK");
    expect(await rows(a, id, "FLOORS")).toHaveLength(2);
    expect((await getQuality(a.tenantId, id)).blockers).not.toContain("floors");
    const ev = (await events(a, "property.floors_validated")).filter((e) => e.entityId === id);
    expect(ev).toHaveLength(2);
    expect(ev.some((e) => (e.payload as { propertyStatus?: string }).propertyStatus === "ACTIVE" && /revalide/.test(e.summary))).toBe(true);
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status).toBe("ACTIVE");
    expect(await code(validateFloors(b.actor, id, fp(changed), ""))).toMatch(/^NOT_FOUND/);
  });
  it("statuts et espaces : ni création, ni démonstration, ni autre espace", async () => {
    const { id: onb } = await createProperty(a.actor, { name: "En création", city: "Lille", kind: "T2" });
    expect(await code(validateFloors(a.actor, onb, fp(), ""))).toMatch(/^INVALID: Les validations se font une fois l'observation/);
    const demo = await shadow(a, "Démo"); await db.update(schema.properties).set({ isDemo: true }).where(eq(schema.properties.id, demo));
    expect(await code(validateFloors(a.actor, demo, fp(), ""))).toMatch(/démonstration/);
    const id = await shadow(a, "Autre espace");
    expect(await code(validateFloors(b.actor, id, fp(), ""))).toMatch(/^NOT_FOUND/);
    expect(await code(getValidations(b.tenantId, id) as Promise<unknown>)).toMatch(/^NOT_FOUND/);
    expect(await rows(a, id)).toHaveLength(0);
  });
  it("courses : deux validations simultanées gardent la dernière ; validation et activation simultanées ne laissent pas un logement actif sans validation", async () => {
    const id = await shadow(a, "Courses");
    await Promise.all([validateFloors(a.actor, id, fp(), "première"), validateFloors(a.actor, id, fp(), "seconde")]);
    expect(await rows(a, id, "FLOORS")).toHaveLength(2);
    await attestFromStatements(a.actor, id);
    const r = await Promise.allSettled([activateProperty(a.actor, id), validateFloors(a.actor, id, fp(), "pendant l'activation")]);
    const st = (await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status;
    expect(st).toBe("ACTIVE");
    expect(r[0].status).toBe("fulfilled");
    expect(await rows(a, id, "FLOORS")).toHaveLength(3); // les deux premières et celle faite pendant l'activation
    expect(r[1].status).toBe("fulfilled"); // avant ou après l'activation, la validation passe : les planchers se revalident aussi sur un logement actif
  });
  it("coûts modifiés pendant la validation : la grille périmée est refusée ou la validation devient périmée, jamais valide à tort", async () => {
    const id = await shadow(a, "Course coûts");
    const changed = { ...ECON, cleaningCostCents: 4500 };
    await Promise.allSettled([validateFloors(a.actor, id, fp(), ""), db.update(schema.properties).set({ economics: changed as never }).where(eq(schema.properties.id, id))]);
    const v = await getValidations(a.tenantId, id);
    expect(v.fingerprint).toBe(fp(changed));
    expect(v.floors.status).toMatch(/^(STALE|NONE)$/);
    expect((await getQuality(a.tenantId, id)).blockers).toContain("floors");
  });
  it("date de lancement future : observation non satisfaite", async () => {
    const id = await shadow(a, "Limites");
    await validateFloors(a.actor, id, fp(), "");
    await attestFromStatements(a.actor, id);
    expect((await getQuality(a.tenantId, id)).blockers).toEqual([]);
    await db.update(schema.properties).set({ onboarding: { step: "verification", completedAt: new Date(Date.now() + 86_400_000).toISOString() } as never }).where(eq(schema.properties.id, id));
    expect((await getQuality(a.tenantId, id)).blockers).toContain("shadow");
  });
  it("ACTIVATION_SHADOW_MIN_DAYS : 0 lève le délai (floors et rapprochement restent exigés), valeur invalide = 14, durée appliquée tracée", async () => {
    const saved = process.env.ACTIVATION_SHADOW_MIN_DAYS;
    try {
      const id = await shadow(a, "Délai nul", 1);
      process.env.ACTIVATION_SHADOW_MIN_DAYS = "abc";
      expect((await getQuality(a.tenantId, id)).blockers).toEqual(["shadow", "floors", "reconciliation"]);
      process.env.ACTIVATION_SHADOW_MIN_DAYS = "0";
      expect((await getQuality(a.tenantId, id)).blockers).toEqual(["floors", "reconciliation"]); // seul le délai disparaît
      await validateFloors(a.actor, id, fp(), ""); await attestFromStatements(a.actor, id);
      await activateProperty(a.actor, id);
      const ev = (await events(a, "property.activated")).find((e) => e.entityId === id)!;
      expect((ev.payload as { shadowMinDays: number }).shadowMinDays).toBe(0);
      const none = await shadow(a, "Sans date", 1);
      await db.update(schema.properties).set({ onboarding: { step: "verification" } as never }).where(eq(schema.properties.id, none));
      expect((await getQuality(a.tenantId, none)).items.find((i) => i.key === "shadow")?.ok).toBe(false); // date de lancement inconnue : même à 0
    } finally { if (saved === undefined) delete process.env.ACTIVATION_SHADOW_MIN_DAYS; else process.env.ACTIVATION_SHADOW_MIN_DAYS = saved; }
  });
});

// US-054 (suite, lot 3) : le critère « rapprochement sur relevés » suit le marqueur pilote.
describe("critère de rapprochement selon le marqueur pilote (US-054, lot 3)", () => {
  const setPilot = (id: string, v: boolean) => db.update(schema.properties).set({ reconciliationRequired: v }).where(eq(schema.properties.id, id));
  const reco = async (t: T, id: string) => (await getQuality(t.tenantId, id)).items.find((i) => i.key === "reconciliation")!;
  const direct = async (t: T, id: string) => {
    for (const [ext, channel, gross] of [["b1", "BOOKING", 30000], ["d1", "DIRECT", 28000]] as const)
      await db.insert(schema.reservations).values({ id: `res-${id}-${ext}`, tenantId: t.tenantId, propertyId: id, externalId: ext, channel, checkIn: "2026-06-10", checkOut: "2026-06-13", nights: 3, grossRoomCents: gross, status: "CONFIRMED", bookedAt: "2026-05-01", source: "SUPERHOTE" } as never);
  };
  it("pilote sans relevé : bloquant, activation refusée avec le motif", async () => {
    const id = await shadow(a, "Pilote sans relevé");
    await validateFloors(a.actor, id, fp(), "");
    const q = await getQuality(a.tenantId, id);
    expect(q.reconciliationRequired).toBe(true);
    expect(q.blockers).toEqual(["reconciliation"]);
    expect(await reco(a, id)).toMatchObject({ severity: "BLOCKING", ok: false });
    expect(await code(activateProperty(a.actor, id))).toMatch(/^INVALID: Activation refusée.*Réservations rapprochées \(échantillon\)/);
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status).toBe("SHADOW");
  });
  it("non pilote sans relevé : état « non requis », conseil, activation possible et tracée", async () => {
    const id = await shadow(a, "Non pilote sans relevé");
    await setPilot(id, false);
    await validateFloors(a.actor, id, fp(), "");
    const q = await getQuality(a.tenantId, id);
    expect(q).toMatchObject({ canActivate: true, blockers: [], reconciliationRequired: false, reconciliationStatus: "NOT_REQUIRED" });
    expect(q.warnings).toContain("reconciliation");
    expect(await reco(a, id)).toMatchObject({ severity: "ADVISORY", ok: false });
    expect((await getValidations(a.tenantId, id)).reconciliation.status).toBe("NOT_REQUIRED");
    await activateProperty(a.actor, id);
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status).toBe("ACTIVE");
    const ev = (await events(a, "property.activated")).find((e) => e.entityId === id)!;
    expect(ev.payload).toMatchObject({ reconciliationRequired: false, reconciliation: { status: "NOT_REQUIRED" } });
    expect((ev.payload as { checks: { key: string; severity: string }[] }).checks.find((c) => c.key === "reconciliation")).toMatchObject({ severity: "ADVISORY", ok: false });
  });
  it("la bascule pilote ↔ non pilote est réversible : le critère suit", async () => {
    const id = await shadow(a, "Bascule");
    await validateFloors(a.actor, id, fp(), "");
    await setPilot(id, false);
    expect((await getQuality(a.tenantId, id)).canActivate).toBe(true);
    await setPilot(id, true);
    expect(await getQuality(a.tenantId, id)).toMatchObject({ canActivate: false, blockers: ["reconciliation"] });
    await setPilot(id, false);
    expect(await getQuality(a.tenantId, id)).toMatchObject({ canActivate: true, blockers: [] });
  });
  it("non pilote avec un doublon « Direct » : alerte visible, activation toujours possible ; isolé par propriétaire", async () => {
    const id = await shadow(a, "Doublon Direct");
    await setPilot(id, false);
    await validateFloors(a.actor, id, fp(), "");
    await direct(a, id);
    const q = await getQuality(a.tenantId, id);
    expect(q.warnings).toEqual(expect.arrayContaining(["directOverlap", "reconciliation"]));
    expect(q.items.find((i) => i.key === "directOverlap")).toMatchObject({ ok: false, severity: "ADVISORY" });
    expect(q.canActivate).toBe(true);
    await expect(getQuality(b.tenantId, id)).rejects.toThrow(); // un autre propriétaire ne lit rien
    await activateProperty(a.actor, id);
  });
  it("un non pilote qui a importé ses relevés garde le résultat affiché comme avant, sans jamais être bloqué", async () => {
    const id = await shadow(a, "Non pilote avec relevé");
    await setPilot(id, false);
    await validateFloors(a.actor, id, fp(), ""); await attestFromStatements(a.actor, id);
    await importStatement(a.actor, id, REFUNDED_CSV, []);
    const q = await getQuality(a.tenantId, id);
    expect(q.reconciliationStatus).not.toBe("NOT_REQUIRED");
    expect(q.blockers).toEqual([]);
    expect((await reco(a, id)).detail).toMatch(/en écart/);
  });
  it("un logement déjà actif ne change pas d'état quand le marqueur ou la checklist change", async () => {
    const id = await shadow(a, "Déjà actif");
    await setPilot(id, false);
    await validateFloors(a.actor, id, fp(), "");
    await activateProperty(a.actor, id);
    await setPilot(id, true); // il devient pilote : la checklist n'est plus satisfaite, mais le statut ne bouge pas
    const q = await getQuality(a.tenantId, id);
    expect(q).toMatchObject({ status: "ACTIVE", canActivate: false });
    expect((await db.select().from(schema.properties).where(eq(schema.properties.id, id)))[0].status).toBe("ACTIVE");
  });
});
