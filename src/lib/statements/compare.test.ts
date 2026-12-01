import { describe, expect, it } from "vitest";
import { appliedRefundCents, nightsOf } from "../reservations/nights";
import { compareStatements, computedState, type StoredStatement } from "./compare";
import { listingsOf } from "./labels";
import type { AppReservation } from "./match";
import type { StatementLine } from "./types";

// Montants inventés. Somme calculée : 200,00 d'hébergement + 40,00 de ménage − 40,00 de commission = 200,00.
const resa = (over: Partial<AppReservation & { externalId: string }> = {}): AppReservation & { externalId: string } => ({ id: "r1", externalId: "x1", channel: "AIRBNB", checkIn: "2026-03-02", checkOut: "2026-03-05", status: "CONFIRMED", platformRef: "HMTEST0001", grossRoomCents: 20000, cleaningCents: 4000, commissionCents: 4000, paymentFeeCents: 0, cityTaxCents: 0, commissionEstimated: false, paymentFeeEstimated: false, ...over });
const line = (payoutCents: number, adjustments: number[] = []): StatementLine => ({ channel: "AIRBNB", reference: "HMTEST0001", listing: "Studio", checkIn: "2026-03-02", checkOut: "2026-03-05", cancelled: false, amountCents: 24000, commissionCents: 4000, paymentFeeCents: 0, taxWithheldCents: null, payoutCents, adjustments: adjustments.map((cents) => ({ label: "Régularisation", cents })), issues: [] });
const statement = (l: StatementLine, importedAt = "2026-11-29T10:00:00Z"): StoredStatement => ({ channel: "AIRBNB", lines: [l], ignored: {}, asOf: "2026-11-29", importedByName: "Test", importedAt });
const refund = (r: AppReservation & { externalId: string }, l: StatementLine) => compareStatements({ reservations: [r], statements: [statement(l)], bookingCollection: null }).rows[0].refund;

const offer = (amountCents: number, over: object = {}) => ({ kind: "TO_CONFIRM", amountCents, withheldCents: amountCents, appliedCents: 0, remainingCents: amountCents, mismatch: false, ...over });

describe("remboursement à confirmer", () => {
  it("proposé quand la retenue explique l'écart, plafonné à la retenue et à l'écart restant", () => {
    expect(refund(resa(), line(10000, [-10000]))).toEqual(offer(10000));
    expect(refund(resa(), line(9000, [-10000]))).toEqual(offer(10000, { remainingCents: 11000 })); // le reste de l'écart reste visible
  });
  it("signale un écart inférieur à la retenue : la source en a retiré une partie, ou une autre cause joue", () => {
    expect(refund(resa({ grossRoomCents: 19000, commissionCents: 3000 }), line(15000, [-10000]))).toEqual(offer(5000, { withheldCents: 10000, mismatch: true }));
    // dans la tolérance de ±1 % de la somme du relevé : pas de signalement
    expect(refund(resa(), line(10100, [-10000]))).toEqual(offer(9900, { withheldCents: 10000 }));
    expect(refund(resa(), line(10102, [-10000]))).toMatchObject({ mismatch: true });
  });
  it("peut dépasser l'hébergement, dans la limite de l'hébergement et du ménage", () => {
    expect(refund(resa(), line(0, [-20000]))).toEqual(offer(20000)); // versement entièrement retenu, ménage 40,00 compris
    expect(refund(resa({ commissionCents: 0 }), line(0, [-24000]))).toEqual(offer(24000));
  });
  it("jamais sans retenue nette, sur une réservation non confirmée, ou quand la somme du relevé dépasse la nôtre", () => {
    expect(refund(resa(), line(10000))).toBeNull();
    expect(refund(resa(), line(20000, [1500, -1500]))).toBeNull(); // deux régularisations qui s'annulent : aucune retenue
    expect(refund(resa({ status: "CANCELLED" }), line(10000, [-10000]))).toBeNull();
    expect(refund(resa(), line(25000, [-1000]))).toBeNull();
  });
  it("une petite retenue dans la tolérance est proposée ; un arrondi ne l'est pas", () => {
    expect(refund(resa(), line(19850, [-150]))).toEqual(offer(150));
    expect(refund(resa(), line(19999, [-10000]))).toEqual({ kind: "IN_SOURCE" });
    expect(refund(resa(), line(20000, [-10000]))).toEqual({ kind: "IN_SOURCE" });
  });
  it("déjà confirmé : montré avec la part déduite, sans nouvelle proposition", () => {
    expect(refund(resa({ refundCents: 10000 }), line(10000, [-10000]))).toEqual({ kind: "CONFIRMED", appliedCents: 10000 });
    expect(refund(resa({ refundCents: 0, grossRoomCents: 10000 }), line(10000, [-10000]))).toEqual({ kind: "CONFIRMED", appliedCents: 0 });
    // un nouveau relevé retient davantage : le complément est à confirmer
    expect(refund(resa({ refundCents: 10000 }), line(7000, [-10000, -3000]))).toEqual(offer(13000, { appliedCents: 10000 }));
  });
});

describe("couverture des relevés", () => {
  const booking = (over: Partial<AppReservation> = {}) => resa({ id: "b1", externalId: "xb", channel: "BOOKING", platformRef: "1234567890", checkIn: "2026-04-01", checkOut: "2026-04-03", ...over });
  const many = Array.from({ length: 10 }, (_, i) => ({ r: resa({ id: `r${i}`, externalId: `x${i}`, platformRef: `HMTEST00${10 + i}` }), l: { ...line(20000), reference: `HMTEST00${10 + i}` } }));
  const full = (extra: (AppReservation & { externalId: string })[]) => {
    const statements = [{ ...statement(line(0)), lines: many.map((m) => m.l) }];
    const c = compareStatements({ reservations: [...many.map((m) => m.r), ...extra], statements, bookingCollection: null });
    return { c, state: computedState(statements, c) };
  };
  it("une plateforme sans relevé mais avec des séjours terminés, même anciens, empêche d'attester", () => {
    expect(full([]).state.status).toBe("OK");
    const { c, state } = full([booking()]);
    expect(c.missing).toEqual([{ channel: "BOOKING", stays: 1, imported: false }]);
    expect(state).toMatchObject({ status: "UNKNOWN", computed: { missing: [{ channel: "Booking.com", stays: 1 }] } });
    // aucune borne de début : retirer un relevé ne peut pas faire sortir ses séjours de la période vérifiée
    expect(full([booking({ checkIn: "2024-01-01", checkOut: "2024-01-03" })]).state.status).toBe("UNKNOWN");
    // non terminé le jour de l'import, annulé ou canal sans relevé possible : sans effet
    for (const r of [booking({ checkIn: "2026-11-28", checkOut: "2026-12-02" }), booking({ status: "CANCELLED" }), booking({ channel: "DIRECT" })]) expect(full([r]).state.status).toBe("OK");
  });
  it("un relevé dont aucune ligne n'entre dans l'échantillon ne couvre pas sa plateforme", () => {
    const empty: StoredStatement = { ...statement(line(0)), channel: "BOOKING", lines: [{ ...line(0), channel: "BOOKING", reference: "9999999999", checkIn: "2026-12-01", checkOut: "2026-12-03" }] };
    const statements = [{ ...statement(line(0)), lines: many.map((m) => m.l) }, empty];
    const c = compareStatements({ reservations: [...many.map((m) => m.r), booking()], statements, bookingCollection: "PLATFORM" });
    expect(c.excluded.map((e) => e.reason)).toEqual(["SEJOUR_NON_TERMINE"]);
    expect(c.missing).toEqual([{ channel: "BOOKING", stays: 1, imported: true }]);
    expect(computedState(statements, c).status).toBe("UNKNOWN");
  });
  it("liste les réservations de la plateforme qu'aucune ligne ne désigne, sans changer l'état", () => {
    const { c, state } = full([resa({ id: "oubliee", externalId: "z", platformRef: "HMTEST9999", checkIn: "2026-05-01", checkOut: "2026-05-04" })]);
    expect(c.absent).toEqual([{ id: "oubliee", channel: "AIRBNB", reference: "HMTEST9999", checkIn: "2026-05-01", checkOut: "2026-05-04" }]);
    expect(state.status).toBe("OK");
  });
});

describe("état calculé et annonces", () => {
  it("aucun relevé : non fait ; sinon la dernière date d'import et les canaux", () => {
    const c = compareStatements({ reservations: [resa()], statements: [], bookingCollection: null });
    expect(computedState([], c)).toMatchObject({ status: "NONE", sampleSize: null });
    const s = [statement(line(20000))];
    expect(computedState(s, compareStatements({ reservations: [resa()], statements: s, bookingCollection: null }))).toMatchObject({ status: "TOO_SMALL", sampleSize: 1, maxGapPct: 0, by: "Test", computed: { channels: ["Airbnb"] } });
  });
  it("annonces nommées par le relevé, comptées et triées", () => {
    expect(listingsOf([line(1), { ...line(1), listing: "Appartement" }, { ...line(1), listing: null }, line(1)])).toEqual([{ name: "Appartement", count: 1 }, { name: "Studio", count: 2 }]);
  });
});

describe("part du remboursement à déduire", () => {
  const g = { amountCents: 10000, basisCents: 24000, basisFeesCents: 4000 };
  const source = (grossRoomCents: number, commissionCents: number | null = 4000, paymentFeeCents: number | null = null) => ({ grossRoomCents, cleaningCents: 4000, commissionCents, paymentFeeCents });
  it("diminue de ce que la source a retiré depuis la confirmation", () => {
    expect(appliedRefundCents(g, source(20000))).toBe(10000);
    expect(appliedRefundCents(g, source(25000))).toBe(10000); // une hausse du montant ne change rien
    expect(appliedRefundCents(g, source(15000))).toBe(5000);
    expect(appliedRefundCents(g, source(6000))).toBe(0);
  });
  it("tient compte d'une commission ou de frais en hausse, et d'une commission recalculée avec le prix", () => {
    expect(appliedRefundCents(g, source(20000, 14000))).toBe(0); // la source l'a enregistré en frais
    expect(appliedRefundCents(g, source(20000, 4000, 2500))).toBe(7500);
    expect(appliedRefundCents(g, source(10000, 2500))).toBe(1500); // prix −100,00, commission −15,00 : la somme n'a baissé que de 85,00
    expect(appliedRefundCents(g, source(20000, null))).toBe(10000); // commission devenue inconnue : tenue pour inchangée
    expect(appliedRefundCents(g, source(15000, null))).toBe(5000);
  });
  it("est bornée à l'hébergement et au ménage ; les nuits ne retirent jamais plus que l'hébergement", () => {
    expect(appliedRefundCents({ ...g, amountCents: 50000 }, source(20000))).toBe(24000);
    const n = nightsOf({ status: "CONFIRMED", channel: "AIRBNB", checkIn: "2026-03-02", checkOut: "2026-03-05", ...source(20000), refundCents: 24000 });
    expect(n.map((x) => x.grossRoomCents)).toEqual([0, 0, 0]);
  });
  it("les nuits répartissent l'hébergement après remboursement, au centime", () => {
    const n = nightsOf({ status: "CONFIRMED", channel: "AIRBNB", checkIn: "2026-03-02", checkOut: "2026-03-05", grossRoomCents: 20000, cleaningCents: null, commissionCents: 4000, paymentFeeCents: null, refundCents: 10001 });
    expect(n.reduce((a, x) => a + x.grossRoomCents, 0)).toBe(9999);
    expect(n.reduce((a, x) => a + x.commissionCents!, 0)).toBe(4000);
  });
});

describe("montants repris d'un relevé", () => {
  const taken = (over: object = {}) => resa({ channel: "BOOKING", platformRef: null, grossRoomCents: 24000, cleaningCents: null, amountsFromStatement: true, ...over });
  const booking: StatementLine = { ...line(20000), channel: "BOOKING", reference: "9000000001" };
  const from = { externalId: "x1", channel: "BOOKING" as const, reference: booking.reference, kind: "AMOUNTS" as const, taxCents: 0, checkIn: "2026-03-02", checkOut: "2026-03-05", lineAmountCents: 24000, lineCommissionCents: 4000, linePaymentFeeCents: 0, lineTaxWithheldCents: null, linePayoutCents: 20000, sourceStatus: "BLOCKED", sourceGrossRoomCents: 0, sourceCleaningCents: null, sourceCommissionCents: null, sourcePaymentFeeCents: null, sourceCityTaxCents: 0 };
  const compare = (l: StatementLine) => compareStatements({ reservations: [taken()], statements: [{ ...statement(l), channel: "BOOKING" }], bookingCollection: "PLATFORM", confirmations: [from] });

  it("leur ligne d'origine sort de l'échantillon", () => {
    const c = compare(booking);
    expect(c.rows).toEqual([]);
    expect(c.excluded.map((e) => e.reason)).toEqual(["MONTANTS_REPRIS"]);
    expect(c.absent).toEqual([]);
  });
  it("une autre ligne qui les désigne par les dates reste « non comparable »", () => {
    const c = compare({ ...booking, reference: "9000000099", amountCents: 30000, payoutCents: 26000 });
    expect(c.excluded).toEqual([]);
    expect(c.rows[0]).toMatchObject({ gap: { status: "UNKNOWN" }, offer: null });
    expect(c.rows[0].notes.join(" ")).toMatch(/montants repris d'une autre ligne/);
  });
});

describe("reprise proposée", () => {
  const booking: StatementLine = { ...line(20000), channel: "BOOKING", reference: "9000000001" };
  const empty = resa({ channel: "BOOKING", platformRef: "9000000001", source: "SUPERHOTE", status: "BLOCKED", grossRoomCents: 0, cleaningCents: null });
  const offerWith = (...others: ReturnType<typeof resa>[]) => compareStatements({ reservations: [empty, ...others], statements: [{ ...statement(booking), channel: "BOOKING" }], bookingCollection: "PLATFORM" }).rows[0].offer;
  const other = resa({ id: "r2", externalId: "x2", channel: "DIRECT", platformRef: null, status: "DUPLICATE" });

  it("sur un séjour sans hébergement, sauf si un doublon écarté occupe ces nuits avec un hébergement", () => {
    expect(offerWith()).toMatchObject({ kind: "AMOUNTS", blocked: true });
    expect(offerWith({ ...other, grossRoomCents: 0 })).toMatchObject({ kind: "AMOUNTS" });
    expect(offerWith(other)).toBeNull();
  });
});

describe("ajout proposé pour un séjour absent", () => {
  const booking: StatementLine = { ...line(20000), channel: "BOOKING", reference: "9000000001" };
  // une réservation sans rapport, plus ancienne : le logement lit SuperHote et l'historique commence avant la ligne
  const earlier = resa({ id: "r0", externalId: "x0", channel: "BOOKING", platformRef: "9000000099", checkIn: "2026-01-05", checkOut: "2026-01-07", source: "SUPERHOTE" });
  const offerOf = (over: Partial<StatementLine> = {}, others: ReturnType<typeof resa>[] = [], first = earlier) =>
    compareStatements({ reservations: [first, ...others], statements: [{ ...statement({ ...booking, ...over }), channel: "BOOKING" }], bookingCollection: "PLATFORM" }).rows.find((r) => r.reference === booking.reference)?.offer ?? null;
  const near = (over: object) => resa({ id: "r2", externalId: "x2", channel: "DIRECT", platformRef: null, source: "SUPERHOTE", ...over });

  it("sur une ligne complète que rien ne couvre", () => {
    expect(offerOf()).toEqual({ kind: "ADD", amountCents: 24000, commissionCents: 4000, paymentFeeCents: 0, withheldTaxCents: null, replaces: null });
    // des séjours qui se touchent ne se chevauchent pas, une annulation sans rapport ne dit rien
    expect(offerOf({}, [near({ checkIn: "2026-03-05", checkOut: "2026-03-08" }), near({ id: "r3", externalId: "x3", status: "CANCELLED" })])).toMatchObject({ kind: "ADD" });
  });

  it.each<[string, Partial<StatementLine>]>([
    ["annulée", { cancelled: true }], ["en anomalie", { issues: ["montant illisible"] }], ["régularisée", { adjustments: [{ label: "Régularisation", cents: -100 }] }],
    ["sans montant", { amountCents: null }], ["à 0", { amountCents: 0 }], ["sans commission", { commissionCents: null }], ["sans frais", { paymentFeeCents: null }],
    ["tout en taxe", { taxWithheldCents: 24000 }], ["sans nuit", { checkOut: "2026-03-02" }], ["antérieure à l'historique", { checkIn: "2025-12-02", checkOut: "2025-12-05" }],
  ])("jamais sur une ligne %s", (_name, over) => expect(offerOf(over)).toBeNull());

  it.each<[string, object]>([
    ["des nuits occupées", { checkIn: "2026-03-04", checkOut: "2026-03-08" }],
    ["un doublon avec hébergement", { status: "DUPLICATE" }],
    ["une réservation déjà ajoutée sur ces nuits", { source: "STATEMENT", channel: "BOOKING", platformRef: "9000000050", checkIn: "2026-03-04", checkOut: "2026-03-06" }],
  ])("jamais avec %s : la réservation en cause est nommée", (_name, over) => expect(offerOf({}, [near(over)])).toMatchObject({ kind: "BLOCKED", blockers: [{ externalId: "x2" }] }));

  it("la même référence ailleurs, même annulée : la ligne est rapprochée d'elle, rien n'est proposé", () => {
    expect(offerOf({}, [near({ channel: "BOOKING", platformRef: "9000000001", status: "CANCELLED", checkIn: "2026-07-01", checkOut: "2026-07-03" })])).toBeNull();
  });

  it("à la place d'une fiche « Direct » aux dates exactes, seule en cause : l'offre la désigne", () => {
    expect(offerOf({}, [near({ grossRoomCents: 20000, cleaningCents: 1500 })])).toMatchObject({ kind: "ADD", replaces: { externalId: "x2", grossRoomCents: 20000, cleaningCents: 1500 } });
  });

  it.each<[string, object[]]>([
    ["d'un autre canal", [{ channel: "AIRBNB" }]], ["à d'autres dates", [{ checkOut: "2026-03-06" }]], ["sans hébergement", [{ grossRoomCents: 0 }]],
    ["relayée par PriceLabs", [{ source: "PRICELABS" }]], ["aux montants déjà repris", [{ amountsFromStatement: true }]],
    ["accompagnée d'une autre", [{}, { id: "r3", externalId: "x3", checkIn: "2026-03-04", checkOut: "2026-03-08" }]],
  ])("jamais à la place d'une fiche %s", (_name, list) => expect(offerOf({}, list.map((o) => near(o)))).toMatchObject({ kind: "BLOCKED", reason: "OCCUPIED" }));

  it("jamais à la place d'une fiche quand le relevé a deux lignes à ces dates", () => {
    const twin = { ...booking, reference: "9000000002" };
    const c = compareStatements({ reservations: [earlier, near({})], statements: [{ ...statement(booking), channel: "BOOKING", lines: [booking, twin] }], bookingCollection: "PLATFORM" });
    expect(c.rows.map((r) => r.offer?.kind === "BLOCKED" && r.offer.reason)).toEqual(["SEVERAL_LINES", "SEVERAL_LINES"]);
  });

  it("une ligne déjà liée à une fiche n'en remplace pas une autre, même écartée ou déplacée", () => {
    const linked = { externalId: "x2", channel: "BOOKING", reference: booking.reference, kind: "ADDED" as const, taxCents: 0, checkIn: "2026-03-02", checkOut: "2026-03-05", lineAmountCents: 24000, lineCommissionCents: 4000, linePaymentFeeCents: 0, lineTaxWithheldCents: null, linePayoutCents: 20000, sourceStatus: "CONFIRMED", sourceGrossRoomCents: 0, sourceCleaningCents: null, sourceCommissionCents: null, sourcePaymentFeeCents: null, sourceCityTaxCents: null, replaced: { externalId: "x2", grossRoomCents: 20000, cleaningCents: null } };
    const offer = (list: ReturnType<typeof resa>[]) => compareStatements({ reservations: [earlier, ...list], statements: [{ ...statement(booking), channel: "BOOKING" }], bookingCollection: "PLATFORM", confirmations: [linked] }).rows[0].offer;
    const first = near({ grossRoomCents: 20000, cleaningCents: null, status: "DUPLICATE" });
    expect(offer([first, near({ id: "r3", externalId: "x3" })])).toMatchObject({ kind: "BLOCKED", reason: "CONFIRMATION" });
    expect(offer([near({ grossRoomCents: 20000, cleaningCents: null, checkIn: "2026-07-01", checkOut: "2026-07-03" })])).toMatchObject({ kind: "BLOCKED", reason: "CONFIRMATION", blockers: [{ externalId: "x2" }] });
    // une autre ligne ne réutilise pas une fiche déjà déclarée, où que la source l'ait déplacée
    const other = { ...booking, reference: "9000000002", checkIn: "2026-07-01", checkOut: "2026-07-03" };
    const moved = near({ grossRoomCents: 20000, cleaningCents: null, checkIn: "2026-07-01", checkOut: "2026-07-03" });
    const both = compareStatements({ reservations: [earlier, moved], statements: [{ ...statement(booking), channel: "BOOKING", lines: [booking, other] }], bookingCollection: "PLATFORM", confirmations: [linked] });
    expect(both.rows.find((r) => r.reference === other.reference)?.offer).toMatchObject({ kind: "BLOCKED", reason: "CONFIRMATION", blockers: [{ externalId: "x2" }] });
    // changée aux dates exactes, la même fiche peut être confirmée à nouveau
    expect(offer([near({ grossRoomCents: 22000, cleaningCents: null })])).toMatchObject({ kind: "ADD", replaces: { externalId: "x2", grossRoomCents: 22000 } });
  });

  it("jamais sans lecture SuperHote", () => expect(offerOf({}, [], { ...earlier, source: "PRICELABS" })).toBeNull());

  it("une réservation ajoutée ne fait pas remonter l'historique", () => {
    const added = near({ source: "STATEMENT", channel: "BOOKING", platformRef: "9000000050", checkIn: "2025-11-01", checkOut: "2025-11-03" });
    expect(offerOf({ checkIn: "2025-12-02", checkOut: "2025-12-05" }, [added])).toBeNull();
  });
});
