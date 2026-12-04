import { describe, expect, it } from "vitest";
import { alignHardWithoutThreshold, parseSeasons } from "./seasons";
import { missingEconomics } from "./economics";
import { contributionBasis, modelFromAnswers, type CostAnswers } from "./costs";
import { floorBreakdown, floorGrossNightlyCents, hardFloorCents, minPriceCheck, priceLabsEquivalentCents, priceLabsFromFactorCents, strategyFloorCents } from "./economics";

/** Évry-Courcouronnes tel que saisi à l'onboarding : commissions 18,6 % et 17,8 % + 1,5 %, ménage facturé 121 € pour 100 € de coût, dérangement 117 €. */
const EVRY: CostAnswers = {
  airbnbPct: "18,6", bookingPct: "17,8", bookingFeePct: "1,5", cleaningFee: "121", cleaningCost: "100", linenMode: "included",
  nightMode: "included", hard: "117", rent: "1205", coop: "390", insurance: "25", subs: "104", taxes: "213", other: "15", nightsMonth: "19",
};
const MARKUPS = { AIRBNB: 23, BOOKING: 34 };
const model = modelFromAnswers(EVRY);

describe("équivalent PriceLabs d'un prix affiché", () => {
  it("retire la majoration puis arrondit à l'euro supérieur", () => {
    expect(priceLabsEquivalentCents(14467, 23)).toBe(11800);
    expect(priceLabsEquivalentCents(14644, 34)).toBe(11000);
    expect(priceLabsFromFactorCents(14467, 1.23)).toBe(11800);
  });
  it("sans majoration : 0 % est un vrai pourcentage, l'absence de majoration reste inconnue", () => {
    expect(priceLabsEquivalentCents(14000, 0)).toBe(14000);
    expect(priceLabsEquivalentCents(14000, null)).toBeNull();
    expect(priceLabsEquivalentCents(14000, undefined)).toBeNull();
  });
});

describe("Évry : planchers affichés et équivalents PriceLabs", () => {
  it("le seuil de dérangement (117 €) dépasse les charges fixes par nuit (102,74 €) : il fixe les deux planchers", () => {
    const b = contributionBasis(EVRY);
    expect(b).toMatchObject({ fixedPerNightCents: 10274, hardCents: 11700, binding: "hard", marginCents: 1426 });
    for (const c of ["AIRBNB", "BOOKING"] as const) expect(strategyFloorCents(model, c, 2)).toBe(hardFloorCents(model, c, 2));
  });
  it("2 nuits : ≈ 145 € affichés sur Airbnb et ≈ 146 € sur Booking.com, soit 118 € et 110 € dans PriceLabs", () => {
    const air = hardFloorCents(model, "AIRBNB", 2), bk = hardFloorCents(model, "BOOKING", 2);
    expect(Math.round(air / 100)).toBe(145);
    expect(Math.round(bk / 100)).toBe(146);
    expect(priceLabsEquivalentCents(air, MARKUPS.AIRBNB)).toBe(11800);
    expect(priceLabsEquivalentCents(bk, MARKUPS.BOOKING)).toBe(11000);
  });
});

describe("minPriceCheck : le minimum PriceLabs est comparé après majoration, canal par canal", () => {
  it("120 € à Évry : au-dessus des deux planchers, minimum conseillé 118 €", () => {
    const r = minPriceCheck(model, MARKUPS, 12000);
    expect(r.low).toBe(false);
    expect(r.advisedCents).toBe(11800);
    const [air, bk] = r.rows;
    expect([air.channel, air.markedUpCents, air.state]).toEqual(["AIRBNB", 14760, "ok"]);
    expect([bk.channel, bk.markedUpCents, bk.state]).toEqual(["BOOKING", 16080, "ok"]);
    expect(air.gapCents).toBe(14760 - air.floorCents);
    expect(Math.round(air.gapCents! / 100)).toBe(3);
    expect(Math.round(bk.gapCents! / 100)).toBe(14);
  });
  it("110 € : trop bas sur Airbnb seulement", () => {
    const r = minPriceCheck(model, MARKUPS, 11000);
    expect(r.low).toBe(true);
    expect(r.rows.map((x) => x.state)).toEqual(["low", "ok"]);
    expect(r.rows[0].gapCents).toBeLessThan(0);
  });
  it("sans la majoration : « inconnu », jamais 0 % ; le conseil ne porte que sur les canaux connus", () => {
    const r = minPriceCheck(model, { AIRBNB: 23, BOOKING: null }, 12000);
    expect(r.rows.map((x) => x.state)).toEqual(["ok", "unknown"]);
    expect(r.rows[1]).toMatchObject({ markupPct: null, markedUpCents: null, gapCents: null, priceLabsFloorCents: null });
    expect(r.advisedCents).toBe(11800);
    expect(r.low).toBe(false);
    const none = minPriceCheck(model, null, 12000);
    expect(none.rows.every((x) => x.state === "unknown")).toBe(true);
    expect(none.advisedCents).toBeNull();
  });
  it("une majoration de 0 % est un pourcentage déclaré : le minimum n'est pas majoré", () => {
    const r = minPriceCheck(model, { AIRBNB: 0, BOOKING: 0 }, 12000);
    expect(r.rows.map((x) => x.markedUpCents)).toEqual([12000, 12000]);
    expect(r.low).toBe(true);
  });
});

describe("floorBreakdown : du prix affiché au net par nuit", () => {
  it("Airbnb, 2 nuits : le net retombe sur la contribution visée, à 1 € près", () => {
    const b = floorBreakdown(model, "AIRBNB", 2, 11700);
    expect(b.displayedCents).toBe(floorGrossNightlyCents(model, "AIRBNB", 2, 11700));
    expect(b.commissionCents).toBe(Math.round(b.displayedCents * 0.186));
    expect(b.paymentFeeCents).toBe(0);
    expect(b.nightlyCostCents).toBe(0);
    expect(Math.abs(b.netCents - 11700)).toBeLessThanOrEqual(2);
  });
  it("Booking.com : commission et frais de paiement séparés ; ménage couvert avec marge = part négative", () => {
    const b = floorBreakdown(model, "BOOKING", 2, 11700);
    expect(b.commissionCents).toBe(Math.round(b.displayedCents * 0.178));
    expect(b.paymentFeeCents).toBe(Math.round(b.displayedCents * 0.015));
    expect(Math.abs(b.netCents - 11700)).toBeLessThanOrEqual(2);
    const generous = floorBreakdown(modelFromAnswers({ ...EVRY, cleaningFee: "160" }), "BOOKING", 2, 11700);
    expect(generous.stayCostPerNightCents).toBeLessThan(0);
  });
});

describe("contributionBasis : lequel des deux montants fixe les planchers", () => {
  it("charges fixes plus hautes que le dérangement : « fixed »", () => {
    expect(contributionBasis({ ...EVRY, hard: "90" })).toMatchObject({ binding: "fixed", hardCents: 9000, marginCents: 1274 });
  });
  it("égaux à l'euro près : « equal »", () => {
    expect(contributionBasis({ ...EVRY, hard: "102,74" }).binding).toBe("equal");
  });
  it("« couvrir les coûts me suffit » : sans seuil, le plancher absolu reprend les charges fixes par nuit (égalité)", () => {
    expect(contributionBasis({ ...EVRY, hardMode: "none", hard: "" })).toMatchObject({ hardCents: 10274, fixedPerNightCents: 10274, binding: "equal" });
  });
  it("« couvrir les coûts me suffit » : plancher absolu = plancher stratégique, plus 1 € (régression signalée sur Évry)", () => {
    const m = modelFromAnswers({ ...EVRY, hardMode: "none", hard: "" });
    expect(m.hardContributionPerNightCents).toBe(m.strategyContributionPerNightCents);
    for (const c of ["AIRBNB", "BOOKING"] as const) { expect(hardFloorCents(m, c, 2)).toBe(strategyFloorCents(m, c, 2)); expect(hardFloorCents(m, c, 2)).toBeGreaterThan(12000); }
  });
  it("inconnu tant qu'une des deux valeurs manque", () => {
    expect(contributionBasis({ ...EVRY, hard: "" }).binding).toBeNull();
    expect(contributionBasis({ ...EVRY, nightsMonth: "" }).binding).toBeNull();
    expect(contributionBasis({ ...EVRY, rent: "", coop: "", insurance: "", subs: "", taxes: "", other: "" }).binding).toBeNull();
  });
  it("loyer décoché : les charges fixes baissent, le dérangement reste le plus haut", () => {
    expect(contributionBasis({ ...EVRY, rentCounted: "no" })).toMatchObject({ fixedPerNightCents: 3932, binding: "hard" });
  });
});

describe("arrondi et bornes", () => {
  it("un prix affiché qui est exactement un prix PriceLabs majoré ne gagne pas un euro", () => {
    expect(priceLabsEquivalentCents(13800, 15)).toBe(12000);
    expect(priceLabsEquivalentCents(14760, 23)).toBe(12000);
    expect(priceLabsEquivalentCents(14761, 23)).toBe(12100);
  });
  it("un seul canal renseigné : un seul rang, conseil sur ce canal", () => {
    const m = modelFromAnswers({ ...EVRY, bookingPct: "", bookingFeePct: "" } as any);
    const c = minPriceCheck(m, { AIRBNB: 23 }, 12000);
    expect(c.rows.length).toBe(Object.keys(m.channels).length);
  });
  it("majoration NaN ou infinie = inconnue", () => {
    const c = minPriceCheck(modelFromAnswers(EVRY as any), { AIRBNB: NaN, BOOKING: Infinity }, 12000);
    expect(c.rows.every((r) => r.state === "unknown")).toBe(true);
    expect(c.advisedCents).toBeNull();
  });
});

describe("sans seuil de dérangement : saisons et valeurs manquantes", () => {
  const none = modelFromAnswers({ ...EVRY, hardMode: "none", hard: "" });
  it("une basse saison est acceptée (rien à respecter) et le plancher absolu la suit", () => {
    const low = [{ label: "Basse saison", from: "11-01", to: "02-28", strategyContributionPerNightCents: 5000 }];
    expect(parseSeasons(low, none).ok).toBe(true);
    const aligned = alignHardWithoutThreshold({ ...none, seasons: [{ id: "s1", ...low[0] }] });
    expect(aligned.hardContributionPerNightCents).toBe(5000);
    expect(alignHardWithoutThreshold(none).hardContributionPerNightCents).toBe(none.strategyContributionPerNightCents);
  });
  it("avec un seuil déclaré, une saison sous ce seuil reste refusée et rien n'est réaligné", () => {
    const set = modelFromAnswers(EVRY);
    expect(parseSeasons([{ label: "Basse saison", from: "11-01", to: "02-28", strategyContributionPerNightCents: 5000 }], set).ok).toBe(false);
    expect(alignHardWithoutThreshold(set)).toBe(set);
  });
  it("charges fixes inconnues : on ne réclame pas un seuil que le propriétaire a décliné", () => {
    const m = modelFromAnswers({ ...EVRY, hardMode: "none", hard: "", rent: "", coop: "", insurance: "", subs: "", taxes: "", other: "" });
    expect(missingEconomics(m)).not.toContain("seuil de dérangement");
    expect(missingEconomics(m)).toContain("couverture des charges fixes");
  });
});
