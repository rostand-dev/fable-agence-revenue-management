import { describe, expect, it } from "vitest";
import { answersFromModel, modelFromAnswers, taxPctFor, touristTaxPct, touristTaxPctByChannel, withTaxMeasure } from "./costs";

describe("taxe de séjour : un taux par plateforme ou un seul", () => {
  it("par plateforme : taux propres, taux commun = le plus haut (direct, canal inconnu)", () => {
    const m = modelFromAnswers({ taxMode: "channels", taxAirbnb: "3,1", taxBooking: "5,4" });
    expect(m.touristTaxPctByChannel).toEqual({ AIRBNB: 3.1, BOOKING: 5.4 });
    expect(m.touristTaxPct).toBe(5.4);
    expect([taxPctFor(m, "AIRBNB"), taxPctFor(m, "BOOKING"), taxPctFor(m, "DIRECT")]).toEqual([3.1, 5.4, 5.4]);
  });
  it("un seul taux, le plus prudent : le plus haut partout, sans taux par canal", () => {
    const m = modelFromAnswers({ taxMode: "max", taxAirbnb: "3,1", taxBooking: "5,4" });
    expect(m.touristTaxPct).toBe(5.4);
    expect(m.touristTaxPctByChannel).toBeUndefined();
    expect(taxPctFor(m, "AIRBNB")).toBe(5.4);
  });
  it("une seule plateforme renseignée : l'autre prend le taux commun ; rien de saisi : inconnu", () => {
    const m = modelFromAnswers({ taxMode: "channels", taxAirbnb: "3", taxBooking: "" });
    expect(m.touristTaxPctByChannel).toEqual({ AIRBNB: 3 });
    expect(taxPctFor(m, "BOOKING")).toBe(3);
    expect(touristTaxPct({ taxMode: "channels" })).toBeNull();
    expect(modelFromAnswers({ taxMode: "channels" }).touristTaxPctByChannel).toBeUndefined();
  });
  it("les anciens choix ne changent pas", () => {
    expect(touristTaxPct({ taxMode: "direct", taxPct: "4" })).toBe(4);
    expect(touristTaxPct({ taxMode: "none" })).toBe(0);
    expect(touristTaxPctByChannel({ taxMode: "direct", taxPct: "4" })).toBeNull();
    expect(taxPctFor({ touristTaxPct: 4 }, "AIRBNB")).toBe(4);
    expect(taxPctFor(null, "AIRBNB")).toBeNull();
  });
  it("reprise d'un modèle sans réponses brutes : le choix par plateforme est retrouvé", () => {
    const m = modelFromAnswers({ taxMode: "channels", taxAirbnb: "3,1", taxBooking: "5,4" });
    const a = answersFromModel({ ...m, answers: undefined });
    expect(a).toMatchObject({ taxMode: "channels", taxAirbnb: "3,1", taxBooking: "5,4" });
  });
});

describe("mesure d'Inès proposée à l'étape 2", () => {
  const obs = { AIRBNB: { pct: 3.1 }, BOOKING: { pct: 5.4 } };
  it("rien de choisi : un taux par plateforme, valeurs mesurées reprises", () => {
    expect(withTaxMeasure({ taxMode: "calc" }, obs)).toMatchObject({ taxMode: "channels", taxAirbnb: "3,1", taxBooking: "5,4" });
    expect(withTaxMeasure({}, obs)).toMatchObject({ taxMode: "channels" });
  });
  it("un choix déjà fait ou un champ vidé exprès ne sont jamais repris", () => {
    for (const a of [{ taxMode: "direct" as const, taxPct: "4" }, { taxMode: "none" as const }, { taxMode: "calc" as const, taxYear: "800" }, { taxMode: "channels" as const, taxAirbnb: "", taxBooking: "5" }, { taxMode: "max" as const, taxAirbnb: "3", taxBooking: "" }])
      expect(withTaxMeasure(a, obs)).toEqual(a);
  });
  it("0 % mesuré sur un canal alors que l'autre est taxé : non repris ; sans mesure : rien ne change", () => {
    expect(withTaxMeasure({ taxMode: "calc" }, { AIRBNB: { pct: 3.1 }, BOOKING: { pct: 0 } })).toMatchObject({ taxAirbnb: "3,1", taxBooking: "" });
    expect(withTaxMeasure({ taxMode: "calc" }, {})).toEqual({ taxMode: "calc" });
    expect(withTaxMeasure({ taxMode: "calc" }, undefined)).toEqual({ taxMode: "calc" });
  });
});
