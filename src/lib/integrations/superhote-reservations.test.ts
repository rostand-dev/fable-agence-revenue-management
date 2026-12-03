import { describe, expect, it } from "vitest";
import type { EconomicModel } from "../engine/types";
import { mapReservation } from "./superhote-map";
import { shReservations } from "./superhote-reservations";

const raw = (o: any = {}) => ({ id: "1", external_id: null, rental_id: "90001", platform_name: "Airbnb.com", status_label: "CONFIRMED", canceled_at: null, booked_at: "2026-09-15T08:00:00+00:00", checkin: "2026-10-05", checkout: "2026-10-08", nights: 3, ...o });
/** Réservation Airbnb au format SuperHote, valeurs inventées. */
const airbnb = () => mapReservation(raw({
  id: "70000001", external_id: "HMDEMO0001", total_price: 362.6, host_payout: 284.91,
  price_details: [{ type: "daily_price", total: 300 }, { type: "cleaning_fee", total: 50 }, { type: "guest_exclusive_tax_remitted_by_airbnb", total: 12.6 }],
  host_fees: [{ type: "airbnb_host_fee", total: 54.24 }, { type: "value_added_tax_host", total: 10.85 }],
}))!;
/** Réservation Booking.com inventée : commission 17 %, frais de paiement 1,4 %. */
const booking = () => mapReservation(raw({
  id: "70000003", platform_name: "Booking.com", checkin: "2026-05-12", checkout: "2026-05-14", nights: 2, booked_at: "2026-05-01T10:00:00+00:00", total_price: 440, host_payout: 326.4,
  price_details: [{ type: "daily_price", total: 400 }, { type: "city_tax", total: 40 }], host_fees: [{ type: "host_platform_commission", total: 68 }],
}))!;
const direct0 = () => mapReservation(raw({ id: "9", platform_name: "Direct", total_price: 0 }))!;

describe("réservations SuperHote → modèle de l'application", () => {
  it("Airbnb : hébergement 300 €, ménage 50 €, commission TTC 65,09 €, date de réservation", () => {
    const [r] = shReservations([airbnb()], null);
    expect(r).toMatchObject({ externalId: "70000001", channel: "AIRBNB", status: "CONFIRMED", grossRoomCents: 30000, cleaningCents: 5000, commissionCents: 6509, bookedAt: "2026-09-15", nights: 3, commissionEstimated: false });
  });
  it("Airbnb : la réduction payée par Airbnb revient dans l'hébergement ; le net retrouve le versement", () => {
    const [r] = shReservations([mapReservation(raw({
      id: "70000012", total_price: 354.2, host_payout: 284.91,
      price_details: [{ type: "night", total: 300 }, { type: "cleaning_fee", total: 50 }, { type: "guest_exclusive_tax_remitted_by_airbnb", total: 12.6 }, { type: "other", label: "Réduction financée par Airbnb", total: -8.4 }],
      host_fees: [{ type: "host_platform_commission", total: 65.09 }],
    }))!], null);
    expect(r).toMatchObject({ grossRoomCents: 30000, cleaningCents: 5000, commissionCents: 6509, cityTaxCents: 1260 });
    expect(r.grossRoomCents + r.cleaningCents! - r.commissionCents! - (r.paymentFeeCents ?? 0)).toBe(28491);
  });
  it("Booking.com : commission 68 €, frais de paiement = écart de versement (5,60 €)", () => {
    const [r] = shReservations([booking()], null);
    expect(r).toMatchObject({ channel: "BOOKING", grossRoomCents: 40000, commissionCents: 6800, paymentFeeCents: 560 });
  });
  it("direct à 0 € = blocage propriétaire, sans commission", () => {
    expect(shReservations([direct0()], null)[0]).toMatchObject({ status: "BLOCKED", commissionCents: 0, paymentFeeCents: 0 });
  });
  it("annulée = CANCELLED", () => {
    expect(shReservations([mapReservation(raw({ id: "2", canceled_at: "2026-11-01T00:00:00Z", total_price: 100 }))!], null)[0].status).toBe("CANCELLED");
  });
  it("commission absente : inconnue sans taux déclaré, estimée et signalée avec un taux déclaré", () => {
    const noFees = mapReservation(raw({ id: "3", total_price: 400, price_details: [], host_fees: [] }))!;
    expect(shReservations([noFees], null)[0]).toMatchObject({ commissionCents: null, paymentFeeCents: null, commissionEstimated: false });
    const model = { channels: { AIRBNB: { commissionPct: 18.6, paymentFeePct: 0 } } } as unknown as EconomicModel;
    expect(shReservations([noFees], model)[0]).toMatchObject({ commissionCents: 7440, paymentFeeCents: 0, commissionEstimated: true });
  });
  it("écarte le reliquat quand deux réservations confirmées se chevauchent (la plus récente gagne)", () => {
    const a = mapReservation(raw({ id: "old", booked_at: "2026-01-01T00:00:00Z", total_price: 300 }))!, b = mapReservation(raw({ id: "new", booked_at: "2026-02-01T00:00:00Z", total_price: 300 }))!;
    const r = shReservations([a, b], null);
    expect(r.find((x) => x.externalId === "old")?.status).toBe("DUPLICATE");
    expect(r.find((x) => x.externalId === "new")?.status).toBe("CONFIRMED");
  });
  it("nuits absentes : déduites des dates", () => {
    expect(shReservations([mapReservation(raw({ id: "4", nights: 0, total_price: 200 }))!], null)[0].nights).toBe(3);
  });
  it("taxe de séjour inconnue : la part déclarée pour le canal est retirée en repli ; connue, la taxe réelle prime", () => {
    const unknown = mapReservation(raw({ id: "70000020", platform_name: "Booking.com", total_price: 500, host_payout: 400, host_fees: [{ type: "host_platform_commission", total: 80 }] }))!;
    expect(unknown.cityTaxCents).toBeNull();
    const model = { touristTaxPct: 6, touristTaxPctByChannel: { AIRBNB: 3, BOOKING: 6 }, channels: {} } as unknown as EconomicModel;
    expect(shReservations([unknown], model)[0].grossRoomCents).toBe(47000);
    expect(shReservations([unknown], null)[0].grossRoomCents).toBe(50000);
    // ancien modèle (un seul taux, sans taux par canal) : comportement d'avant, rien n'est retiré
    expect(shReservations([unknown], { touristTaxPct: 6, channels: {} } as unknown as EconomicModel)[0].grossRoomCents).toBe(50000);
    // taxe connue (40 €) : le taux déclaré n'intervient pas
    expect(shReservations([booking()], model)[0].grossRoomCents).toBe(shReservations([booking()], null)[0].grossRoomCents);
  });
});
