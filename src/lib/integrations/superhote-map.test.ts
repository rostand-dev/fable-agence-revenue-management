import { describe, expect, it } from "vitest";
import { channelHints, compareReservations, comparePriceSeries, lastPage, listOf, mapCalendar, mapPlatform, mapRental, mapReservation, observedCommission, observedPaymentFee, observedTouristTax, regimeSplit, ShapeError, unwrap } from "./superhote-map";

const resa = (o: any = {}) => ({ id: "901", external_id: "HM123", rental_id: "12345", platform_name: "Airbnb.com", status_label: "CONFIRMED", canceled_at: null, checkin: "2026-12-03", checkout: "2026-12-06", nights: 3, ...o });

describe("enveloppe et pagination", () => {
  it("lit result et meta.last_page dans result", () => {
    const j = { success: true, message: null, result: { items: [{ id: 1 }], meta: { total: 150, per_page: 100, current_page: 1, last_page: 2 } } };
    expect(listOf(unwrap(j))).toHaveLength(1);
    expect(lastPage(j)).toBe(2);
  });
  it("accepte un tableau direct ou une unique propriété tableau", () => {
    expect(listOf([{ a: 1 }])).toHaveLength(1);
    expect(listOf({ nuits: [{ a: 1 }], meta: {} })).toHaveLength(1);
  });
  it("signale une forme inconnue au lieu de deviner", () => {
    expect(() => listOf({ a: [1], b: [2] })).toThrow(ShapeError);
    expect(() => listOf(null)).toThrow(ShapeError);
  });
});

describe("mapping", () => {
  it("logement : id texte, ville, devise", () => {
    expect(mapRental({ id: "12345", name: "T3 Châtillon", city: "Châtillon", capacity: 4, currency: "EUR", enabled: true })).toMatchObject({ id: "12345", city: "Châtillon" });
    expect(mapRental({ id: "1" })).toBeNull();
  });
  it("plateformes : connues mappées, inconnues laissées inconnues", () => {
    expect(mapPlatform("Airbnb.com")).toBe("AIRBNB");
    expect(mapPlatform("Booking.com")).toBe("BOOKING");
    expect(mapPlatform("Direct")).toBe("DIRECT");
    expect(mapPlatform("Expedia")).toBeNull();
    expect(mapPlatform(null)).toBeNull();
  });
  it("réservation : annulée par canceled_at ou statut", () => {
    expect(mapReservation(resa())?.canceled).toBe(false);
    expect(mapReservation(resa({ canceled_at: "2026-11-01T10:00:00Z" }))?.canceled).toBe(true);
    expect(mapReservation(resa({ status_label: "CANCELED_BY_TRAVELER" }))?.canceled).toBe(true);
    expect(mapReservation({ id: 1 })).toBeNull();
  });
  it("calendrier : prix en euros → centimes, null conservé", () => {
    const n = mapCalendar([{ date: "2026-07-01", available: true, price: 135.5, reservation_id: null }, { date: "2026-07-02", available: true, price: null }, { date: "2026-07-03", available: false, price: 99, reservation_id: "901" }]);
    expect(n.map((x) => x.priceCents)).toEqual([13550, null, 9900]);
    expect(n[2]).toMatchObject({ available: false, reservationId: "901" });
  });
});

describe("canal des réservations transmises sans canal", () => {
  const sh = [mapReservation(resa())!, mapReservation(resa({ id: "902", external_id: null, platform_name: "Booking.com", checkin: "2026-12-10", checkout: "2026-12-12" }))!];
  const none = (c: unknown) => typeof c === "string" && c.trim() !== "";
  it("rapproche par identifiant puis par dates uniques", () => {
    const h = channelHints([{ reservation_id: "HM123", check_in: "2026-12-03", check_out: "2026-12-06", booking_channel: "" }, { reservation_id: "X", check_in: "2026-12-10", check_out: "2026-12-12", booking_channel: null }], sh, none);
    expect(h).toEqual({ HM123: "AIRBNB", X: "BOOKING" });
  });
  it("ne touche pas aux réservations dont le canal est déjà connu", () => {
    expect(channelHints([{ reservation_id: "HM123", check_in: "2026-12-03", check_out: "2026-12-06", booking_channel: "airbnb" }], sh, none)).toEqual({});
  });
  it("ne tranche jamais une ambiguïté de dates ni une annulée", () => {
    const amb = [mapReservation(resa({ id: "1", external_id: null }))!, mapReservation(resa({ id: "2", external_id: null, platform_name: "Booking.com" }))!];
    expect(channelHints([{ reservation_id: "Z", check_in: "2026-12-03", check_out: "2026-12-06" }], amb, none)).toEqual({});
    const canc = [mapReservation(resa({ canceled_at: "2026-11-01T00:00:00Z" }))!];
    expect(channelHints([{ reservation_id: "HM123", check_in: "2026-12-03", check_out: "2026-12-06" }], canc, none)).toEqual({});
  });
});

describe("comparaison avec le prix envoyé par PriceLabs", () => {
  const sent = (d: string, c: number | null, state = "FREE") => ({ date: d, sentPriceCents: c, state });
  it("identique : le prix SuperHote est le prix avant majoration", () => {
    const r = comparePriceSeries(mapCalendar([{ date: "2026-12-01", price: 120 }, { date: "2026-12-02", price: 121 }]), [sent("2026-12-01", 12000), sent("2026-12-02", 12050)]);
    expect(r).toMatchObject({ compared: 2, differing: 0, verdict: "IDENTIQUE" });
  });
  it("écart : repère les nuits qui diffèrent au-delà de 1 €", () => {
    const r = comparePriceSeries(mapCalendar([{ date: "2026-12-01", price: 132 }]), [sent("2026-12-01", 12000)]);
    expect(r).toMatchObject({ differing: 1, verdict: "ECART", maxGapCents: 1200 });
    expect(r.samples[0]).toEqual({ date: "2026-12-01", shCents: 13200, sentCents: 12000 });
  });
  it("ignore nuits réservées, indisponibles ou sans prix ; rien à comparer = inconnu", () => {
    const sh = mapCalendar([{ date: "2026-12-01", price: 100, reservation_id: "9" }, { date: "2026-12-02", price: 100, available: false }, { date: "2026-12-03", price: null }]);
    const r = comparePriceSeries(sh, [sent("2026-12-01", 10000), sent("2026-12-02", 10000), sent("2026-12-03", 10000), sent("2026-12-04", 10000, "BOOKED")]);
    expect(r).toMatchObject({ compared: 0, verdict: "INCONNU" });
  });
});

/** Réservation Airbnb au format SuperHote, valeurs inventées : host_fees en montants positifs, TVA hôte en ligne séparée. */
const money = (o: any = {}) => resa({
  id: "70000001", external_id: "HMDEMO0001", checkin: "2026-10-05", checkout: "2026-10-08", nights: 3,
  total_price: 362.6, fare_accommodation: 300, host_payout: 284.91, payment_status: "MANAGED_BY_PLATFORM",
  price_details: [{ type: "daily_price", total: 300, vat_rate: 0 }, { type: "cleaning_fee", total: 50, vat_rate: 0 }, { type: "guest_exclusive_tax_remitted_by_airbnb", label: "Taxe de séjour", total: 12.6, vat_rate: 0 }],
  host_fees: [{ type: "airbnb_host_fee", label: "Frais Airbnb hôte", total: 54.24, vat_rate: 0 }, { type: "value_added_tax_host", label: "TVA hôte", total: 10.85, vat_rate: 0 }], ...o,
});

describe("montants d'une réservation", () => {
  it("lit total, versement, taxe de séjour, ménage et frais hôte (positifs) en centimes", () => {
    expect(mapReservation(money())).toMatchObject({ totalCents: 36260, hostPayoutCents: 28491, cityTaxCents: 1260, cleaningCents: 5000, hostFeesCents: 6509 });
    expect(mapReservation(money())!.feeLines[1]).toEqual({ type: "value_added_tax_host", label: "TVA hôte", cents: 1085, vatRate: 0 });
  });
  it("reconnaît aussi la taxe de séjour `city_tax` (doc) et des frais négatifs", () => {
    const r = mapReservation(money({ price_details: [{ type: "city_tax", total: 12.6 }], host_fees: [{ type: "x", total: -54.24 }, { type: "y", total: -10.85 }] }))!;
    expect(r).toMatchObject({ cityTaxCents: 1260, hostFeesCents: 6509 });
  });
  it("montants absents = inconnus (null), jamais 0", () => {
    expect(mapReservation(resa())).toMatchObject({ totalCents: null, hostPayoutCents: null, cityTaxCents: null, cleaningCents: null, hostFeesCents: null });
    // taxe de séjour : détail sans ligne de taxe = zéro ; détail vide ou ligne illisible = inconnue
    expect(mapReservation(resa({ price_details: [{ type: "cleaning_fee", total: 50 }] }))).toMatchObject({ cityTaxCents: 0 });
    for (const price_details of [[], [{ type: "city_tax" }], [{ type: "city_tax", total: 3 }, { type: "city_tax", total: "n/c" }]]) expect(mapReservation(resa({ price_details })), JSON.stringify(price_details)).toMatchObject({ cityTaxCents: null });
  });
});

describe("réduction payée par Airbnb", () => {
  // valeurs inventées : 300 de nuits + 50 de ménage + 12,60 de taxe − 8,40 de réduction = 354,20 payés ; l'hôte reçoit 350 − 65,09 = 284,91
  const promo = (label: string, total: number) => ({ type: "other", label, total });
  const airbnbFunded = (o: any = {}) => money({ total_price: 354.2, price_details: [...money().price_details, promo("Réduction financée par Airbnb", -8.4)], ...o });
  const money = (o: any = {}) => resa({ id: "70000011", total_price: 362.6, host_payout: 284.91, price_details: [{ type: "night", total: 300 }, { type: "cleaning_fee", total: 50 }, { type: "guest_exclusive_tax_remitted_by_airbnb", total: 12.6 }], host_fees: [{ type: "host_platform_commission", total: 65.09 }], ...o });
  const discountOf = (o: any) => mapReservation(airbnbFunded(o))!.platformDiscountCents;
  it("reconnue quand le versement est calculé comme sans elle, quel que soit son libellé", () => {
    expect(discountOf({})).toBe(840);
    expect(discountOf({ price_details: [...money().price_details, promo("autre libellé", -8.4)] })).toBe(840);
    expect(discountOf({ host_payout: 284.93 })).toBe(840); // arrondi : 2 centimes admis…
    expect(discountOf({ host_payout: 284.94 })).toBe(0); // … pas 3
    expect(discountOf({ canceled_at: "2026-11-01T00:00:00Z", host_payout: 100 })).toBe(0);
  });
  it("une remise accordée par l'hôte (versement diminué) reste déduite", () => {
    expect(discountOf({ host_payout: 276.51 })).toBe(0);
  });
  it("remise de l'hôte et réduction Airbnb sur la même réservation : seule la seconde est réintégrée", () => {
    // 30 de remise hôte (versement 254,91) et 8,40 payés par Airbnb
    expect(discountOf({ total_price: 324.2, host_payout: 254.91, price_details: [...money().price_details, promo("Remise semaine", -30), promo("Réduction financée par Airbnb", -8.4)] })).toBe(840);
    // deux lignes de montants voisins : la plus proche de l'excédent
    expect(discountOf({ total_price: 345.78, price_details: [...money().price_details, promo("a", -8.4), promo("b", -8.42)], host_payout: 276.49 })).toBe(840);
    expect(discountOf({ total_price: 345.78, price_details: [...money().price_details, promo("a", -8.4), promo("b", -8.42)], host_payout: 276.51 })).toBe(842);
    // deux lignes payées par Airbnb : leur somme
    expect(discountOf({ total_price: 349.2, price_details: [...money().price_details, promo("a", -8.4), promo("b", -5)] })).toBe(1340);
  });
  it("rien n'est ajouté sans ligne négative du même montant, hors Airbnb, ou si un montant est inconnu", () => {
    expect(discountOf({ price_details: money().price_details })).toBe(0);
    expect(discountOf({ host_payout: 290 })).toBe(0);
    expect(discountOf({ platform_name: "Booking.com" })).toBe(0);
    for (const o of [{ host_payout: null }, { total_price: null }, { host_fees: undefined }]) expect(discountOf(o), JSON.stringify(o)).toBe(0);
    expect(discountOf({ price_details: [{ type: "city_tax" }, promo("x", -8.4)] })).toBe(0);
    // frais hôte vides, nuls ou illisibles : inconnus, jamais zéro
    for (const host_fees of [[], [{ type: "host_platform_commission", total: 0 }], [{ type: "host_platform_commission", total: 65.09 }, { type: "x", total: "n/c" }]]) expect(discountOf({ host_fees, host_payout: 350 }), JSON.stringify(host_fees)).toBe(0);
  });
  it("taxe de séjour non notée reversée par Airbnb : rien n'est ajouté (elle peut être dans le versement)", () => {
    // versement taxe comprise et remise de l'hôte égale à la taxe : l'égalité serait trompeuse
    expect(discountOf({ total_price: 350, host_payout: 284.91, price_details: [{ type: "night", total: 300 }, { type: "cleaning_fee", total: 50 }, { type: "city_tax", total: 12.6 }, promo("Remise", -12.6)] })).toBe(0);
    expect(discountOf({ price_details: [{ type: "night", total: 300 }, { type: "cleaning_fee", total: 50 }, { type: "city_tax", total: 12.6 }, promo("Réduction", -8.4)] })).toBe(0);
    // sans aucune taxe : l'égalité suffit
    expect(discountOf({ total_price: 341.6, price_details: [{ type: "night", total: 300 }, { type: "cleaning_fee", total: 50 }, promo("Réduction", -8.4)] })).toBe(840);
    expect(mapReservation(money())!.platformDiscountCents).toBe(0);
  });
  it("le taux de commission porte sur le montant réintégré (18,6 %)", () => {
    expect(observedCommission([mapReservation(airbnbFunded())!]).AIRBNB?.pct).toBe(18.6);
  });
});

describe("taux de commission relevé chez SuperHote", () => {
  it("(54,24 + 10,85) ÷ (362,60 − 12,60) = 18,6 %, avec la période", () => {
    expect(observedCommission([mapReservation(money())!]).AIRBNB).toEqual({ pct: 18.6, n: 1, from: "2026-10-05", to: "2026-10-05", excluded: 0 });
  });
  it("ne compte pas deux fois la commission : host_platform_commission fait foi seul (18,6 %)", () => {
    const r = mapReservation(resa({ id: "70000002", total_price: 432.4, host_payout: 341.88, price_details: [{ type: "guest_exclusive_tax_remitted_by_airbnb", total: 12.4 }], host_fees: [{ type: "host_platform_commission", total: 78.12 }, { type: "airbnb_host_fee", total: 65.1 }, { type: "value_added_tax_host", total: 13.02 }] }))!;
    expect(r.hostFeesCents).toBe(7812);
    expect(observedCommission([r]).AIRBNB?.pct).toBe(18.6);
  });
  it("ne contrôle pas le versement : sur Booking il retire d'autres frais (17,0 %)", () => {
    const b = mapReservation(resa({ id: "70000003", platform_name: "Booking.com", total_price: 440, host_payout: 326.4, price_details: [{ type: "city_tax", total: 40 }], host_fees: [{ type: "host_platform_commission", total: 68 }] }))!;
    expect(observedCommission([b]).BOOKING).toMatchObject({ pct: 17, n: 1, excluded: 0 });
  });
  it("écarte un taux invraisemblable (> 40 %) et le compte", () => {
    const bad = mapReservation(money({ id: "902", host_fees: [{ type: "airbnb_host_fee", total: 250 }] }))!;
    expect(observedCommission([mapReservation(money())!, bad]).AIRBNB).toMatchObject({ n: 1, excluded: 1 });
  });
  it("ignore annulées, sans frais, sans total et canaux hors Airbnb/Booking", () => {
    const rows = [mapReservation(money({ canceled_at: "2026-11-01T00:00:00Z" }))!, mapReservation(money({ id: "3", host_fees: [] }))!, mapReservation(money({ id: "4", total_price: null }))!, mapReservation(money({ id: "5", platform_name: "Direct" }))!, mapReservation(resa({ id: "6" }))!];
    expect(observedCommission(rows)).toEqual({});
  });
  describe("changement de barème (Airbnb : 3 % partagé → 15,5 % unique, TVA comprise)", () => {
    // base 350 € hors taxe : 3,6 % = 12,60 € ; 18,6 % = 65,10 €
    const stay = (i: number, fee: number, checkin: string, o: any = {}) => mapReservation(money({ id: `80${i}`, checkin, checkout: checkin, host_fees: [{ type: "host_platform_commission", total: fee }], ...o }))!;
    const day = (i: number) => `2025-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + Math.floor(i / 12)).padStart(2, "0")}`;
    const old = Array.from({ length: 30 }, (_, i) => stay(i, 12.6, `2024-${String(1 + (i % 12)).padStart(2, "0")}-${String(10 + Math.floor(i / 12)).padStart(2, "0")}`));
    const now = Array.from({ length: 17 }, (_, i) => stay(100 + i, 65.1, `2026-${String(1 + (i % 11)).padStart(2, "0")}-${String(10 + Math.floor(i / 11)).padStart(2, "0")}`));
    it("ne retient que le barème actuel au lieu d'une moyenne qui n'a jamais existé", () => {
      const r = observedCommission([...now, ...old]).AIRBNB!;
      expect(r.pct).toBe(18.6);
      expect(r).toMatchObject({ n: 17, from: "2026-01-10", to: "2026-11-10", excluded: 0 });
      expect(r.previous).toEqual({ pct: 3.6, n: 30, from: "2024-01-10", to: "2024-12-11" });
    });
    it("tolère quelques taux dispersés autour de chaque barème", () => {
      const noisy = [...old.slice(0, 10), stay(200, 22.75, "2024-03-15"), ...now.slice(0, 10), stay(201, 59.5, "2026-12-01")];
      const r = observedCommission(noisy).AIRBNB!;
      expect(r.previous?.n).toBe(11);
      expect(r.n).toBe(11);
      expect(r.pct).toBe(18.5); // (10 × 65,10 + 59,50) ÷ 3 850 = 18,45 %
    });
    it("séjours réservés avant la bascule mais qui ont lieu après : rangés dans l'ancien barème", () => {
      const late = [stay(400, 12.6, "2026-01-02"), stay(401, 12.6, "2026-01-20"), stay(402, 12.6, "2026-02-14"), stay(403, 12.6, "2026-03-05")];
      const r = observedCommission([...old, ...now, ...late]).AIRBNB!;
      expect(r.pct).toBe(18.6);
      expect(r.n).toBe(17);
      expect(r.previous).toEqual({ pct: 3.6, n: 34, from: "2024-01-10", to: "2026-03-05" });
    });
    it("trois barèmes successifs : seul le dernier est retenu", () => {
      const ten = Array.from({ length: 10 }, (_, i) => stay(500 + i, 35, `2023-${String(1 + i).padStart(2, "0")}-01`));
      const r = observedCommission([...ten, ...old.slice(0, 10), ...now.slice(0, 10)]).AIRBNB!;
      expect(r.pct).toBe(18.6);
      expect(r.n).toBe(10);
    });
    it("Booking.com sans changement de barème : taux pondéré, pas d'ancien barème", () => {
      const bk = Array.from({ length: 12 }, (_, i) => stay(600 + i, [52.5, 56, 59.5][i % 3], day(i), { platform_name: "Booking.com" }));
      const r = observedCommission(bk).BOOKING!;
      expect(r.pct).toBe(16);
      expect(r.previous).toBeUndefined();
    });
    it("aller-retour A → B → A : le barème le plus récent (retour à A) est retenu", () => {
      const r = observedCommission([...old.slice(0, 5), ...now.slice(0, 5).map((x, i) => ({ ...x, checkIn: `2024-08-0${i + 1}` })), ...old.slice(20, 25).map((x, i) => ({ ...x, checkIn: `2024-12-2${i}` }))]).AIRBNB!;
      expect(r).toMatchObject({ pct: 3.6, n: 5 });
      expect(r.previous?.n).toBe(10);
    });
    it("une variation ordinaire (< 5 points) n'est pas un changement de barème", () => {
      const mixed = Array.from({ length: 10 }, (_, i) => stay(300 + i, i < 5 ? 59.5 : 65.1, day(i)));
      const r = observedCommission(mixed).AIRBNB!;
      expect(r.n).toBe(10);
      expect(r.previous).toBeUndefined();
    });
    it("moins de 3 réservations d'un côté : pas de découpage", () => {
      const r = observedCommission([...old.slice(0, 10), now[0], now[1]]).AIRBNB!;
      expect(r.n).toBe(12);
      expect(r.previous).toBeUndefined();
    });
  });
  it("regimeSplit : indice du premier taux du nouveau barème", () => {
    expect(regimeSplit([0.036, 0.035, 0.037, 0.036, 0.186, 0.185, 0.187])).toBe(4);
    expect(regimeSplit([0.17, 0.18, 0.175, 0.178, 0.172, 0.18])).toBeNull();
    expect(regimeSplit([0.036, 0.186])).toBeNull();
  });
  it("sépare Airbnb et Booking", () => {
    const r = observedCommission([mapReservation(money())!, mapReservation(money({ id: "7", platform_name: "Booking.com" }))!]);
    expect(Object.keys(r).sort()).toEqual(["AIRBNB", "BOOKING"]);
  });
});

describe("contrôle croisé réservations SuperHote / PriceLabs", () => {
  const sh = [mapReservation(money({ id: "901" }))!, mapReservation(money({ id: "902", total_price: 300 }))!, mapReservation(money({ id: "903" }))!];
  const pl = (id: string, total: string, status = "booked") => ({ reservation_id: id, booking_status: status, total_cost: total });
  it("concordantes à 1 € près (PriceLabs arrondit à l'euro)", () => {
    expect(compareReservations([sh[0]], [pl("901", "362.0")])).toMatchObject({ compared: 1, amountDiffs: 0, onlySuperhote: 0, onlyPriceLabs: 0 });
  });
  it("ignore l'historique SuperHote hors de la fenêtre lue chez PriceLabs", () => {
    const old = mapReservation(money({ id: "70000005", checkin: "2024-06-10", checkout: "2024-06-14" }))!;
    expect(compareReservations([old, sh[0]], [pl("901", "362.0")], { from: "2025-11-16", to: "2027-11-17" })).toMatchObject({ compared: 1, onlySuperhote: 0 });
    expect(compareReservations([old, sh[0]], [pl("901", "362.0")])).toMatchObject({ onlySuperhote: 1 });
  });
  it("signale montant différent, absente de PriceLabs et absente de SuperHote", () => {
    const r = compareReservations(sh, [pl("901", "362.0"), pl("902", "250.0"), pl("999", "100.0"), pl("888", "50.0", "canceled")]);
    expect(r).toMatchObject({ compared: 2, amountDiffs: 1, onlySuperhote: 1, onlyPriceLabs: 1 });
    expect(r.samples.map((x) => x.kind).sort()).toEqual(["ABSENTE_PRICELABS", "ABSENTE_SUPERHOTE", "MONTANT"]);
  });
});

describe("frais de paiement Booking.com déduits du versement", () => {
  const bk = (id: string, total: number, tax: number, comm: number, payout: number, o: any = {}) => mapReservation(resa({ id, platform_name: "Booking.com", total_price: total, host_payout: payout, price_details: [{ type: "city_tax", total: tax }], host_fees: [{ type: "host_platform_commission", total: comm }], ...o }))!;
  it("1,4 % de (total − taxe de séjour)", () => {
    const r = observedPaymentFee([bk("70000004", 1500, 200, 221, 1060.81), bk("70000003", 440, 40, 68, 326.4)]);
    expect(r).toMatchObject({ pct: 1.4, n: 2 });
  });
  it("médiane : un séjour atypique (1,6 %) ne tire pas le taux (cas réel : 12 réservations à 1,4 %, 2 en février plus hautes)", () => {
    const rows = [bk("a", 400, 40, 61.2, 400 - 40 - 61.2 - 5.04), bk("b", 500, 50, 76.5, 500 - 50 - 76.5 - 6.3), bk("c", 3000, 20, 506.6, 3000 - 20 - 506.6 - 47.68)];
    expect(observedPaymentFee(rows)).toMatchObject({ pct: 1.4, n: 3 });
  });
  it("inconnu sans versement, sans commission, annulée, ou autre canal ; écart nul ou négatif ignoré", () => {
    const rows = [bk("1", 400, 40, 61.2, 0, { host_payout: null }), bk("2", 400, 40, 61.2, 300, { canceled_at: "2026-11-01T00:00:00Z" }), bk("3", 400, 40, 61.2, 400), bk("4", 400, 40, 61.2, 298.8), mapReservation(money())!];
    expect(observedPaymentFee(rows)).toBeNull();
  });
});

describe("part de taxe de séjour mesurée par canal", () => {
  const taxed = (id: string, platform: string, checkin: string, total: number, tax: number | null, o: any = {}) => mapReservation(resa({
    id, platform_name: platform, checkin, checkout: checkin, total_price: total,
    price_details: tax === null ? [] : [{ type: "night", total: total - tax }, ...(tax > 0 ? [{ type: "city_tax", total: tax }] : [])], ...o,
  }))!;
  it("Σ taxe ÷ Σ montant payé, par canal, avec la période", () => {
    const r = observedTouristTax([taxed("1", "Airbnb.com", "2026-06-01", 400, 12), taxed("2", "Airbnb.com", "2026-08-01", 600, 18), taxed("3", "Booking.com", "2026-07-01", 500, 27)], "2026-12-03");
    expect(r.AIRBNB).toEqual({ pct: 3, n: 2, from: "2026-06-01", to: "2026-08-01", zeroTax: 0 });
    expect(r.BOOKING).toMatchObject({ pct: 5.4, n: 1, zeroTax: 0 });
  });
  it("écarte et compte les séjours sans taxe dès qu'un séjour du canal est taxé (même sans majorité)", () => {
    const r = observedTouristTax([taxed("1", "Booking.com", "2026-06-01", 500, 25), taxed("2", "Booking.com", "2026-07-01", 500, 25), taxed("3", "Booking.com", "2026-08-01", 500, 0)], "2026-12-03");
    expect(r.BOOKING).toMatchObject({ pct: 5, n: 2, zeroTax: 1 });
    expect(observedTouristTax([taxed("1", "Booking.com", "2026-06-01", 500, 25), taxed("2", "Booking.com", "2026-07-01", 500, 0)], "2026-12-03").BOOKING).toMatchObject({ pct: 5, n: 1, zeroTax: 1 });
    expect(observedTouristTax([taxed("1", "Airbnb.com", "2026-06-01", 500, 0), taxed("2", "Airbnb.com", "2026-07-01", 500, 0), taxed("3", "Airbnb.com", "2026-08-01", 500, 10)], "2026-12-03").AIRBNB).toMatchObject({ pct: 2, n: 1, zeroTax: 2 });
  });
  it("aucun séjour taxé : 0 % mesuré ; taxe inconnue, annulation et séjours de plus d'un an exclus", () => {
    const r = observedTouristTax([
      taxed("1", "Airbnb.com", "2026-06-01", 500, 0), taxed("2", "Airbnb.com", "2026-07-01", 500, 0),
      taxed("4", "Booking.com", "2026-06-01", 500, null), taxed("5", "Booking.com", "2026-06-01", 500, 50, { canceled_at: "2026-05-01" }), taxed("6", "Booking.com", "2025-11-01", 500, 50),
    ], "2026-12-03");
    expect(r.AIRBNB).toMatchObject({ pct: 0, n: 2, zeroTax: 0 });
    expect(r.BOOKING).toBeUndefined();
  });
});
