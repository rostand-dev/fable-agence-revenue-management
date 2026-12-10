import { describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";
import { propertiesWithReservations, recentDecisions, reservationsOverlapping } from "./queries";

async function opp(tenantId: string, propertyId: string, code: string, status: string, decidedAt: Date | null, decision: string | null = null) {
  const id = newId("opp");
  await db.insert(schema.opportunities).values({ id, tenantId, propertyId, code, playbook: "PB-01", reasonCode: "T", title: code, stayFrom: "2026-12-01", stayTo: "2026-12-03", dedupeKey: code, signals: [], diagnosis: {}, candidates: [], status, decision, decidedAt, expiresAt: "2026-12-31" });
  return id;
}

describe("recentDecisions", () => {
  it("rend les dix dernières décisions, de la plus récente à la plus ancienne, avec leur action", async () => {
    const t = await makeTenant("dec1"), p = await makeProperty(t.tenantId);
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 12));
    // 12 décisions créées dans le désordre : la date de décision seule classe
    for (const n of [3, 12, 1, 7, 5, 11, 2, 9, 4, 10, 6, 8]) await opp(t.tenantId, p, `D-${n}`, "DECIDED", day(n), "REJECTED");
    await opp(t.tenantId, p, "OUVERT", "OPEN", null);
    await opp(t.tenantId, p, "DIFFERE", "DEFERRED", null);
    await opp(t.tenantId, p, "EXPIRE", "EXPIRED", null);
    await opp(t.tenantId, p, "SANS-DATE", "DECIDED", null, "REJECTED");
    const approved = await opp(t.tenantId, p, "D-20", "DECIDED", day(20), "APPROVED");
    await db.insert(schema.revenueActions).values({ id: newId("act"), tenantId: t.tenantId, propertyId: p, opportunityId: approved, type: "PRICE", label: "Action approuvée", target: {}, parameters: {}, simulation: {}, audit: {}, status: "DRAFT", riskLevel: "LOW", rollbackPlan: "—", idempotencyKey: newId("idem") });
    const rows = await recentDecisions(t.tenantId);
    expect(rows.map((r) => r.code)).toEqual(["D-20", "D-12", "D-11", "D-10", "D-9", "D-8", "D-7", "D-6", "D-5", "D-4"]);
    expect(rows[0].action?.label).toBe("Action approuvée");
    expect(rows[1].action).toBeNull();
  });

  it("isole les espaces", async () => {
    const a = await makeTenant("dec2"), b = await makeTenant("dec3"), p = await makeProperty(a.tenantId);
    await opp(a.tenantId, p, "A-1", "DECIDED", new Date(), "NO_ACTION");
    expect(await recentDecisions(b.tenantId)).toEqual([]);
    expect(await recentDecisions(a.tenantId)).toHaveLength(1);
  });
});

describe("US-124 : réservations lues pour les synthèses (trois derniers mois)", () => {
  async function resa(tenantId: string, propertyId: string, ext: string, checkIn: string, checkOut: string, status = "CONFIRMED") {
    await db.insert(schema.reservations).values({ id: newId("res"), tenantId, propertyId, externalId: ext, channel: "AIRBNB", checkIn, checkOut, nights: 2, grossRoomCents: 20000, status, bookedAt: "2026-01-01", source: "DEMO" });
  }
  it("rend les réservations qui touchent la période [du, au[ : arrivée avant la fin, départ après le début, bornes comprises", async () => {
    const t = await makeTenant("ro1"), p = await makeProperty(t.tenantId);
    await resa(t.tenantId, p, "avant", "2026-01-10", "2026-01-12");       // finie avant la période
    await resa(t.tenantId, p, "finit-le-1er", "2026-01-30", "2026-02-01"); // départ le 1er : aucune nuit dans la période
    await resa(t.tenantId, p, "chevauche-debut", "2026-01-31", "2026-02-02");
    await resa(t.tenantId, p, "dedans", "2026-03-10", "2026-03-14");
    await resa(t.tenantId, p, "chevauche-fin", "2026-04-30", "2026-05-02");
    await resa(t.tenantId, p, "arrive-le-1er-mai", "2026-05-01", "2026-05-03"); // arrivée à la borne exclue
    await resa(t.tenantId, p, "apres", "2026-07-01", "2026-07-04");
    await resa(t.tenantId, p, "annulee", "2026-03-20", "2026-03-22", "CANCELLED"); // les annulées sont rendues : c'est l'indicateur qui les écarte, comme avant
    const rows = await reservationsOverlapping(t.tenantId, "2026-02-01", "2026-05-01");
    expect(rows.map((r) => r.checkIn).sort()).toEqual(["2026-01-31", "2026-03-10", "2026-03-20", "2026-04-30"]);
    expect(rows[0]).toEqual(expect.objectContaining({ propertyId: p, channel: "AIRBNB", grossRoomCents: 20000, status: expect.any(String), bookedAt: "2026-01-01" }));
  });
  it("isole les espaces", async () => {
    const a = await makeTenant("ro2"), b = await makeTenant("ro3"), pa = await makeProperty(a.tenantId);
    await resa(a.tenantId, pa, "x", "2026-03-10", "2026-03-12");
    expect(await reservationsOverlapping(b.tenantId, "2026-01-01", "2026-12-31")).toEqual([]);
    expect(await reservationsOverlapping(a.tenantId, "2026-01-01", "2026-12-31")).toHaveLength(1);
  });
  it("propertiesWithReservations : les logements qui ont une réservation à n'importe quelle date, pas les autres, pas ceux d'un autre espace", async () => {
    const a = await makeTenant("ro4"), b = await makeTenant("ro5");
    const vieux = await makeProperty(a.tenantId, "Vieux"), recent = await makeProperty(a.tenantId, "Récent"), vide = await makeProperty(a.tenantId, "Vide"), autre = await makeProperty(b.tenantId);
    await resa(a.tenantId, vieux, "v1", "2023-05-01", "2023-05-04");
    await resa(a.tenantId, vieux, "v2", "2023-06-01", "2023-06-04");
    await resa(a.tenantId, recent, "r1", "2026-03-01", "2026-03-04");
    await resa(b.tenantId, autre, "o1", "2026-03-01", "2026-03-04");
    const set = await propertiesWithReservations(a.tenantId);
    expect([...set].sort()).toEqual([vieux, recent].sort());
    expect(set.has(vide)).toBe(false);
    expect(set.has(autre)).toBe(false);
  });
});
