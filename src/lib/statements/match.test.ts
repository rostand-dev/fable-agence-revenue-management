import { describe, expect, it } from "vitest";
import { reconcile } from "../metrics/reconcile";
import { buildSample, type AppReservation } from "./match";
import type { StatementLine } from "./types";

// Séjour de référence, calculé à la main : hébergement 30 000, ménage 4 500, taxe 2 700, commission 5 100, frais 420.
// Application : 30 000 + 4 500 − 5 100 − 420 = 28 980. Relevé Booking avec taxe retenue : 37 200 − 2 700 − 5 100 − 420 = 28 980.
const resa = (o: Partial<AppReservation> = {}): AppReservation => ({ id: "r1", channel: "BOOKING", checkIn: "2026-04-09", checkOut: "2026-04-11", status: "CONFIRMED", platformRef: "9100", grossRoomCents: 30000, cleaningCents: 4500, commissionCents: 5100, paymentFeeCents: 420, cityTaxCents: 2700, commissionEstimated: false, paymentFeeEstimated: false, ...o });
const line = (o: Partial<StatementLine> = {}): StatementLine => ({ channel: "BOOKING", reference: "9100", listing: null, checkIn: "2026-04-09", checkOut: "2026-04-11", cancelled: false, amountCents: 37200, commissionCents: 5100, paymentFeeCents: 420, taxWithheldCents: 2700, payoutCents: 28980, adjustments: [], issues: [], ...o });
const run = (reservations: AppReservation[], lines: StatementLine[], o: Partial<Parameters<typeof buildSample>[0]> = {}) => {
  const s = buildSample({ reservations, lines, bookingCollection: "PLATFORM", today: "2026-11-29", ...o });
  return { ...s, result: reconcile(s.rows, 1, 1) };
};

describe("rapprochement relevé ↔ réservations", () => {
  it("par la référence de la plateforme : au centime, ménage compris, taxe exclue", () => {
    const r = run([resa()], [line()]);
    expect(r.rows[0]).toMatchObject({ id: "r1", matchedBy: "REFERENCE", sourcePayoutCents: 28980, notes: [] });
    expect(r.result).toMatchObject({ status: "OK", maxGapPct: 0 });
  });
  it("taxe versée avec le net (pas de colonne) : retirée d'après la source, et signalé", () => {
    const r = run([resa()], [line({ taxWithheldCents: null, payoutCents: 31680 })]);
    expect(r.rows[0].sourcePayoutCents).toBe(28980);
    expect(r.rows[0].notes[0]).toContain("non vérifiée");
    expect(r.result.status).toBe("OK");
  });
  it("taxe inconnue : inconnu, jamais supposée nulle, même sur Airbnb ou avec une colonne de taxe ; taxe nulle connue : comparé et signalé", () => {
    expect(run([resa({ cityTaxCents: null })], [line({ taxWithheldCents: null, payoutCents: 31680 })]).result.status).toBe("UNKNOWN");
    expect(run([resa({ cityTaxCents: null })], [line()]).result.status).toBe("UNKNOWN");
    const air = run([resa({ channel: "AIRBNB", paymentFeeCents: null, cityTaxCents: null })], [line({ channel: "AIRBNB", taxWithheldCents: null, payoutCents: 29400 })]);
    expect(air.result.status).toBe("UNKNOWN"); expect(air.rows[0].notes.join()).toContain("taxe de séjour inconnue");
    const zero = run([resa({ cityTaxCents: 0 })], [line({ taxWithheldCents: null })]);
    expect(zero.result.status).toBe("OK"); expect(zero.rows[0].notes.join()).toContain("non vérifiée");
  });
  it("frais de paiement Booking.com inconnus : jamais zéro ; sans objet sur Airbnb et si le propriétaire encaisse", () => {
    const r = run([resa({ paymentFeeCents: null })], [line({ payoutCents: 29400 - 100 })]);
    expect(r.result.status).toBe("UNKNOWN"); expect(r.rows[0].notes.join()).toContain("frais de paiement inconnus");
    expect(run([resa({ paymentFeeCents: null })], [line()], { bookingCollection: "OWNER" }).result.status).toBe("OK");
    expect(run([resa({ channel: "AIRBNB", paymentFeeCents: null })], [line({ channel: "AIRBNB", taxWithheldCents: null, payoutCents: 29400 })]).result.status).toBe("OK");
  });
  it("encaissé par le propriétaire : montant − commission − taxe, frais de paiement hors comparaison", () => {
    const r = run([resa()], [line({ paymentFeeCents: 999, payoutCents: 28401 })], { bookingCollection: "OWNER" });
    expect(r.rows[0]).toMatchObject({ sourcePayoutCents: 29400, app: { paymentFeeCents: 0 } }); // 37 200 − 5 100 − 2 700
    expect(r.result).toMatchObject({ status: "OK", maxGapPct: 0 });
    expect(run([resa()], [line({ taxWithheldCents: null })], { bookingCollection: "OWNER" }).rows[0].sourcePayoutCents).toBe(29400);
  });
  it("mode Booking non déclaré : inconnu ; sans effet sur Airbnb", () => {
    const r = run([resa()], [line()], { bookingCollection: null });
    expect(r.result.status).toBe("UNKNOWN"); expect(r.rows[0].notes).toContain("mode d'encaissement Booking.com non déclaré");
    const a = run([resa({ channel: "AIRBNB", paymentFeeCents: 0, platformRef: "HM1" })], [line({ channel: "AIRBNB", reference: "hm1 ", taxWithheldCents: null, payoutCents: 29400 })], { bookingCollection: null });
    expect(a.result.status).toBe("OK"); expect(a.rows[0].matchedBy).toBe("REFERENCE");
  });
  it("référence différente : rapprochement par les dates, seulement sans ambiguïté", () => {
    const byDates = run([resa({ platformRef: "autre" })], [line()]);
    expect(byDates.rows[0]).toMatchObject({ matchedBy: "DATES", id: "r1" }); expect(byDates.rows[0].notes[0]).toContain("par les dates");
    const two = run([resa({ platformRef: null }), resa({ id: "r2", platformRef: null })], [line()]);
    expect(two.result.status).toBe("UNKNOWN"); expect(two.rows[0].notes).toContain("plusieurs réservations possibles");
    const twins = run([resa({ platformRef: null })], [line({ reference: "a" }), line({ reference: "b" })]);
    expect(twins.result).toMatchObject({ status: "UNKNOWN", unknown: 2 });
    // le canal doit correspondre
    expect(run([resa({ platformRef: null, channel: "AIRBNB" })], [line()]).rows[0].notes).toContain("absente de NuitSignal");
  });
  it("une autre référence de la même plateforme n'est jamais rapprochée par les dates", () => {
    for (const [channel, mine, other] of [["BOOKING", "9000000001", "9999999999"], ["AIRBNB", "HMAAAAAAAA", "HMBBBBBBBB"]] as const) {
      const r = run([resa({ channel, platformRef: other })], [line({ channel, reference: mine })]);
      expect(r.result.status, channel).toBe("UNKNOWN"); expect(r.rows[0].matchedBy).toBeNull();
      expect(r.rows[0].notes.join()).toContain("autre référence");
    }
  });
  it("même référence, dates différentes : non comparé ; une référence connue n'est pas rejetée « avant l'historique »", () => {
    const r = run([resa({ checkIn: "2026-04-10" })], [line()]);
    expect(r.excluded).toEqual([]);
    expect(r.result.status).toBe("UNKNOWN"); expect(r.rows[0].notes).toContain("dates différentes entre le relevé et NuitSignal");
  });
  it("une confirmée l'emporte sur un doublon ; deux lignes sur la même réservation ne sont pas comparées", () => {
    expect(run([resa({ id: "dup", status: "DUPLICATE" }), resa()], [line()]).rows[0].id).toBe("r1");
    const r = run([resa()], [line(), line({ reference: "9100 " })]);
    expect(r.result).toMatchObject({ status: "UNKNOWN", unknown: 2 });
  });
  it("une réservation du relevé absente de NuitSignal bloque l'attestation", () => {
    const r = run([resa()], [line(), line({ reference: "9999", checkIn: "2026-10-01", checkOut: "2026-10-02" })]);
    expect(r.result).toMatchObject({ status: "UNKNOWN", sampleSize: 2, compared: 1 });
    expect(r.rows[1]).toMatchObject({ id: "releve:BOOKING:9999", sourcePayoutCents: null });
  });
  it("annulations : écartées si les deux côtés concordent, bloquantes sinon", () => {
    expect(run([resa({ status: "CANCELLED" })], [line({ cancelled: true, payoutCents: 5000 })]).excluded).toMatchObject([{ reason: "ANNULEE", payoutCents: 5000 }]);
    expect(run([resa()], [line({ cancelled: true })]).result.status).toBe("UNKNOWN");
    // absente de NuitSignal : écartée seulement si rien n'a été versé
    expect(run([], [line({ cancelled: true, payoutCents: 0 })]).excluded).toMatchObject([{ reason: "ANNULEE_ABSENTE" }]);
    for (const payoutCents of [16720, -500, null]) {
      const r = run([], [line({ cancelled: true, payoutCents })]);
      expect(r.excluded, String(payoutCents)).toEqual([]); expect(r.result.status).toBe("UNKNOWN");
    }
    for (const status of ["DUPLICATE", "BLOCKED"]) expect(run([resa({ status })], [line({ cancelled: true, payoutCents: 0 })]).result.status, status).toBe("UNKNOWN");
    expect(run([resa({ status: "CANCELLED" })], [line({ cancelled: true, issues: ["montant illisible"] })]).result.status).toBe("UNKNOWN");
    expect(run([resa({ status: "CANCELLED" })], [line()]).rows[0].notes).toContain("annulée dans NuitSignal, pas sur le relevé");
  });
  it("hors échantillon avec motif : séjour non terminé, période, avant l'historique ; une ligne illisible reste", () => {
    const later = line({ reference: "f", checkIn: "2026-11-28", checkOut: "2026-12-02" }), old = line({ reference: "o", checkIn: "2025-01-01", checkOut: "2025-01-03" });
    expect(run([resa()], [line(), later, old]).excluded.map((e) => e.reason)).toEqual(["SEJOUR_NON_TERMINE", "AVANT_HISTORIQUE"]);
    expect(run([resa()], [line()], { from: "2026-10-01" }).excluded.map((e) => e.reason)).toEqual(["HORS_PERIODE"]);
    expect(run([resa()], [line({ checkIn: null, issues: ["dates illisibles"] })]).result.status).toBe("UNKNOWN");
  });
  it("écart réel visible ; estimations et régularisations signalées", () => {
    const r = run([resa({ commissionCents: 4500, commissionEstimated: true, paymentFeeEstimated: true })], [line({ adjustments: [{ label: "Régularisation (-1,00 €)", cents: -100 }] })]);
    expect(r.result.status).toBe("GAP");
    expect(r.rows[0].notes.join(" | ")).toMatch(/Régularisation.*commission estimée.*frais de paiement estimés/);
  });
  it("sans aucune réservation, tout est inconnu : rien n'est écarté en silence", () => {
    expect(run([], [line()]).result).toMatchObject({ status: "UNKNOWN", unknown: 1 });
  });
});
