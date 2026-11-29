import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { withTenant } from "@/db/tenant";
import { makeProperty, makeTenant } from "@/test/db";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded, superhoteRaw } from "@/test/statements-sample";
import { parseReconciliation, reconciliationState } from "../activation-gates";
import { mapReservation, type ShReservation } from "../integrations/superhote-map";
import { reconcile, toAttestation } from "../metrics/reconcile";
import { buildSample, type AppReservation } from "../statements/match";
import { parseStatement } from "../statements/parse";
import type { EconomicModel } from "../engine/types";
import { reconcileReservations } from "./reservation-ingest";
import { getValidations, setBookingCollection } from "./validations";

// US-054 de bout en bout : réponse SuperHote → base PostgreSQL → relevés CSV → comparaison à ±1 % → attestation.
const MODEL = { channels: { AIRBNB: { commissionPct: 18.6, paymentFeePct: 0 }, BOOKING: { commissionPct: 17, paymentFeePct: 1.4 } } } as unknown as EconomicModel;
const NOW = new Date("2026-11-29T10:00:00Z");
const source = () => superhoteRaw().map((r) => mapReservation(r) as ShReservation);
const read = (tenantId: string, propertyId: string, reservations: ShReservation[], readAt = NOW) => withTenant(tenantId, (tx) => reconcileReservations(tx, { tenantId, propertyId, model: MODEL, reservations, readAt }));
const stored = async (propertyId: string) => (await db.select().from(schema.reservations).where(eq(schema.reservations.propertyId, propertyId))) as AppReservation[];
const cancelled = () => mapReservation({ ...superhoteRaw()[0], id: "1099", external_id: "HMTESTCANC", status_label: "CANCELLED", checkin: "2026-04-27", checkout: "2026-04-29" }) as ShReservation;
const lines = () => [...parseStatement(AIRBNB_CSV).lines, ...parseStatement(doubleEncoded(BOOKING_CSV)).lines];

describe("relevés Airbnb et Booking.com contre les réservations enregistrées (US-054)", () => {
  it("24 réservations rapprochées par référence, toutes à ±1 %, attestation valable pour la checklist", async () => {
    const t = await makeTenant("releves1"), prop = await makeProperty(t.tenantId, "Relevés");
    await read(t.tenantId, prop, [...source(), cancelled()]);
    const rows = await stored(prop);
    expect(rows).toHaveLength(25);
    expect(rows.every((r) => r.platformRef && r.cityTaxCents! > 0 && r.commissionEstimated === false)).toBe(true);
    const sample = buildSample({ reservations: rows, lines: lines(), bookingCollection: "PLATFORM", today: "2026-11-29" });
    expect(sample.excluded.map((e) => e.reason)).toEqual(["ANNULEE"]);
    expect(sample.rows.every((r) => r.matchedBy === "REFERENCE")).toBe(true);
    const result = reconcile(sample.rows);
    expect(result.rows.filter((r) => r.status !== "OK")).toEqual([]);
    expect(result).toMatchObject({ status: "OK", sampleSize: 24, compared: 24, unknown: 0 });
    const att = toAttestation(result, "Relevés Airbnb et Booking.com")!;
    expect(parseReconciliation({ ...att })).toMatchObject({ ok: true });
    expect(reconciliationState({ payload: att, validatedByName: "Test", createdAt: NOW.toISOString() }).status).toBe("OK");
  });

  it("les réservations enregistrées avant US-054 reçoivent leurs repères à la relecture, sans modification ni historique", async () => {
    const t = await makeTenant("releves2"), prop = await makeProperty(t.tenantId, "Reprise");
    await read(t.tenantId, prop, source());
    await db.update(schema.reservations).set({ platformRef: null, cityTaxCents: null, commissionEstimated: null, paymentFeeEstimated: null }).where(eq(schema.reservations.propertyId, prop));
    const before = await db.select().from(schema.reservations).where(eq(schema.reservations.propertyId, prop));
    const history = (await db.select().from(schema.reservationChanges).where(eq(schema.reservationChanges.propertyId, prop))).length;
    const out = await read(t.tenantId, prop, source(), new Date("2026-11-29T11:00:00Z"));
    expect(out).toMatchObject({ unchanged: 24, modified: 0, created: 0 });
    const after = await db.select().from(schema.reservations).where(eq(schema.reservations.propertyId, prop));
    for (const a of after) {
      expect(a.platformRef).toBeTruthy(); expect(a.cityTaxCents).toBeGreaterThan(0); expect(a.commissionEstimated).toBe(false);
      expect(a.updatedAt).toEqual(before.find((b) => b.id === a.id)!.updatedAt);
    }
    expect((await db.select().from(schema.reservationChanges).where(eq(schema.reservationChanges.propertyId, prop))).length).toBe(history);
  });

  it("taxe de séjour : une réservation relue sans détail l'oublie, et sa ligne devient inconnue", async () => {
    const t = await makeTenant("releves6"), prop = await makeProperty(t.tenantId, "Taxe");
    await read(t.tenantId, prop, [...source(), cancelled()]);
    await read(t.tenantId, prop, source().map((r, i) => (i === 0 ? { ...r, cityTaxCents: null, updatedAt: "2026-11-02T10:00:00Z" } : r)));
    const rows = await stored(prop);
    expect(rows.filter((r) => r.cityTaxCents === null)).toHaveLength(1);
    const sample = buildSample({ reservations: rows, lines: lines(), bookingCollection: "PLATFORM", today: "2026-11-29" });
    expect(reconcile(sample.rows)).toMatchObject({ status: "UNKNOWN", unknown: 1 });
  });

  it("une lecture sans référence externe ne l'efface pas", async () => {
    const t = await makeTenant("releves3"), prop = await makeProperty(t.tenantId, "Référence");
    await read(t.tenantId, prop, source());
    await read(t.tenantId, prop, source().map((r) => ({ ...r, externalId: null, updatedAt: "2026-11-02T10:00:00Z" })));
    expect((await stored(prop)).every((r) => r.platformRef)).toBe(true);
    await read(t.tenantId, prop, source().map((r) => ({ ...r, externalId: null, totalCents: r.totalCents! + 1000, updatedAt: "2026-11-03T10:00:00Z" })));
    expect((await stored(prop)).every((r) => r.platformRef)).toBe(true);
  });
});

describe("encaissement Booking.com par logement", () => {
  it("non déclaré par défaut ; enregistré, journalisé une fois, cloisonné par espace, refusé sur une démonstration", async () => {
    const t = await makeTenant("releves4"), other = await makeTenant("releves5"), prop = await makeProperty(t.tenantId, "Encaissement");
    const u = t.actor;
    expect((await getValidations(t.tenantId, prop)).bookingCollection).toBeNull();
    await setBookingCollection(u, prop, "PLATFORM"); await setBookingCollection(u, prop, "PLATFORM");
    expect((await getValidations(t.tenantId, prop)).bookingCollection).toBe("PLATFORM");
    await setBookingCollection(u, prop, "OWNER");
    const audit = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, prop));
    expect(audit.filter((a) => a.type === "property.booking_collection_set")).toHaveLength(2);
    await expect(setBookingCollection(u, prop, "AUTRE")).rejects.toThrow();
    await expect(setBookingCollection({ ...u, tenantId: other.tenantId }, prop, "PLATFORM")).rejects.toThrow("introuvable");
    await db.update(schema.properties).set({ isDemo: true }).where(eq(schema.properties.id, prop));
    await expect(setBookingCollection(u, prop, "PLATFORM")).rejects.toThrow("démonstration");
  });
});
