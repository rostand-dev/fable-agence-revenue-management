import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { withTenant } from "@/db/tenant";
import { monthlyKpis } from "@/lib/engine/metrics";
import { attestFromStatements, readSource, REFUNDED_CSV, sourceCancelled, sourceReservations } from "@/test/statements-attested";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded } from "@/test/statements-sample";
import { makeProperty, makeTenant } from "@/test/db";
import { getPerformance } from "./performance";
import { deleteProperty, PortfolioError } from "./portfolio";
import { getQuality } from "./quality";
import { replaceReservations } from "./reservations-store";
import { confirmRefund, getStatements, importStatement, removeRefund, removeStatement } from "./statements";
import { getValidations, setBookingCollection } from "./validations";

// US-054 (2/2) : import des relevés, écarts, remboursements confirmés et attestation calculée, sur la vraie base.
const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof PortfolioError) return e.code + ": " + e.message; throw e; } throw new Error("aurait dû échouer"); };
const setup = async (name: string) => { const t = await makeTenant(name), id = await makeProperty(t.tenantId, name); await db.update(schema.properties).set({ reconciliationRequired: true }).where(eq(schema.properties.id, id)); return { ...t, id }; };
const gate = async (t: { tenantId: string; id: string }) => (await getValidations(t.tenantId, t.id)).reconciliation;
const events = async (propertyId: string, type: string) => db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.entityId, propertyId), eq(schema.auditEvents.type, type)));
const resa = async (propertyId: string, ref: string) => (await db.select().from(schema.reservations).where(and(eq(schema.reservations.propertyId, propertyId), eq(schema.reservations.platformRef, ref))))[0];
const nightsGross = async (reservationId: string) => (await db.select().from(schema.reservationNights).where(eq(schema.reservationNights.reservationId, reservationId))).reduce((a, n) => a + n.grossRoomCents, 0);

const MARCH = { from: "2026-03-01", to: "2026-04-01" };

describe("import des relevés et attestation calculée", () => {
  it("24 réservations à ±1 % : attesté, sans conserver le fichier ni de donnée de voyageur", async () => {
    const t = await setup("imp1");
    expect((await gate(t)).status).toBe("NONE");
    await attestFromStatements(t.actor, t.id);
    expect(await gate(t)).toMatchObject({ status: "OK", sampleSize: 24, by: t.actor.name, computed: { gaps: 0, unknown: 0, channels: ["Airbnb", "Booking.com"] } });
    const stored = await db.select().from(schema.statementImports).where(eq(schema.statementImports.propertyId, t.id));
    expect(stored).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toMatch(/voyageur|Virement fictif|Prestataire fictif/i);
    expect(await events(t.id, "property.statement_imported")).toHaveLength(2);
    expect((await getStatements(t.tenantId, t.id)).comparison.excluded.map((e) => e.reason)).toEqual(["ANNULEE"]);
    expect((await getQuality(t.tenantId, t.id)).items.find((i) => i.key === "reconciliation")).toMatchObject({ ok: true });
  });

  it("moins de 10 lignes ou une ligne non comparable : pas d'attestation", async () => {
    const t = await setup("imp2");
    await readSource(t.tenantId, t.id, [...sourceReservations(), sourceCancelled()]);
    await importStatement(t.actor, t.id, AIRBNB_CSV.split("\n").slice(0, 8).join("\n"), []);
    // trop peu de lignes, et des séjours Booking.com non vérifiés : la plateforme manquante est signalée
    expect(await gate(t)).toMatchObject({ status: "UNKNOWN", computed: { missing: [{ channel: "Booking.com" }] } });
    // Booking.com sans mode d'encaissement : ses lignes ne se comparent pas
    await importStatement(t.actor, t.id, AIRBNB_CSV, []);
    await importStatement(t.actor, t.id, doubleEncoded(BOOKING_CSV), []);
    expect(await gate(t)).toMatchObject({ status: "UNKNOWN", sampleSize: 12, computed: { unknown: 12 } });
    // le réglage se voit aussitôt, sans nouvel import
    await setBookingCollection(t.actor, t.id, "PLATFORM");
    expect(await gate(t)).toMatchObject({ status: "OK", sampleSize: 24 });
  });

  it("une réservation en écart bloque ; une relecture SuperHote qui corrige se voit sans nouvel import", async () => {
    const t = await setup("imp3");
    await attestFromStatements(t.actor, t.id);
    const changed = sourceReservations().map((r) => (r.externalId === "HMTEST0002" ? { ...r, totalCents: r.totalCents! + 2000, updatedAt: "2026-11-05T10:00:00Z" } : r));
    await readSource(t.tenantId, t.id, [...changed, sourceCancelled()]);
    expect(await gate(t)).toMatchObject({ status: "GAP", computed: { gaps: 1 } });
    expect((await getQuality(t.tenantId, t.id)).items.find((i) => i.key === "reconciliation")?.detail).toMatch(/1 réservation en écart de plus de 1 %/);
    await readSource(t.tenantId, t.id, [...sourceReservations().map((r) => ({ ...r, updatedAt: "2026-11-06T10:00:00Z" })), sourceCancelled()]);
    expect((await gate(t)).status).toBe("OK");
  });

  it("un nouvel import remplace celui du même canal ; le retrait enlève l'attestation sans faire revenir une ancienne saisie manuelle", async () => {
    const t = await setup("imp4");
    await db.insert(schema.activationValidations).values({ id: "val-legacy-imp4", tenantId: t.tenantId, propertyId: t.id, kind: "RECONCILIATION", payload: { sampleSize: 12, maxGapPct: 0, source: "saisie manuelle" }, validatedBy: t.actor.id, validatedByName: "Ancien", createdAt: new Date("2026-10-01T00:00:00Z") });
    expect(await gate(t)).toMatchObject({ status: "OK", by: "Ancien" }); // lue tant qu'aucun relevé n'est importé
    await attestFromStatements(t.actor, t.id);
    await importStatement(t.actor, t.id, AIRBNB_CSV.split("\n").slice(0, 4).join("\n"), []);
    expect((await getStatements(t.tenantId, t.id)).statements.map((s) => [s.channel, s.lines.length])).toEqual([["AIRBNB", 1], ["BOOKING", 12]]);
    await removeStatement(t.actor, t.id, "AIRBNB"); await removeStatement(t.actor, t.id, "BOOKING");
    expect((await gate(t)).status).toBe("NONE");
    expect(await code(removeStatement(t.actor, t.id, "AIRBNB"))).toMatch(/^NOT_FOUND/);
    expect(await events(t.id, "property.statement_removed")).toHaveLength(2);
  });

  it("fichier couvrant plusieurs annonces : choix exigé, les autres sont comptées et non enregistrées", async () => {
    const t = await setup("imp5");
    const two = AIRBNB_CSV.replace(/(HMTEST000[1-3],.*?)"Studio fictif, balcon"/g, '$1"Autre logement"');
    expect(await code(importStatement(t.actor, t.id, two, []))).toMatch(/^INVALID: Ce fichier couvre plusieurs annonces : cochez celle de ce logement \(Autre logement ; Studio fictif, balcon\)/);
    expect(await code(importStatement(t.actor, t.id, two, ["Inconnue"]))).toMatch(/plusieurs annonces/);
    const r = await importStatement(t.actor, t.id, two, ["Studio fictif, balcon"]);
    expect(r).toMatchObject({ channel: "AIRBNB", lines: 10, otherListings: 3 });
    const [s] = (await getStatements(t.tenantId, t.id)).statements;
    expect(s.lines.every((l) => l.listing === "Studio fictif, balcon")).toBe(true);
    expect(s.ignored["réservations d'autres annonces"]).toBe(3);
  });

  it("fichiers refusés : vide, non reconnu, sans réservation, trop gros ; rien n'est enregistré", async () => {
    const t = await setup("imp6");
    expect(await code(importStatement(t.actor, t.id, "  ", []))).toMatch(/Choisissez le fichier/);
    expect(await code(importStatement(t.actor, t.id, "a,b\n1,2", []))).toMatch(/Relevé non reconnu/);
    expect(await code(importStatement(t.actor, t.id, AIRBNB_CSV.replace("Ancien voyageur", "Ancien\u0000voyageur"), []))).toMatch(/^INVALID: Fichier illisible/);
    expect(await code(importStatement(t.actor, t.id, AIRBNB_CSV.split("\n")[0], []))).toMatch(/Aucune réservation/);
    expect(await code(importStatement(t.actor, t.id, AIRBNB_CSV + "x".repeat(900_001), []))).toMatch(/trop volumineux/);
    expect(await db.select().from(schema.statementImports).where(eq(schema.statementImports.propertyId, t.id))).toHaveLength(0);
  });

  it("cloisonnement : un autre espace ne lit, n'importe, ne confirme ni ne retire rien ; démonstration refusée ; suppression du logement en cascade", async () => {
    const t = await setup("imp7"), o = await setup("imp8");
    await attestFromStatements(t.actor, t.id);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    expect(await code(getStatements(o.tenantId, t.id))).toMatch(/^NOT_FOUND/);
    expect(await code(importStatement(o.actor, t.id, AIRBNB_CSV, []))).toMatch(/^NOT_FOUND/);
    expect(await code(removeStatement(o.actor, t.id, "AIRBNB"))).toMatch(/^NOT_FOUND/);
    expect(await code(confirmRefund(o.actor, t.id, "AIRBNB", "HMTEST0001", 12900))).toMatch(/^NOT_FOUND/);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    expect(await code(removeRefund(o.actor, t.id, (await resa(t.id, "HMTEST0001")).externalId))).toMatch(/^NOT_FOUND/);
    expect(await withTenant(o.tenantId, (tx) => tx.select().from(schema.statementImports), { enforce: true })).toHaveLength(0);
    expect(await withTenant(o.tenantId, (tx) => tx.select().from(schema.guestRefunds), { enforce: true })).toHaveLength(0);
    expect(await withTenant(t.tenantId, (tx) => tx.select().from(schema.guestRefunds), { enforce: true })).toHaveLength(1);
    await deleteProperty({ ...t.actor, role: "OWNER" }, t.id, "imp7");
    expect(await db.select().from(schema.statementImports).where(eq(schema.statementImports.propertyId, t.id))).toHaveLength(0);
    expect(await db.select().from(schema.guestRefunds).where(eq(schema.guestRefunds.propertyId, t.id))).toHaveLength(0);
    await db.update(schema.properties).set({ isDemo: true }).where(eq(schema.properties.id, o.id));
    expect(await code(importStatement(o.actor, o.id, AIRBNB_CSV, []))).toMatch(/démonstration/);
  });
});

describe("remboursement au voyageur", () => {
  it("à confirmer, puis déduit des nuits et des indicateurs ; les montants de la source restent intacts", async () => {
    const t = await setup("ref1");
    await attestFromStatements(t.actor, t.id);
    const before = await getPerformance(t.tenantId, t.id, MARCH);
    const source = await resa(t.id, "HMTEST0001");
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    expect(await gate(t)).toMatchObject({ status: "GAP", computed: { gaps: 1 } });
    const row = (await getStatements(t.tenantId, t.id)).comparison.rows.find((r) => r.reference === "HMTEST0001")!;
    expect(row.refund).toMatchObject({ kind: "TO_CONFIRM", amountCents: 12900, withheldCents: 12900, mismatch: false });
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBeNull(); // rien n'est déduit sans confirmation

    expect(await code(confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 100))).toMatch(/^CONFLICT/);
    expect(await code(confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0002", 12900))).toMatch(/^CONFLICT/);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    expect(await code(confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900))).toMatch(/^CONFLICT/); // pas deux fois

    const after = await resa(t.id, "HMTEST0001");
    expect(after).toMatchObject({ grossRoomCents: source.grossRoomCents, cleaningCents: source.cleaningCents, commissionCents: source.commissionCents, refundCents: 12900 });
    expect(after.updatedAt).toEqual(source.updatedAt);
    expect(await nightsGross(after.id)).toBe(source.grossRoomCents - 12900);
    const perf = await getPerformance(t.tenantId, t.id, MARCH);
    expect(perf.kpi.grossRoomCents).toBe(before.kpi.grossRoomCents - 12900);
    expect(perf.kpi.netRoomCents).toBe(before.kpi.netRoomCents! - 12900);
    const rows = await db.select().from(schema.reservations).where(eq(schema.reservations.propertyId, t.id));
    expect(monthlyKpis(rows, ["2026-03"])[0].grossCents).toBe(perf.kpi.grossRoomCents); // les deux chemins de calcul concordent
    expect(await gate(t)).toMatchObject({ status: "OK", sampleSize: 24 });
    expect((await getStatements(t.tenantId, t.id)).refunds).toMatchObject([{ reference: "HMTEST0001", amountCents: 12900, appliedCents: 12900 }]);
    expect(await events(t.id, "property.guest_refund_confirmed")).toHaveLength(1);

    await removeRefund(t.actor, t.id, after.externalId);
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBeNull();
    expect(await nightsGross(after.id)).toBe(source.grossRoomCents);
    expect((await gate(t)).status).toBe("GAP");
    expect(await code(removeRefund(t.actor, t.id, after.externalId))).toMatch(/^NOT_FOUND/);
  });

  it("SuperHote le déduit ensuite lui-même (en partie, puis en entier) : jamais compté deux fois", async () => {
    const t = await setup("ref2");
    await attestFromStatements(t.actor, t.id);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    const base = await resa(t.id, "HMTEST0001");
    const reread = (minus: number, at: string) => readSource(t.tenantId, t.id, [...sourceReservations().map((r) => (r.externalId === "HMTEST0001" ? { ...r, totalCents: r.totalCents! - minus, updatedAt: at } : r)), sourceCancelled()]);
    await reread(5000, "2026-11-05T10:00:00Z");
    let r = await resa(t.id, "HMTEST0001");
    expect(r.refundCents).toBe(7900);
    expect(await nightsGross(r.id)).toBe(base.grossRoomCents - 12900);
    await reread(12900, "2026-11-06T10:00:00Z");
    r = await resa(t.id, "HMTEST0001");
    expect(r.refundCents).toBe(0);
    expect(await nightsGross(r.id)).toBe(base.grossRoomCents - 12900);
    expect((await getStatements(t.tenantId, t.id)).refunds[0].appliedCents).toBe(0);
  });

  it("déjà déduit par SuperHote avant l'import : rien à confirmer", async () => {
    const t = await setup("ref3");
    // commission retenue inchangée : SuperHote a retiré 129,00 € du prix, le versement calculé concorde avec le relevé
    await readSource(t.tenantId, t.id, [...sourceReservations().map((r) => (r.externalId === "HMTEST0001" ? { ...r, totalCents: r.totalCents! - 12900 } : r)), sourceCancelled()]);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    const row = (await getStatements(t.tenantId, t.id)).comparison.rows.find((x) => x.reference === "HMTEST0001")!;
    expect(row.gap.status).toBe("OK");
    expect(row.refund).toEqual({ kind: "IN_SOURCE" });
    expect(await code(confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900))).toMatch(/^CONFLICT/);
  });

  it("survit à une relecture qui recrée toutes les réservations", async () => {
    const t = await setup("ref4");
    await attestFromStatements(t.actor, t.id);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    const rows = await db.select().from(schema.reservations).where(eq(schema.reservations.propertyId, t.id));
    const again = rows.map(({ id: _i, tenantId: _t, propertyId: _p, refundCents: _r, source: _s, updatedAt: _u, sourceUpdatedAt, ...r }) => ({ ...r, status: r.status as "CONFIRMED", commissionEstimated: false, sourceUpdatedAt: sourceUpdatedAt?.toISOString() ?? null }));
    await db.transaction((tx) => replaceReservations(tx, t.tenantId, t.id, again as never, "SUPERHOTE"));
    const r = await resa(t.id, "HMTEST0001");
    expect(r.refundCents).toBe(12900);
    expect(await nightsGross(r.id)).toBe(r.grossRoomCents - 12900);
  });

  it("écart inférieur à la retenue : la confirmation exige une vérification expresse, consignée", async () => {
    const t = await setup("ref5");
    // la source a retiré 50,00 € avant l'import : l'écart ne correspond plus à la retenue de 129,00 €
    await readSource(t.tenantId, t.id, [...sourceReservations().map((r) => (r.externalId === "HMTEST0001" ? { ...r, totalCents: r.totalCents! - 5000 } : r)), sourceCancelled()]);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    const row = (await getStatements(t.tenantId, t.id)).comparison.rows.find((x) => x.reference === "HMTEST0001")!;
    expect(row.refund).toMatchObject({ kind: "TO_CONFIRM", amountCents: 7900, withheldCents: 12900, mismatch: true });
    expect(await code(confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 7900))).toMatch(/^INVALID: .*cochez la case/);
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBeNull();
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 7900, true);
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBe(7900);
    expect((await events(t.id, "property.guest_refund_confirmed"))[0].payload).toMatchObject({ gapBelowWithheld: true });
  });

  it("la source l'enregistre ensuite en commission : jamais compté une seconde fois", async () => {
    const t = await setup("ref6");
    await attestFromStatements(t.actor, t.id);
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    const before = await resa(t.id, "HMTEST0001");
    await readSource(t.tenantId, t.id, [...sourceReservations().map((r) => (r.externalId === "HMTEST0001" ? { ...r, hostFeesCents: before.commissionCents! + 12900, updatedAt: "2026-11-05T10:00:00Z" } : r)), sourceCancelled()]);
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBe(0);
    expect((await gate(t)).status).toBe("OK");
  });

  it("versement entièrement retenu : la part au-delà de l'hébergement porte sur le ménage, et le rapprochement aboutit", async () => {
    const t = await setup("ref7");
    await attestFromStatements(t.actor, t.id);
    // séjour à ménage élevé : 50,00 d'hébergement seulement, le reste en ménage
    await readSource(t.tenantId, t.id, [...sourceReservations().map((x) => (x.externalId === "HMTEST0001" ? { ...x, cleaningCents: x.totalCents! - (x.cityTaxCents ?? 0) - 5000, updatedAt: "2026-11-05T10:00:00Z" } : x)), sourceCancelled()]);
    const r = await resa(t.id, "HMTEST0001");
    expect(r.grossRoomCents).toBe(5000);
    await importStatement(t.actor, t.id, REFUNDED_CSV.replace("-129.00", "-254.78"), []);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 25478);
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBe(25478);
    expect(await nightsGross(r.id)).toBe(0);
    expect((await gate(t)).status).toBe("OK");
  });
});

describe("réduction payée par Airbnb", () => {
  it("la réservation concernée est conforme au relevé ; sans la réintégration elle serait en écart ; la relecture la corrige", async () => {
    const t = await setup("promo1");
    await attestFromStatements(t.actor, t.id);
    const line = async () => (await getStatements(t.tenantId, t.id)).comparison.rows.find((x) => x.reference === "HMTEST0002")!;
    expect((await line()).gap.status).toBe("OK");
    await readSource(t.tenantId, t.id, [...sourceReservations().map((r) => ({ ...r, platformDiscountCents: 0 })), sourceCancelled()]);
    expect((await line()).gap.status).toBe("GAP");
    await readSource(t.tenantId, t.id, [...sourceReservations(), sourceCancelled()]);
    expect((await line()).gap.status).toBe("OK");
    expect((await gate(t)).status).toBe("OK");
  });
  it("remboursement confirmé avant la correction : le montant confirmé reste déduit, l'écart révélé est signalé puis levé en confirmant à nouveau", async () => {
    const t = await setup("promo2");
    const rows = (discount: boolean) => [...sourceReservations().map((r) => (r.externalId === "HMTEST0001" ? { ...r, totalCents: r.totalCents! - 640, platformDiscountCents: discount ? 640 : 0 } : r)), sourceCancelled()];
    const row = async () => (await getStatements(t.tenantId, t.id)).comparison.rows.find((x) => x.reference === "HMTEST0001")!;
    await readSource(t.tenantId, t.id, rows(false));
    await importStatement(t.actor, t.id, REFUNDED_CSV, []);
    // revenu sous-évalué de 6,40 : la confirmation ne porte que sur 122,60 des 129,00 retenus
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12260, true);
    await readSource(t.tenantId, t.id, rows(true));
    expect((await resa(t.id, "HMTEST0001")).refundCents).toBe(12260);
    expect(await row()).toMatchObject({ gap: { status: "GAP", signedGapCents: 640 }, refund: { kind: "TO_CONFIRM", amountCents: 12900 } });
    await removeRefund(t.actor, t.id, (await resa(t.id, "HMTEST0001")).externalId);
    await confirmRefund(t.actor, t.id, "AIRBNB", "HMTEST0001", 12900);
    expect((await row()).gap.status).toBe("OK");
  });
});

describe("couverture des plateformes", () => {
  it("retirer le relevé le plus ancien ne rend pas conforme : ses séjours restent exigés", async () => {
    const t = await setup("cov2");
    await attestFromStatements(t.actor, t.id);
    await removeStatement(t.actor, t.id, "AIRBNB");
    expect(await gate(t)).toMatchObject({ status: "UNKNOWN", computed: { missing: [{ channel: "Airbnb" }] } });
  });
  it("retirer le relevé d'une plateforme qui a des séjours terminés ne rend jamais conforme", async () => {
    const t = await setup("cov1");
    await attestFromStatements(t.actor, t.id);
    await removeStatement(t.actor, t.id, "BOOKING");
    expect(await gate(t)).toMatchObject({ status: "UNKNOWN", computed: { missing: [{ channel: "Booking.com" }] } });
    expect((await getQuality(t.tenantId, t.id)).items.find((i) => i.key === "reconciliation")?.detail).toMatch(/Relevé Booking\.com à importer : \d+ séjours Booking\.com terminés non vérifiés/);
  });
});
