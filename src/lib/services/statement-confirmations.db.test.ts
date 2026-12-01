import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { withTenant } from "@/db/tenant";
import { mapReservation, type ShReservation } from "@/lib/integrations/superhote-map";
import { shReservations } from "@/lib/integrations/superhote-reservations";
import { readSource, sourceCancelled, SOURCE_MODEL } from "@/test/statements-attested";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded, superhoteGappedRaw, superhoteRaw } from "@/test/statements-sample";
import { makeProperty, makeTenant } from "@/test/db";
import { PortfolioError } from "./portfolio";
import { applyReservation } from "./reservation-ingest";
import { replaceReservations } from "./reservations-store";
import { loadEngineInput } from "./review";
import { confirmStatementAmounts, confirmTax, getStatements, importStatement, removeConfirmation, removeStatement } from "./statements";
import { getValidations, setBookingCollection } from "./validations";

// US-054 : montants que la source ne transmet pas, confirmés d'après un relevé (taxe de séjour absente, réservation à 0 €).
const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof PortfolioError) return e.code + ": " + e.message; throw e; } throw new Error("aurait dû échouer"); };
const EMPTY = "9000000012", TAXED = ["9000000004", "9000000008"];
type Raw = ReturnType<typeof superhoteRaw>[number];
const map = (rows: Raw[]) => rows.map((r) => mapReservation(r) as ShReservation);
const dated = (rows: Raw[], day: number) => rows.map((r) => ({ ...r, updated_at: `2026-11-${String(day).padStart(2, "0")}T10:00:00Z` }));

const setup = async (name: string, raw: Raw[] = superhoteGappedRaw()) => {
  const t = await makeTenant(name), id = await makeProperty(t.tenantId, name), p = { ...t, id };
  await readSource(t.tenantId, id, [...map(raw), sourceCancelled()]);
  await setBookingCollection(t.actor, id, "PLATFORM");
  await importStatement(t.actor, id, AIRBNB_CSV, []);
  await importStatement(t.actor, id, doubleEncoded(BOOKING_CSV), []);
  return p;
};
type P = Awaited<ReturnType<typeof setup>>;
const read = (p: P, raw: Raw[]) => readSource(p.tenantId, p.id, [...map(raw), sourceCancelled()]);
const view = (p: P) => getStatements(p.tenantId, p.id);
const line = async (p: P, ref: string) => (await view(p)).comparison.rows.find((r) => r.reference === ref);
const gate = async (p: P) => (await getValidations(p.tenantId, p.id)).reconciliation;
const resa = async (p: P, ref: string) => (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.platformRef, ref))))[0];
const nights = async (p: P, ref: string) => db.select().from(schema.reservationNights).where(eq(schema.reservationNights.reservationId, (await resa(p, ref)).id));
const sum = (n: { grossRoomCents: number }[]) => n.reduce((a, x) => a + x.grossRoomCents, 0);
const changes = async (p: P) => (await db.select().from(schema.reservationChanges).where(eq(schema.reservationChanges.propertyId, p.id))).length;
const events = async (p: P, type: string) => db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.entityId, p.id), eq(schema.auditEvents.type, type)));
const confirmed = (p: P) => db.select().from(schema.statementConfirmations).where(eq(schema.statementConfirmations.propertyId, p.id));
const idOf = async (p: P, ref: string, kind = "AMOUNTS") => { const all = await confirmed(p); return (all.find((c) => c.reference === ref && c.kind === kind) ?? all.find((c) => c.reference === ref))!.id; };
const takeOver = (p: P, tax = 3582, ref = EMPTY, amount = 43382) => confirmStatementAmounts(p.actor, p.id, "BOOKING", ref, tax, amount, true);
const confirmTaxes = async (p: P) => { await confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5310, true); await confirmTax(p.actor, p.id, "BOOKING", TAXED[1], 4968, true); };
const TAKEN = { status: "CONFIRMED", grossRoomCents: 39800, cleaningCents: null, commissionCents: 6766, paymentFeeCents: 557, cityTaxCents: 3582, amountsFromStatement: true };
const EMPTIED = { status: "BLOCKED", grossRoomCents: 0, amountsFromStatement: false };
/** La source avec une réservation sans hébergement modifiée. */
const emptyAs = (patch: Partial<Raw>) => superhoteGappedRaw().map((r) => (r.external_id === EMPTY ? { ...r, ...patch } : r));
const webhook = (p: P, raw: Raw) => withTenant(p.tenantId, (tx) => applyReservation(tx, { tenantId: p.tenantId, propertyId: p.id, model: SOURCE_MODEL, reservation: mapReservation(raw) as ShReservation, source: "WEBHOOK" }));

describe("taxe de séjour absente de la source", () => {
  it("proposée sur les seules lignes concernées, confirmée après vérification : la comparaison s'accorde, le revenu ne change pas", async () => {
    const p = await setup("tax1");
    expect((await view(p)).comparison.rows.filter((r) => r.offer).map((r) => [r.reference, r.offer!.kind]).sort()).toEqual([[TAXED[0], "TAX"], [TAXED[1], "TAX"], [EMPTY, "AMOUNTS"]]);
    expect((await line(p, TAXED[0]))).toMatchObject({ gap: { status: "GAP" }, offer: { kind: "TAX", taxCents: 5310, amountCents: 64310, sourceTotalCents: 59000 } });
    expect(await gate(p)).toMatchObject({ status: "GAP", computed: { gaps: 2, unknown: 1 } });
    const before = await resa(p, TAXED[0]), nightsBefore = await nights(p, TAXED[0]);
    expect(await code(confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5310, false))).toMatch(/^INVALID: Cochez la case/);
    expect(await code(confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5000, true))).toMatch(/^CONFLICT/);
    expect(await code(confirmTax(p.actor, p.id, "BOOKING", "9000000001", 3060, true))).toMatch(/^CONFLICT/);
    expect(await confirmed(p)).toHaveLength(0);
    await confirmTaxes(p);
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK" }, confirmedTaxCents: 5310, offer: null });
    expect(await gate(p)).toMatchObject({ status: "UNKNOWN", sampleSize: 23, computed: { gaps: 0, unknown: 1 } });
    expect(await resa(p, TAXED[0])).toEqual(before);
    expect(await nights(p, TAXED[0])).toEqual(nightsBefore);
    expect((await view(p)).confirmations.map((c) => [c.reference, c.kind, c.taxCents, c.effect])).toEqual([[TAXED[0], "TAX", 5310, "APPLIED"], [TAXED[1], "TAX", 4968, "APPLIED"]]);
    expect(await events(p, "property.booking_tax_confirmed")).toHaveLength(2);
  });

  it("non proposée si la commission diffère : un écart de frais n'est pas une taxe", async () => {
    const raw = superhoteGappedRaw().map((r) => (r.external_id === TAXED[0] ? { ...r, host_fees: [{ type: "host_platform_commission", total: 80 }], host_payout: 501.74 } : r));
    const p = await setup("tax2", raw);
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "GAP" }, offer: null });
    expect(await code(confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5310, true))).toMatch(/^CONFLICT/);
  });

  it("survit aux relectures ; la source qui la transmet ou change son montant prend le relais sans double retrait", async () => {
    const p = await setup("tax3");
    await confirmTaxes(p);
    await read(p, dated(superhoteGappedRaw(), 2));
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK" }, confirmedTaxCents: 5310 });
    // la source transmet enfin la taxe
    await read(p, dated(superhoteRaw(), 3));
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK" }, confirmedTaxCents: null, offer: null });
    expect((await view(p)).confirmations.map((c) => c.effect)).toEqual(["SOURCE_CHANGED", "SOURCE_CHANGED"]);
    // la source ajoute la taxe au montant sans la détailler : la comparaison s'accorde déjà, rien n'est retiré une seconde fois
    await read(p, dated(superhoteGappedRaw().map((r) => (r.external_id === TAXED[0] ? { ...r, total_price: 643.10, host_payout: 534.54 } : r)), 4));
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK", signedGapCents: 0 }, confirmedTaxCents: null });
    expect(await line(p, TAXED[1])).toMatchObject({ gap: { status: "OK" }, confirmedTaxCents: 4968 });
    // recréation complète des réservations
    const rows = shReservations(map(superhoteGappedRaw()), SOURCE_MODEL);
    await withTenant(p.tenantId, (tx) => replaceReservations(tx, p.tenantId, p.id, rows, "SUPERHOTE"));
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK" }, confirmedTaxCents: 5310 });
  });

  it("se retire à la demande ; quand le propriétaire encaisse, elle se retire aussi du montant", async () => {
    const p = await setup("tax4");
    await confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5310, true);
    await removeConfirmation(p.actor, p.id, await idOf(p, TAXED[0]));
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "GAP" }, offer: { kind: "TAX" } });
    expect(await events(p, "property.statement_confirmation_removed")).toHaveLength(1);
    expect(await code(removeConfirmation(p.actor, p.id, "cnf-inconnue"))).toMatch(/^NOT_FOUND/);
    await setBookingCollection(p.actor, p.id, "OWNER");
    await confirmTax(p.actor, p.id, "BOOKING", TAXED[0], 5310, true);
    expect(await line(p, TAXED[0])).toMatchObject({ gap: { status: "OK", signedGapCents: 0 }, confirmedTaxCents: 5310 });
  });
});

describe("réservation reçue à 0 €", () => {
  it("montants repris du relevé après saisie de la taxe : revenu et nuits comptés, ligne hors échantillon, rapprochement attesté", async () => {
    const p = await setup("zero1");
    expect(await line(p, EMPTY)).toMatchObject({ gap: { status: "UNKNOWN" }, offer: { kind: "AMOUNTS", amountCents: 43382, commissionCents: 6766, paymentFeeCents: 557, withheldTaxCents: null } });
    expect((await line(p, EMPTY))!.notes).toEqual(["non comptée comme réservation dans NuitSignal", "reçue à 0 € de la source des réservations"]);
    expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
    expect(await code(confirmStatementAmounts(p.actor, p.id, "BOOKING", EMPTY, 3582, 43382, false))).toMatch(/^INVALID: Cochez/);
    expect(await code(takeOver(p, 43382))).toMatch(/^INVALID: Saisissez la taxe/);
    expect(await code(takeOver(p, -1))).toMatch(/^INVALID/);
    expect(await code(takeOver(p, 3582, EMPTY, 40000))).toMatch(/^CONFLICT/);
    expect(await code(takeOver(p, 0, TAXED[0], 64310))).toMatch(/^CONFLICT/);
    await confirmTaxes(p);
    const history = await changes(p);
    await takeOver(p);
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    const n = await nights(p, EMPTY);
    expect([n.length, sum(n), n.every((x) => x.status === "CONFIRMED")]).toEqual([2, 39800, true]);
    const v = await view(p);
    expect(v.comparison.rows.find((r) => r.reference === EMPTY)).toBeUndefined();
    expect(v.comparison.excluded).toContainEqual(expect.objectContaining({ reference: EMPTY, reason: "MONTANTS_REPRIS", payoutCents: 36059 }));
    expect(v.comparison.absent).toEqual([]);
    expect(v.confirmations.find((c) => c.reference === EMPTY)).toMatchObject({ kind: "AMOUNTS", effect: "APPLIED", taxCents: 3582, lineAmountCents: 43382 });
    expect(await gate(p)).toMatchObject({ status: "OK", sampleSize: 23, computed: { gaps: 0, unknown: 0 } });
    expect(await events(p, "property.statement_amounts_confirmed")).toHaveLength(1);
    expect(await changes(p)).toBe(history);
  });

  it("une relecture à 0 € ne l'efface pas et n'écrit aucun changement, même recréée de zéro", async () => {
    const p = await setup("zero2");
    await takeOver(p);
    const history = await changes(p);
    for (const day of [2, 3]) expect(await read(p, dated(superhoteGappedRaw(), day))).toMatchObject({ modified: 0, created: 0, cancelled: 0, reactivated: 0 });
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    expect(sum(await nights(p, EMPTY))).toBe(39800);
    expect(await changes(p)).toBe(history);
    const rows = shReservations(map(superhoteGappedRaw()), SOURCE_MODEL);
    await withTenant(p.tenantId, (tx) => replaceReservations(tx, p.tenantId, p.id, rows, "SUPERHOTE"));
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    expect(sum(await nights(p, EMPTY))).toBe(39800);
  });

  it("la source transmet ensuite les montants : ils font foi, sans double compte ; revenue à 0 €, la reprise revient", async () => {
    const p = await setup("zero3");
    await takeOver(p);
    await read(p, dated(superhoteRaw(), 2));
    expect(await resa(p, EMPTY)).toMatchObject({ status: "CONFIRMED", grossRoomCents: 35300, cityTaxCents: 3582, amountsFromStatement: false });
    expect(sum(await nights(p, EMPTY))).toBe(35300);
    expect(await line(p, EMPTY)).toMatchObject({ gap: { status: "OK" } });
    expect((await view(p)).confirmations[0].effect).toBe("SOURCE_CHANGED");
    const [last] = (await db.select().from(schema.reservationChanges).where(eq(schema.reservationChanges.propertyId, p.id)).orderBy(schema.reservationChanges.createdAt)).slice(-1);
    expect(last).toMatchObject({ before: { status: "BLOCKED", grossRoomCents: 0 }, after: { status: "CONFIRMED" } });
    await read(p, dated(superhoteGappedRaw(), 3));
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    expect(sum(await nights(p, EMPTY))).toBe(39800);
  });

  it("une réservation saisie à part sur les mêmes nuits l'emporte ; annulée, la reprise revient", async () => {
    const p = await setup("zero4");
    await takeOver(p);
    const real = superhoteRaw().find((r) => r.external_id === EMPTY)!;
    const manual = (status: string, day: number) => mapReservation({ ...real, id: "3001", external_id: "MANUELLE", platform_name: "Direct", status_label: status, booked_at: "2025-12-01", updated_at: `2026-11-0${day}T10:00:00Z` }) as ShReservation;
    const apply = (r: ShReservation) => withTenant(p.tenantId, (tx) => applyReservation(tx, { tenantId: p.tenantId, propertyId: p.id, model: SOURCE_MODEL, reservation: r, source: "WEBHOOK" }));
    expect(await apply(manual("CONFIRMED", 2))).toMatchObject({ status: "CONFIRMED" });
    expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
    expect(sum(await nights(p, EMPTY))).toBe(0);
    expect((await view(p)).confirmations[0].effect).toBe("OVERLAP");
    expect((await line(p, EMPTY))?.offer ?? null).toBeNull();
    await apply(manual("CANCELLED", 3));
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("annulée à la source : la reprise tombe avec elle", async () => {
    const p = await setup("zero5");
    await takeOver(p);
    await read(p, dated(superhoteGappedRaw().map((r) => (r.external_id === EMPTY ? { ...r, status_label: "CANCELLED" } : r)), 2));
    expect(await resa(p, EMPTY)).toMatchObject({ status: "CANCELLED", grossRoomCents: 0, amountsFromStatement: false });
    expect(await nights(p, EMPTY)).toEqual([]);
  });

  it("retirée à la demande : la réservation redevient un blocage", async () => {
    const p = await setup("zero6");
    await takeOver(p);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
    expect(await resa(p, EMPTY)).toMatchObject({ ...EMPTIED, cleaningCents: null, commissionCents: null });
    const n = await nights(p, EMPTY);
    expect([n.length, sum(n), n.every((x) => x.status === "BLOCKED")]).toEqual([2, 0, true]);
    expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "AMOUNTS" } });
  });

  it("réimport identique : conservée ; montants changés ou relevé retiré : elle tombe et la réservation est remise comme la source la donne", async () => {
    const p = await setup("zero7");
    await confirmTaxes(p); await takeOver(p);
    expect(await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV), [])).toMatchObject({ confirmationsRemoved: 0 });
    expect(await importStatement(p.actor, p.id, AIRBNB_CSV, [])).toMatchObject({ confirmationsRemoved: 0 });
    expect(await confirmed(p)).toHaveLength(3);
    const changed = BOOKING_CSV.replace("433.82,-67.66,-5.57,360.59", "443.82,-67.66,-5.57,370.59");
    expect(await importStatement(p.actor, p.id, doubleEncoded(changed), [])).toMatchObject({ confirmationsRemoved: 1 });
    expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
    expect(sum(await nights(p, EMPTY))).toBe(0);
    await takeOver(p, 3582, EMPTY, 44382);
    await removeStatement(p.actor, p.id, "AIRBNB");
    expect(await confirmed(p)).toHaveLength(3);
    await removeStatement(p.actor, p.id, "BOOKING");
    expect(await confirmed(p)).toHaveLength(0);
    expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
    const [, removal] = await events(p, "property.statement_removed");
    expect(removal.payload).toMatchObject({ confirmationsRemoved: expect.arrayContaining([expect.objectContaining({ reference: EMPTY, kind: "AMOUNTS" })]) });
  });

  it("réimport où la ligne est annulée, en anomalie ou régularisée : la reprise tombe, rien n'est attesté à tort", async () => {
    const p = await setup("zero10");
    await confirmTaxes(p);
    const row = BOOKING_CSV.split("\n").find((l) => l.includes(EMPTY))!;
    for (const changed of [row.replace(",ok,", ",cancelled_by_guest,"), row.replace(",EUR,", ",USD,")]) {
      expect(changed).not.toBe(row);
      await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV), []);
      await takeOver(p);
      expect((await gate(p)).status).toBe("OK");
      expect(await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV.replace(row, changed)), [])).toMatchObject({ confirmationsRemoved: 1 });
      expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
      expect(sum(await nights(p, EMPTY))).toBe(0);
      expect((await gate(p)).status).not.toBe("OK");
    }
  });

  it("export d'une autre période : la reprise et son revenu sont gardés, et la liste le signale", async () => {
    const p = await setup("zero11");
    await takeOver(p);
    const other = BOOKING_CSV.split("\n").filter((l) => !l.includes(EMPTY)).join("\n");
    expect(await importStatement(p.actor, p.id, doubleEncoded(other), [])).toMatchObject({ confirmationsRemoved: 0 });
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    const v = await view(p);
    expect(v.confirmations[0]).toMatchObject({ effect: "APPLIED", lineAbsent: true });
    expect(v.comparison.absent.map((a) => a.reference)).toContain(EMPTY);
  });

  it("une ligne d'une autre référence ne se compare pas à la réservation reprise, et rien n'est attesté", async () => {
    const p = await setup("zero12");
    await takeOver(p);
    await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV.replace(EMPTY, "9000000099")), []);
    expect(await line(p, "9000000099")).toMatchObject({ gap: { status: "UNKNOWN" }, offer: { kind: "BLOCKED", blockers: [{ externalId: "2012" }] } });
    expect((await view(p)).comparison.absent.map((a) => a.reference)).toContain(EMPTY);
    expect((await gate(p)).status).not.toBe("OK");
  });

  it("la source ajoute la commission sans l'hébergement : un seul changement, et c'est elle qui revient au retrait", async () => {
    const p = await setup("zero13");
    await takeOver(p);
    const raw = (day: number) => dated(emptyAs({ host_fees: [{ type: "host_platform_commission", total: 67.66 }] }), day);
    await read(p, raw(2));
    const history = await changes(p);
    for (const day of [3, 4]) expect(await read(p, raw(day))).toMatchObject({ modified: 0 });
    expect(await changes(p)).toBe(history);
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
    expect(await resa(p, EMPTY)).toMatchObject({ ...EMPTIED, commissionCents: 6766 });
  });

  it("transmission partielle (taxe ou ménage sans les nuits) : la reprise tient, et reste proposable", async () => {
    const taxOnly = { total_price: 35.82, price_details: [{ type: "city_tax", total: 35.82 }] }, cleaningOnly = { total_price: 45, price_details: [{ type: "cleaning_fee", total: 45 }] };
    for (const [i, patch] of [taxOnly, cleaningOnly].entries()) {
      const p = await setup(`zero14-${i}`);
      await takeOver(p);
      await read(p, dated(emptyAs(patch), 2));
      expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
      expect(sum(await nights(p, EMPTY))).toBe(39800);
      const history = await changes(p);
      expect(await read(p, dated(emptyAs(patch), 3))).toMatchObject({ modified: 0 });
      expect(await changes(p)).toBe(history);
      await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
      expect(await resa(p, EMPTY)).toMatchObject({ status: "CONFIRMED", grossRoomCents: 0, amountsFromStatement: false });
      expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "AMOUNTS", blocked: false } });
      await takeOver(p);
      expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
    }
  });

  it("partielle puis doublée par une saisie à part : la reprise cède et le séjour n'est compté qu'une fois", async () => {
    const p = await setup("zero15", emptyAs({ total_price: 45, price_details: [{ type: "cleaning_fee", total: 45 }] }));
    await takeOver(p);
    const real = superhoteRaw().find((r) => r.external_id === EMPTY)!;
    const manual = (status: string, day: number) => ({ ...real, id: "3001", external_id: "MANUELLE", platform_name: "Direct", status_label: status, booked_at: "2025-12-01", updated_at: `2026-11-0${day}T10:00:00Z` });
    await webhook(p, manual("CONFIRMED", 2));
    expect(await resa(p, EMPTY)).toMatchObject({ status: "DUPLICATE", grossRoomCents: 0, amountsFromStatement: false });
    expect(await nights(p, EMPTY)).toEqual([]);
    await webhook(p, manual("CANCELLED", 3));
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("même référence recréée à d'autres dates : la reprise cède, pas de revenu compté deux fois", async () => {
    const p = await setup("zero16");
    await takeOver(p);
    const real = superhoteRaw().find((r) => r.external_id === EMPTY)!;
    await webhook(p, { ...real, id: "3002", checkin: "2026-06-28", checkout: "2026-06-30" });
    const all = (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.platformRef, EMPTY)))).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
    expect(all.map((r) => [r.status, r.grossRoomCents, r.amountsFromStatement])).toEqual([["BLOCKED", 0, false], ["CONFIRMED", 35300, false]]);
  });

  const partial = () => emptyAs({ total_price: 35.82, price_details: [{ type: "city_tax", total: 35.82 }] });
  const elsewhere = (status: string, day: number) => ({ ...superhoteRaw().find((r) => r.external_id === EMPTY)!, id: "3004", checkin: "2026-06-28", checkout: "2026-06-30", status_label: status, updated_at: `2026-11-0${day}T10:00:00Z` });

  it("partielle : la même référence recréée ailleurs suspend la reprise, qui revient dès qu'elle est annulée", async () => {
    const p = await setup("zero20", partial());
    await takeOver(p);
    const original = async () => (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.externalId, "2012"))))[0];
    await webhook(p, elsewhere("CONFIRMED", 2));
    expect(await original()).toMatchObject({ status: "DUPLICATE", grossRoomCents: 0, amountsFromStatement: false });
    expect((await view(p)).confirmations[0]).toMatchObject({ effect: "OVERLAP" });
    await webhook(p, elsewhere("CANCELLED", 3));
    expect(await original()).toMatchObject(TAKEN);
  });

  it("partielle suspendue puis retirée : la réservation retrouve le statut de la source", async () => {
    const p = await setup("zero21", partial());
    await takeOver(p);
    await webhook(p, elsewhere("CONFIRMED", 2));
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
    const [r] = await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.externalId, "2012")));
    expect(r).toMatchObject({ status: "CONFIRMED", grossRoomCents: 0 });
  });

  it("partielle : la réservation réelle des mêmes nuits l'emporte, même plus ancienne, après modification ou relecture complète", async () => {
    const p = await setup("zero22", partial());
    await takeOver(p);
    const real = (total: number, day: number) => ({ ...superhoteRaw().find((r) => r.external_id === EMPTY)!, id: "3005", external_id: "MANUELLE", platform_name: "Direct", booked_at: "2025-12-01", total_price: total, updated_at: `2026-11-0${day}T10:00:00Z` });
    const states = async () => (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), inArray(schema.reservations.externalId, ["2012", "3005"])))).sort((a, b) => a.externalId.localeCompare(b.externalId)).map((r) => [r.externalId, r.status, r.grossRoomCents > 0]);
    const expected = [["2012", "DUPLICATE", false], ["3005", "CONFIRMED", true]];
    await webhook(p, real(433.82, 2));
    expect(await states()).toEqual(expected);
    await webhook(p, real(450, 3));
    expect(await states()).toEqual(expected);
    await withTenant(p.tenantId, (tx) => replaceReservations(tx, p.tenantId, p.id, shReservations(map([...partial(), real(450, 3)]), SOURCE_MODEL), "SUPERHOTE"));
    expect(await states()).toEqual(expected);
    await webhook(p, { ...real(450, 4), status_label: "CANCELLED" });
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("webhook : un état identique ne change rien, un état plus ancien est ignoré", async () => {
    const p = await setup("zero17");
    await takeOver(p);
    const empty = superhoteGappedRaw().find((r) => r.external_id === EMPTY)!;
    expect(await webhook(p, { ...empty, updated_at: "2026-11-02T10:00:00Z" })).toMatchObject({ outcome: "UNCHANGED", status: "CONFIRMED" });
    expect(await webhook(p, { ...superhoteRaw().find((r) => r.external_id === EMPTY)!, updated_at: "2026-10-01T10:00:00Z" })).toMatchObject({ outcome: "STALE" });
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("une taxe confirmée après coup n'efface pas la reprise, qui revient si la source reperd les montants", async () => {
    const p = await setup("zero18");
    await takeOver(p);
    const untaxed = emptyAs({ total_price: 398, host_payout: 324.77, price_details: [{ type: "cleaning_fee", total: 45 }], host_fees: [{ type: "host_platform_commission", total: 67.66 }] });
    await read(p, dated(untaxed, 2));
    await confirmTax(p.actor, p.id, "BOOKING", EMPTY, 3582, true);
    expect((await confirmed(p)).map((c) => c.kind).sort()).toEqual(["AMOUNTS", "TAX"]);
    await read(p, dated(superhoteGappedRaw(), 3));
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("un séjour disparu de la lecture libère les nuits d'une reprise suspendue", async () => {
    const p = await setup("zero19");
    await takeOver(p);
    const real = superhoteRaw().find((r) => r.external_id === EMPTY)!;
    await webhook(p, { ...real, id: "3003", external_id: "MANUELLE", platform_name: "Direct", booked_at: "2025-12-01" });
    expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
    await readSource(p.tenantId, p.id, [...map(superhoteGappedRaw()), sourceCancelled()], new Date("2026-06-26T10:00:00Z"));
    // la saisie à part, absente de la lecture alors que son séjour n'était pas terminé, n'est annulée que si rien ne l'a modifiée depuis
    await db.update(schema.reservations).set({ updatedAt: new Date("2026-06-01T00:00:00Z") }).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.externalId, "3003")));
    expect(await readSource(p.tenantId, p.id, [...map(superhoteGappedRaw()), sourceCancelled()], new Date("2026-06-26T10:00:00Z"))).toMatchObject({ vanished: 1 });
    expect(await resa(p, EMPTY)).toMatchObject(TAKEN);
  });

  it("taxe détaillée par le relevé : elle est imposée", async () => {
    const p = await setup("zero8", superhoteGappedRaw("9000000002"));
    expect(await line(p, "9000000002")).toMatchObject({ offer: { kind: "AMOUNTS", amountCents: 55045, withheldTaxCents: 4545 } });
    expect(await code(takeOver(p, 0, "9000000002", 55045))).toMatch(/^CONFLICT/);
    await takeOver(p, 4545, "9000000002", 55045);
    expect(await resa(p, "9000000002")).toMatchObject({ grossRoomCents: 50500, cityTaxCents: 4545, amountsFromStatement: true });
  });

  it("cloisonnement : un autre espace ne confirme ni ne retire rien ; suppression du logement en cascade", async () => {
    const p = await setup("zero9"), other = await makeTenant("zero9b");
    expect(await code(confirmStatementAmounts(other.actor, p.id, "BOOKING", EMPTY, 3582, 43382, true))).toMatch(/^NOT_FOUND/);
    expect(await code(confirmTax(other.actor, p.id, "BOOKING", TAXED[0], 5310, true))).toMatch(/^NOT_FOUND/);
    await takeOver(p);
    expect(await code(removeConfirmation(other.actor, p.id, await idOf(p, EMPTY)))).toMatch(/^NOT_FOUND/);
    expect(await withTenant(other.tenantId, (tx) => tx.select().from(schema.statementConfirmations), { enforce: true })).toHaveLength(0);
    await db.delete(schema.properties).where(eq(schema.properties.id, p.id));
    expect(await confirmed(p)).toHaveLength(0);
  });
});

/** La source ne transmet pas du tout le séjour. */
const without = () => superhoteGappedRaw().filter((r) => r.external_id !== EMPTY);
const absent = (name: string) => setup(name, without());
const add = (p: P, tax = 3582) => confirmStatementAmounts(p.actor, p.id, "BOOKING", EMPTY, tax, 43382, true);
const allOf = (p: P, ref = EMPTY) => db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.platformRef, ref)));
const stays = async (p: P) => (await allOf(p)).map((r) => [r.source, r.status, r.grossRoomCents]).sort();
/** Hébergement compté sur les nuits du séjour, toutes réservations confondues. */
const counted = async (p: P) => sum((await db.select().from(schema.reservationNights).where(and(eq(schema.reservationNights.propertyId, p.id), inArray(schema.reservationNights.night, ["2026-06-25", "2026-06-26"])))));
const ADDED = ["STATEMENT", "CONFIRMED", 39800];
const real = () => superhoteRaw().find((r) => r.external_id === EMPTY)!;
const empty = () => superhoteGappedRaw().find((r) => r.external_id === EMPTY)!;
/** Une autre réservation, saisie à la source sur des nuits qui recouvrent le séjour. */
const other = (patch: Partial<Raw> = {}): Raw => ({ ...real(), id: "3101", external_id: "AUTRE", platform_name: "Direct", checkin: "2026-06-26", checkout: "2026-06-28", booked_at: "2025-12-01", ...patch });
const effects = async (p: P) => (await view(p)).confirmations.map((c) => [c.kind, c.effect]);

describe("séjour absent de la source", () => {
  it("proposé, ajouté après saisie de la taxe : revenu et nuits comptés, ligne hors échantillon, rapprochement attesté", async () => {
    const p = await absent("add1");
    expect(await line(p, EMPTY)).toMatchObject({ gap: { status: "UNKNOWN" }, offer: { kind: "ADD", amountCents: 43382, commissionCents: 6766, paymentFeeCents: 557, withheldTaxCents: null } });
    expect((await line(p, EMPTY))!.notes).toEqual(["absente de NuitSignal"]);
    expect(await code(confirmStatementAmounts(p.actor, p.id, "BOOKING", EMPTY, 3582, 43382, false))).toMatch(/^INVALID: Cochez/);
    expect(await code(add(p, 43382))).toMatch(/^INVALID: Saisissez la taxe/);
    expect(await code(confirmStatementAmounts(p.actor, p.id, "BOOKING", EMPTY, 3582, 40000, true))).toMatch(/^CONFLICT/);
    expect(await code(confirmTax(p.actor, p.id, "BOOKING", EMPTY, 3582, true))).toMatch(/^CONFLICT/);
    expect([await stays(p), await confirmed(p)]).toEqual([[], []]);
    await confirmTaxes(p);
    const history = await changes(p);
    expect(await add(p)).toEqual({ added: true, replaced: false });
    expect(await allOf(p)).toMatchObject([{ ...TAKEN, source: "STATEMENT", externalId: `releve:BOOKING:${EMPTY}`, channel: "BOOKING", checkIn: "2026-06-25", checkOut: "2026-06-27", nights: 2, commissionEstimated: false }]);
    const n = await nights(p, EMPTY);
    expect([n.length, sum(n), n.every((x) => x.status === "CONFIRMED")]).toEqual([2, 39800, true]);
    const v = await view(p);
    expect(v.comparison.rows.find((r) => r.reference === EMPTY)).toBeUndefined();
    expect(v.comparison.excluded).toContainEqual(expect.objectContaining({ reference: EMPTY, reason: "MONTANTS_REPRIS", payoutCents: 36059 }));
    expect(v.comparison.absent).toEqual([]);
    expect(v.confirmations.find((c) => c.reference === EMPTY)).toMatchObject({ kind: "ADDED", effect: "APPLIED", taxCents: 3582 });
    expect(await gate(p)).toMatchObject({ status: "OK", sampleSize: 23, computed: { gaps: 0, unknown: 0 } });
    expect((await events(p, "property.statement_amounts_confirmed"))[0].payload).toMatchObject({ added: true });
    expect(await changes(p)).toBe(history);
    expect(await code(add(p))).toMatch(/^CONFLICT/);
  });

  it("survit aux relectures et à une recréation complète des réservations, en un seul exemplaire", async () => {
    const p = await absent("add2");
    await add(p);
    for (const day of [2, 3]) expect(await read(p, dated(without(), day))).toMatchObject({ created: 0, cancelled: 0, vanished: 0 });
    expect(await stays(p)).toEqual([ADDED]);
    const rows = shReservations(map(without()), SOURCE_MODEL);
    await withTenant(p.tenantId, (tx) => replaceReservations(tx, p.tenantId, p.id, rows, "SUPERHOTE"));
    expect(await stays(p)).toEqual([ADDED]);
    expect(await counted(p)).toBe(39800);
  });

  it.each([["relecture", async (p: P, r: Raw) => void (await read(p, [...without(), r]))], ["webhook", async (p: P, r: Raw) => void (await webhook(p, r))]])(
    "la source transmet ensuite le séjour complet (%s) : le sien reste seul ; annulé, l'ajout ne revient pas", async (name, apply) => {
      const p = await absent(`add3${name}`);
      await add(p);
      await apply(p, dated([real()], 2)[0]);
      expect(await stays(p)).toEqual([["SUPERHOTE", "CONFIRMED", 35300]]);
      expect(await counted(p)).toBe(35300);
      expect(await line(p, EMPTY)).toMatchObject({ gap: { status: "OK" } });
      expect(await effects(p)).toEqual([["ADDED", "OVERLAP"]]);
      await apply(p, dated([{ ...real(), status_label: "CANCELLED" }], 3)[0]);
      expect(await stays(p)).toEqual([["SUPERHOTE", "CANCELLED", expect.any(Number)]]);
      expect(await counted(p)).toBe(0);
    });

  it.each([["relecture", async (p: P, r: Raw) => void (await read(p, [...without(), r]))], ["webhook", async (p: P, r: Raw) => void (await webhook(p, r))]])(
    "la source le transmet à 0 € (%s) : les montants confirmés passent sur sa réservation ; retirés, elle revient à 0 €", async (name, apply) => {
      const p = await absent(`add4${name}`);
      await add(p);
      await apply(p, dated([empty()], 2)[0]);
      expect(await stays(p)).toEqual([["SUPERHOTE", "CONFIRMED", 39800]]);
      expect(await counted(p)).toBe(39800);
      expect(await confirmed(p)).toMatchObject([{ kind: "AMOUNTS", sourceStatus: "BLOCKED", sourceGrossRoomCents: 0 }]);
      expect(await effects(p)).toEqual([["AMOUNTS", "APPLIED"]]);
      await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
      expect(await resa(p, EMPTY)).toMatchObject(EMPTIED);
      expect(await counted(p)).toBe(0);
      expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "AMOUNTS" } });
    });

  it("d'autres nuits prises par la source : l'ajout s'efface, puis revient quand elles se libèrent", async () => {
    const p = await absent("add5");
    await add(p);
    await webhook(p, other({ updated_at: "2026-11-02T10:00:00Z" }));
    expect(await stays(p)).toEqual([]);
    expect(await counted(p)).toBe(Math.round((await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.externalId, "3101"))))[0].grossRoomCents / 2));
    expect(await effects(p)).toEqual([["ADDED", "OVERLAP"]]);
    expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "BLOCKED", blockers: [{ externalId: "3101", channel: "DIRECT", status: "CONFIRMED" }] } });
    await webhook(p, other({ status_label: "CANCELLED", updated_at: "2026-11-03T10:00:00Z" }));
    expect(await stays(p)).toEqual([ADDED]);
    expect(await counted(p)).toBe(39800);
  });

  it("le même séjour transmis à d'autres dates : il reste seul, même si une saisie à 0 € sans référence occupe les anciennes", async () => {
    const p = await absent("add6");
    await add(p);
    await webhook(p, { ...real(), checkin: "2026-07-10", checkout: "2026-07-12", updated_at: "2026-11-02T10:00:00Z" });
    expect(await stays(p)).toEqual([["SUPERHOTE", "CONFIRMED", 35300]]);
    await webhook(p, { ...empty(), id: "3102", external_id: null as unknown as string, updated_at: "2026-11-03T10:00:00Z" });
    expect(await counted(p)).toBe(0);
    expect((await allOf(p)).map((r) => r.source)).toEqual(["SUPERHOTE"]);
  });

  /** La même réservation à 0 €, saisie à la source sans référence de plateforme. */
  const unnamed = (day: number): Raw => ({ ...empty(), id: "3103", external_id: null as unknown as string, updated_at: `2026-11-0${day}T10:00:00Z` });
  const cancelledStay = (day: number): Raw => ({ ...real(), status_label: "CANCELLED", updated_at: `2026-11-0${day}T10:00:00Z` });

  it("annulé à la source, rien n'est compté : une saisie à 0 € sans référence ne le fait pas revenir", async () => {
    // annulation puis saisie à 0 €, séparément ou dans la même relecture
    const p = await absent("add10");
    await add(p);
    await webhook(p, cancelledStay(2));
    await webhook(p, unnamed(3));
    expect(await counted(p)).toBe(0);
    expect(await effects(p)).toEqual([["ADDED", "OVERLAP"]]);
    const q = await absent("add11");
    await add(q);
    await read(q, [...without(), cancelledStay(2), unnamed(2)]);
    expect(await counted(q)).toBe(0);
    expect((await confirmed(q)).map((c) => c.kind)).toEqual(["ADDED"]);
  });

  it("transmis, doublé d'une saisie à 0 €, puis annulé : rien n'est compté", async () => {
    const p = await absent("add12");
    await add(p);
    await webhook(p, dated([real()], 2)[0]);
    await webhook(p, unnamed(3));
    expect(await counted(p)).toBe(35300);
    await webhook(p, cancelledStay(4));
    expect(await counted(p)).toBe(0);
    expect((await confirmed(p)).map((c) => c.kind)).toEqual(["ADDED"]);
  });

  it("montants passés sur une saisie sans référence : l'annulation sous la référence de la ligne les retire", async () => {
    const p = await absent("add13");
    await add(p);
    await webhook(p, unnamed(2));
    expect(await counted(p)).toBe(39800);
    await webhook(p, cancelledStay(3));
    expect(await counted(p)).toBe(0);
    expect(await effects(p)).toEqual([["AMOUNTS", "OVERLAP"]]);
    await read(p, [...without(), cancelledStay(3), unnamed(4)]);
    expect(await counted(p)).toBe(0);
  });

  it("une revue ne tient pas le jour d'arrivée pour la date de réservation", async () => {
    const p = await absent("add14");
    await add(p);
    const input = (await loadEngineInput(p.tenantId, p.id, "2026-12-01"))!;
    expect(input.resas.filter((r) => r.bookedAtUnknown).map((r) => [r.checkIn, r.grossRoomCents])).toEqual([["2026-06-25", 39800]]);
  });

  it("retirée à la demande ; la ligne qui change ou le relevé retiré la retirent aussi, pas un relevé qui ne la contient plus", async () => {
    const p = await absent("add7");
    await add(p);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY, "ADDED"));
    expect([await stays(p), await counted(p), await confirmed(p)]).toEqual([[], 0, []]);
    expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "ADD" } });
    const csv = doubleEncoded(BOOKING_CSV);
    const importing = async (text: string) => importStatement(p.actor, p.id, text, []);
    await add(p);
    await importing(csv.split("\n").filter((l) => !l.includes(EMPTY)).join("\n"));
    expect(await stays(p)).toEqual([ADDED]);
    expect((await view(p)).confirmations[0].lineAbsent).toBe(true);
    await importing(csv);
    expect(await stays(p)).toEqual([ADDED]);
    await importing(csv.replace("433.82", "443.82"));
    expect([await stays(p), await confirmed(p)]).toEqual([[], []]);
    await importing(csv);
    await add(p);
    await removeStatement(p.actor, p.id, "BOOKING");
    expect([await stays(p), await counted(p), await confirmed(p)]).toEqual([[], 0, []]);
  });

  it("non proposé si ses nuits sont prises ou si le logement ne lit pas SuperHote ; cloisonnement entre espaces", async () => {
    const taken = await setup("add8", [...without(), other()]);
    expect(await line(taken, EMPTY)).toMatchObject({ offer: { kind: "BLOCKED", blockers: [{ externalId: "3101" }] } });
    expect(await code(add(taken))).toMatch(/^CONFLICT/);
    const p = await absent("add9"), stranger = await makeTenant("add9b");
    expect(await code(confirmStatementAmounts(stranger.actor, p.id, "BOOKING", EMPTY, 3582, 43382, true))).toMatch(/^NOT_FOUND/);
    await add(p);
    expect(await code(removeConfirmation(stranger.actor, p.id, await idOf(p, EMPTY, "ADDED")))).toMatch(/^NOT_FOUND/);
    await db.update(schema.reservations).set({ source: "PRICELABS" }).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.source, "SUPERHOTE")));
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY, "ADDED"));
    expect(await line(p, EMPTY)).toMatchObject({ offer: null });
  });
});

describe("fiche « Direct » qui est le même séjour", () => {
  /** La saisie « Direct » faite à la main chez la source pour le séjour Booking, aux mêmes dates. */
  const copy = (patch: Partial<Raw> = {}): Raw => ({ ...real(), id: "3201", external_id: "SH3201", platform_name: "Direct", total_price: 400, host_payout: 400, price_details: [], host_fees: [], ...patch });
  const copied = (name: string) => setup(name, [...without(), copy()]);
  const direct = async (p: P) => (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, p.id), eq(schema.reservations.externalId, "3201"))))[0];
  const replacing = { externalId: "3201", amountCents: 40000, sameStay: true };
  const replace = (p: P, over: Partial<typeof replacing> | null = {}) => confirmStatementAmounts(p.actor, p.id, "BOOKING", EMPTY, 3582, 43382, true, over === null ? null : { ...replacing, ...over });
  /** Hébergement compté sur les deux nuits : la fiche (40000) ou l'ajout (39800), jamais les deux. */
  const expectCounted = async (p: P, who: "fiche" | "relevé") => {
    expect(await counted(p)).toBe(who === "fiche" ? 40000 : 39800);
    expect((await direct(p)).status).toBe(who === "fiche" ? "CONFIRMED" : "DUPLICATE");
    expect(await stays(p)).toEqual(who === "fiche" ? [] : [ADDED]);
  };

  it("proposée avec la fiche nommée ; confirmée, la fiche sort des calculs et le séjour du relevé est compté une fois", async () => {
    const p = await copied("rep1");
    expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "ADD", replaces: { externalId: "3201", grossRoomCents: 40000, cleaningCents: null } } });
    expect(await counted(p)).toBe(40000);
    expect(await code(replace(p, null))).toMatch(/^CONFLICT/);
    expect(await code(replace(p, { externalId: "9999" }))).toMatch(/^CONFLICT/);
    expect(await code(replace(p, { amountCents: 39000 }))).toMatch(/^CONFLICT/);
    expect(await code(replace(p, { sameStay: false }))).toMatch(/^INVALID: Cochez la case disant/);
    await expectCounted(p, "fiche");
    const history = await changes(p);
    expect(await replace(p)).toEqual({ added: true, replaced: true });
    await expectCounted(p, "relevé");
    expect(await direct(p)).toMatchObject({ source: "SUPERHOTE", channel: "DIRECT", grossRoomCents: 40000 });
    const v = await view(p);
    expect(v.comparison.excluded).toContainEqual(expect.objectContaining({ reference: EMPTY, reason: "MONTANTS_REPRIS" }));
    expect(v.confirmations.find((c) => c.reference === EMPTY)).toMatchObject({ kind: "ADDED", effect: "APPLIED", replaced: { externalId: "3201", amountCents: 40000, aside: true } });
    expect((await events(p, "property.statement_amounts_confirmed"))[0].payload).toMatchObject({ added: true, replaced: { externalId: "3201", grossRoomCents: 40000 } });
    expect(await changes(p)).toBe(history);
  });

  it("tient aux relectures, au webhook identique et à une recréation complète des réservations", async () => {
    const p = await copied("rep2");
    await replace(p);
    for (const day of [2, 3]) expect(await read(p, dated([...without(), copy()], day))).toMatchObject({ created: 0, modified: 0, cancelled: 0, reactivated: 0 });
    await expectCounted(p, "relevé");
    await webhook(p, dated([copy()], 4)[0]);
    await expectCounted(p, "relevé");
    const rows = shReservations(map([...without(), copy()]), SOURCE_MODEL);
    await withTenant(p.tenantId, (tx) => replaceReservations(tx, p.tenantId, p.id, rows, "SUPERHOTE"));
    await expectCounted(p, "relevé");
  });

  it.each([["relecture", async (p: P, r: Raw) => void (await read(p, [...without(), r]))], ["webhook", async (p: P, r: Raw) => void (await webhook(p, r))]])(
    "la fiche change à la source (%s) : elle reprend la main ; revenue telle quelle, le remplacement revient", async (name, apply) => {
      const p = await copied(`rep3${name}`);
      await replace(p);
      await apply(p, dated([copy({ total_price: 450, host_payout: 450 })], 2)[0]);
      expect([await counted(p), (await direct(p)).status, await stays(p)]).toEqual([45000, "CONFIRMED", []]);
      expect((await view(p)).confirmations[0]).toMatchObject({ effect: "OVERLAP", replaced: { aside: false } });
      // la ligne repropose le remplacement au nouveau montant
      expect(await line(p, EMPTY)).toMatchObject({ offer: { replaces: { externalId: "3201", grossRoomCents: 45000 } } });
      await apply(p, dated([copy()], 3)[0]);
      await expectCounted(p, "relevé");
    });

  it("la fiche annulée à la source : le séjour du relevé reste compté, une seule fois", async () => {
    const p = await copied("rep4");
    await replace(p);
    await webhook(p, dated([copy({ status_label: "CANCELLED" })], 2)[0]);
    expect([await counted(p), (await direct(p)).status, await stays(p)]).toEqual([39800, "CANCELLED", [ADDED]]);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY, "ADDED"));
    expect([await counted(p), (await direct(p)).status]).toEqual([0, "CANCELLED"]);
  });

  it("la source transmet ensuite le vrai séjour : le sien est seul compté, la fiche reste écartée", async () => {
    const p = await copied("rep5");
    await replace(p);
    await webhook(p, dated([real()], 2)[0]);
    expect([await counted(p), (await direct(p)).status, await stays(p)]).toEqual([35300, "DUPLICATE", [["SUPERHOTE", "CONFIRMED", 35300]]]);
  });

  it("la source le transmet à 0 € : les montants passent sur sa réservation, la fiche reste écartée ; retirés, la fiche revient", async () => {
    const p = await copied("rep6");
    await replace(p);
    await webhook(p, dated([empty()], 2)[0]);
    expect([await counted(p), (await direct(p)).status, await stays(p)]).toEqual([39800, "DUPLICATE", [["SUPERHOTE", "CONFIRMED", 39800]]]);
    expect((await view(p)).confirmations[0]).toMatchObject({ kind: "AMOUNTS", effect: "APPLIED", replaced: { aside: true } });
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
    expect([await counted(p), (await direct(p)).status]).toEqual([40000, "CONFIRMED"]);
  });

  it("retiré à la demande, par une ligne qui change ou par le retrait du relevé : la fiche compte de nouveau", async () => {
    const p = await copied("rep7");
    await replace(p);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY, "ADDED"));
    await expectCounted(p, "fiche");
    expect(await confirmed(p)).toEqual([]);
    expect((await events(p, "property.statement_confirmation_removed"))[0].payload).toMatchObject({ replaced: { externalId: "3201" } });
    await replace(p);
    await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV).replace("433.82", "443.82"), []);
    await expectCounted(p, "fiche");
    await importStatement(p.actor, p.id, doubleEncoded(BOOKING_CSV), []);
    await replace(p);
    await removeStatement(p.actor, p.id, "BOOKING");
    await expectCounted(p, "fiche");
  });

  it("transmis en partie (taxe sans les nuits) puis retiré : la fiche compte de nouveau, seule", async () => {
    const p = await copied("rep9");
    await replace(p);
    await webhook(p, dated([{ ...real(), price_details: [{ type: "city_tax", label: "Taxe de séjour", total: 35.82 }], total_price: 35.82, host_payout: 0, host_fees: [] }], 2)[0]);
    expect([await counted(p), (await direct(p)).status]).toEqual([39800, "DUPLICATE"]);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY));
    expect([await counted(p), (await direct(p)).status]).toEqual([40000, "CONFIRMED"]);
    expect((await db.select().from(schema.reservationNights).where(and(eq(schema.reservationNights.propertyId, p.id), inArray(schema.reservationNights.night, ["2026-06-25", "2026-06-26"])))).length).toBe(2);
  });

  it("une seconde fiche aux mêmes dates ne remplace pas la première : elle est comptée, rien n'est perdu", async () => {
    const p = await copied("rep10");
    await replace(p);
    const second = copy({ id: "3202", external_id: "SH3202", total_price: 410, host_payout: 410 });
    await webhook(p, dated([second], 2)[0]);
    expect([await counted(p), (await direct(p)).status, await stays(p)]).toEqual([41000, "DUPLICATE", []]);
    const offer = (await line(p, EMPTY))!.offer;
    expect(offer).toMatchObject({ kind: "BLOCKED", reason: "CONFIRMATION" });
    expect(offer!.kind === "BLOCKED" && offer!.blockers.map((b) => b.externalId).sort()).toEqual(["3201", "3202"]);
    expect(await code(replace(p, { externalId: "3202", amountCents: 41000 }))).toMatch(/^CONFLICT/);
    expect(await counted(p)).toBe(41000);
    await removeConfirmation(p.actor, p.id, await idOf(p, EMPTY, "ADDED"));
    expect([await counted(p), (await direct(p)).status]).toEqual([41000, "DUPLICATE"]);
    expect((await events(p, "property.statement_confirmation_removed"))[0].summary).toContain("3201 ne compte pas");
    expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "BLOCKED", reason: "OCCUPIED" } });
    // la seconde annulée, la première revient
    await webhook(p, dated([{ ...second, status_label: "CANCELLED" }], 3)[0]);
    await expectCounted(p, "fiche");
  });

  const MOVED = { checkin: "2027-03-10", checkout: "2027-03-12" };
  /** Hébergement compté de la fiche et du séjour du relevé, quelles que soient les dates. */
  const everywhere = async (p: P) => sum((await db.select({ n: schema.reservationNights }).from(schema.reservationNights).innerJoin(schema.reservations, eq(schema.reservations.id, schema.reservationNights.reservationId))
    .where(and(eq(schema.reservations.propertyId, p.id), inArray(schema.reservations.externalId, ["3201", "2012", `releve:BOOKING:${EMPTY}`])))).map((x) => x.n));

  it.each<[string, (p: P, r: Raw) => Promise<unknown>]>([["relecture", (p, r) => read(p, [...without(), r])], ["webhook", (p, r) => webhook(p, r)]])(
    "la fiche déplacée hors des nuits (%s) : elle seule compte pour ce séjour, jamais deux fois", async (name, apply) => {
      const p = await copied(`rep11${name}`);
      await replace(p);
      await apply(p, dated([copy({ total_price: 450, host_payout: 450 })], 2)[0]);
      await apply(p, dated([copy(MOVED)], 3)[0]);
      expect([await everywhere(p), (await direct(p)).status, await stays(p)]).toEqual([40000, "CONFIRMED", []]);
      expect(await line(p, EMPTY)).toMatchObject({ offer: { kind: "BLOCKED", reason: "CONFIRMATION", blockers: [{ externalId: "3201" }] } });
      expect(await code(replace(p))).toMatch(/^CONFLICT/);
      expect(await code(add(p))).toMatch(/^CONFLICT/);
      expect(await everywhere(p)).toBe(40000);
      await apply(p, dated([copy()], 4)[0]);
      await expectCounted(p, "relevé");
      expect(await everywhere(p)).toBe(39800);
    });

  it("montants passés sur la réservation à 0 € de la source, puis fiche déplacée : la reprise se suspend", async () => {
    const p = await copied("rep12");
    await replace(p);
    await webhook(p, dated([empty()], 2)[0]);
    expect(await everywhere(p)).toBe(39800);
    await webhook(p, dated([copy(MOVED)], 3)[0]);
    expect([await everywhere(p), await counted(p), (await direct(p)).status]).toEqual([40000, 0, "CONFIRMED"]);
    expect(await line(p, EMPTY)).toMatchObject({ offer: null });
    expect(await code(takeOver(p))).toMatch(/^CONFLICT/);
    await webhook(p, dated([copy()], 4)[0]);
    expect([await everywhere(p), await counted(p), (await direct(p)).status]).toEqual([39800, 39800, "DUPLICATE"]);
  });

  it("la fiche annulée puis rétablie telle quelle : son historique la dit doublon, comme elle est enregistrée", async () => {
    const p = await copied("rep13");
    await replace(p);
    await webhook(p, dated([copy({ status_label: "CANCELLED" })], 2)[0]);
    await webhook(p, dated([copy()], 3)[0]);
    await expectCounted(p, "relevé");
    const history = await db.select().from(schema.reservationChanges).where(and(eq(schema.reservationChanges.propertyId, p.id), eq(schema.reservationChanges.externalId, "3201"))).orderBy(schema.reservationChanges.occurredAt);
    expect(history.map((h) => (h.after as { status: string }).status)).toEqual(["CONFIRMED", "CANCELLED", "DUPLICATE"]);
  });

  it("cloisonnement : un autre espace ne remplace rien", async () => {
    const p = await copied("rep8"), stranger = await makeTenant("rep8b");
    expect(await code(confirmStatementAmounts(stranger.actor, p.id, "BOOKING", EMPTY, 3582, 43382, true, replacing))).toMatch(/^NOT_FOUND/);
    await expectCounted(p, "fiche");
  });
});
