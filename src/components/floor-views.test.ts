import { describe, expect, it } from "vitest";
import type { CostAnswers } from "@/lib/engine/costs";
import { basisSentence } from "./FloorViews";

const base: CostAnswers = { rent: "1205", coop: "390", insurance: "25", subs: "104", taxes: "213", other: "15", nightsMonth: "19", rentCounted: "yes", hardMode: "set", hard: "117" } as CostAnswers;

describe("basisSentence", () => {
  it("seuil de dérangement plus élevé", () => expect(basisSentence(base)).toMatch(/suit votre seuil de dérangement/));
  it("charges fixes plus élevées", () => expect(basisSentence({ ...base, hard: "50" })).toMatch(/suit vos charges fixes par nuit vendue .* plus élevées que votre seuil/));
  it("égalité", () => expect(basisSentence({ ...base, hard: "102,74" })).toMatch(/sont égaux/));
  it("aucun seuil déclaré : le plancher absolu reprend les charges fixes", () => { const t = basisSentence({ ...base, hardMode: "none", hard: "" })!; expect(t).toMatch(/pas fixé de seuil/); expect(t).toMatch(/égal au plancher stratégique/); expect(t).not.toMatch(/0,00/); });
  it("réponses absentes ou incomplètes : rien", () => { expect(basisSentence(null)).toBeNull(); expect(basisSentence({ ...base, nightsMonth: "" })).toBeNull(); });
});
