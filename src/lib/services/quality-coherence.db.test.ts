import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, newId, schema } from "@/db";
import { DIRECT_BULK_THRESHOLD } from "@/lib/reservations/coherence";
import { makeProperty, makeTenant } from "@/test/db";
import { getQuality } from "./quality";

// US-054 (suite, lot 1) : contrôles automatiques de cohérence des réservations, lus en base et isolés par propriétaire.
type Row = Partial<typeof schema.reservations.$inferInsert> & { externalId: string };
const put = async (tenantId: string, propertyId: string, rows: Row[]) => {
  for (const r of rows) await db.insert(schema.reservations).values({ id: newId("res"), tenantId, propertyId, channel: "BOOKING", checkIn: "2026-06-10", checkOut: "2026-06-13", nights: 3, grossRoomCents: 30000, status: "CONFIRMED", bookedAt: "2026-05-01", source: "SUPERHOTE", ...r });
};
const setup = async (name: string) => { const t = await makeTenant(name); return { ...t, id: await makeProperty(t.tenantId, name) }; };
const item = async (t: { tenantId: string; id: string }, key: string) => (await getQuality(t.tenantId, t.id)).items.find((i) => i.key === key)!;
const KEYS = ["directOverlap", "doubleNights", "zeroAmount", "directBulk"];

describe("contrôles de cohérence dans la qualité du logement", () => {
  it("logement sans réservation : quatre conseils satisfaits, rien de bloquant en plus", async () => {
    const t = await setup("coh0");
    const q = await getQuality(t.tenantId, t.id);
    for (const k of KEYS) expect(q.items.find((i) => i.key === k), k).toMatchObject({ severity: "ADVISORY", ok: true, fix: "ecarts" });
    expect(q.blockers).not.toEqual(expect.arrayContaining(KEYS));
    expect(q.warnings).not.toEqual(expect.arrayContaining(KEYS));
  });

  it("fiche « Direct » sur un séjour Booking : alerte avec le détail, sans donnée personnelle ; conseil non bloquant", async () => {
    const t = await setup("coh1");
    await put(t.tenantId, t.id, [{ externalId: "b1" }, { externalId: "d1", channel: "DIRECT", grossRoomCents: 28000 }, { externalId: "c1", channel: "DIRECT", status: "CANCELLED" }, { externalId: "n1", channel: "AIRBNB", checkIn: "2026-06-13", checkOut: "2026-06-15", nights: 2 }]);
    const q = await getQuality(t.tenantId, t.id);
    const i = q.items.find((x) => x.key === "directOverlap")!;
    expect(i).toMatchObject({ ok: false, severity: "ADVISORY", fix: "ecarts" });
    expect(i.finding!.lines.map((l) => [l.externalId, l.channel, l.amountCents]).sort()).toEqual([["b1", "BOOKING", 30000], ["d1", "DIRECT", 28000]]);
    expect(JSON.stringify(i.finding)).not.toMatch(/guest|voyageur|email|phone/i);
    expect(q.warnings).toContain("directOverlap");
    expect(q.blockers).not.toContain("directOverlap");
    expect((await item(t, "doubleNights")).ok).toBe(false); // les deux sont confirmées sur les mêmes nuits : comptées deux fois aussi
  });

  it("nuits comptées deux fois, réservation à 0 €, fiches « Direct » en masse", async () => {
    const t = await setup("coh2");
    await put(t.tenantId, t.id, [
      { externalId: "a", channel: "AIRBNB" }, { externalId: "b", channel: "BOOKING", checkIn: "2026-06-12", checkOut: "2026-06-14", nights: 2 },
      { externalId: "z", channel: "AIRBNB", checkIn: "2026-08-01", checkOut: "2026-08-03", nights: 2, grossRoomCents: 0, status: "BLOCKED" },
      ...Array.from({ length: DIRECT_BULK_THRESHOLD }, (_, k) => ({ externalId: `m${k}`, channel: "DIRECT", checkIn: `2026-09-${String(k + 1).padStart(2, "0")}`, checkOut: `2026-09-${String(k + 2).padStart(2, "0")}`, nights: 1, bookedAt: "2025-12-03" })),
    ]);
    expect(await item(t, "doubleNights")).toMatchObject({ ok: false, finding: { count: 1 } });
    expect(await item(t, "zeroAmount")).toMatchObject({ ok: false, finding: { count: 1, lines: [{ externalId: "z" }] } });
    expect(await item(t, "directBulk")).toMatchObject({ ok: false, finding: { count: DIRECT_BULK_THRESHOLD, days: [{ date: "2025-12-03", count: DIRECT_BULK_THRESHOLD }] } });
    expect((await item(t, "directOverlap")).ok).toBe(true);
  });

  it("fiche écartée par le propriétaire (confirmation d'après relevé, migration 0040) : plus d'alerte ; elle réapparaît dès que la fiche change", async () => {
    const t = await setup("coh3");
    await put(t.tenantId, t.id, [{ externalId: "b1" }, { externalId: "d1", channel: "DIRECT", status: "DUPLICATE" }]);
    expect((await item(t, "directOverlap")).ok).toBe(false);
    await db.insert(schema.statementConfirmations).values({
      id: newId("stc"), tenantId: t.tenantId, propertyId: t.id, externalId: "releve:BOOKING:9000000012", channel: "BOOKING", reference: "9000000012", kind: "ADDED", taxCents: 0,
      checkIn: "2026-06-10", checkOut: "2026-06-13", lineAmountCents: 30000, sourceStatus: "CONFIRMED", sourceGrossRoomCents: 0,
      replaced: { externalId: "d1", grossRoomCents: 30000, cleaningCents: null }, confirmedBy: t.userId, confirmedByName: "Test",
    });
    expect((await item(t, "directOverlap")).ok).toBe(true);
    await db.update(schema.reservations).set({ grossRoomCents: 25000 }).where(and(eq(schema.reservations.tenantId, t.tenantId), eq(schema.reservations.propertyId, t.id), eq(schema.reservations.externalId, "d1"))); // la source l'a modifiée : elle compte de nouveau
    expect((await item(t, "directOverlap")).ok).toBe(false);
  });

  it("isolation : les réservations d'un autre propriétaire ne déclenchent rien, et ne se lisent pas", async () => {
    const a = await setup("cohA"), b = await setup("cohB");
    await put(a.tenantId, a.id, [{ externalId: "b1" }, { externalId: "d1", channel: "DIRECT" }, { externalId: "z1", grossRoomCents: 0 }]);
    expect((await item(a, "directOverlap")).ok).toBe(false);
    expect((await item(b, "directOverlap")).ok).toBe(true);
    expect((await item(b, "zeroAmount")).ok).toBe(true);
    // même identifiants de réservation chez B : aucun mélange avec A
    await put(b.tenantId, b.id, [{ externalId: "b1" }, { externalId: "d1", channel: "DIRECT", checkIn: "2026-07-01", checkOut: "2026-07-03", nights: 2 }]);
    expect((await item(b, "directOverlap")).ok).toBe(true);
    // le logement de A, lu avec l'espace de B : introuvable
    await expect(getQuality(b.tenantId, a.id)).rejects.toThrow(/introuvable/i);
    // deux logements du même propriétaire : chacun les siens
    const second = await makeProperty(a.tenantId, "second");
    expect((await item({ tenantId: a.tenantId, id: second }, "directOverlap")).ok).toBe(true);
  });
});
