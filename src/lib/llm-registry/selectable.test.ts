import { describe, expect, it } from "vitest";
import { CATALOG, type ProviderKey } from "./catalog";
import { requiredTasks } from "./profiles";
import { isTestedFor, qualKey, selectableModelsForAgent } from "./selectable";

const ALL_ROUTABLE = new Map(CATALOG.map((m) => [m.modelId, true] as const));
const qual = (models: string[], tasks: string[]) => new Set(models.flatMap((m) => tasks.map((t) => qualKey(m, t))));
const base = (agentId: string, qualified: Set<string>, over: Partial<Parameters<typeof selectableModelsForAgent>[0]> = {}) =>
  selectableModelsForAgent({ agentId, routable: ALL_ROUTABLE, qualified, ownerProviders: new Set<ProviderKey>(["anthropic", "openai", "mistral", "agnes"]), ownerModels: {}, ...over }).map((m) => m.modelId);

describe("modèles testés proposés à un agent", () => {
  it("rien n'est proposé tant qu'aucun modèle n'est qualifié", () => {
    for (const a of ["direction", "marche", "pricing", "audit", "reporting", "onboarding", "annonce"]) expect(base(a, new Set())).toEqual([]);
  });

  it("la conversation est requise pour tous les agents ; les agents sans tâche propre n'exigent que le chat", () => {
    expect(requiredTasks("onboarding")).toEqual(["direction.explain_action"]);
    expect(requiredTasks("marche")).toEqual(["marche.market_analysis", "direction.explain_action"]);
    // qualifié pour la tâche de Noor mais pas pour la conversation : non proposé
    expect(base("marche", qual(["claude-haiku-5-5"], ["marche.market_analysis"]))).toEqual([]);
    expect(base("marche", qual(["claude-haiku-5-5"], ["marche.market_analysis", "direction.explain_action"]))).toEqual(["claude-haiku-5-5"]);
    expect(base("onboarding", qual(["claude-haiku-5-5"], ["direction.explain_action"]))).toEqual(["claude-haiku-5-5"]);
  });

  it("Théo : qualifié pour ses deux tâches (bilan et lecture de mesure) et la conversation", () => {
    expect(requiredTasks("reporting")).toEqual(["reporting.monthly_report", "reporting.measure_reading", "direction.explain_action"]);
    expect(base("reporting", qual(["claude-haiku-5-5"], ["reporting.monthly_report", "direction.explain_action"]))).toEqual([]);
    expect(base("reporting", qual(["claude-haiku-5-5"], ["reporting.monthly_report", "reporting.measure_reading", "direction.explain_action"]))).toEqual(["claude-haiku-5-5"]);
  });

  it("Victor (audit) : modèle premium seulement, même qualifié ailleurs", () => {
    const q = qual(["claude-haiku-5-5", "claude-sonnet-5-5"], ["audit.independent_review", "direction.explain_action"]);
    expect(base("audit", q)).toEqual(["claude-sonnet-5-5"]);
  });

  it("un modèle suspendu (seul QUALIFIED compte), non routable, sans clé ou absent de la liste de la clé est exclu", () => {
    const q = qual(["claude-haiku-5-5", "gpt-6-luna", "mistral-small-2603"], ["direction.explain_action"]);
    expect(base("direction", q, { ownerProviders: new Set<ProviderKey>(["anthropic", "openai"]) }).sort()).toEqual(["claude-haiku-5-5", "gpt-6-luna"]);
    expect(base("direction", q, { routable: new Map([["claude-haiku-5-5", false], ["gpt-6-luna", true], ["mistral-small-2603", true]]) }).sort()).toEqual(["gpt-6-luna", "mistral-small-2603"]);
    expect(base("direction", q, { ownerModels: { openai: new Set(["gpt-6.1-terra"]) } }).sort()).toEqual(["claude-haiku-5-5", "mistral-small-2603"]);
    // liste de clé vide = liste inconnue : ne filtre pas (comme le routeur)
    expect(base("direction", q, { ownerModels: { openai: new Set() } })).toContain("gpt-6-luna");
  });

  it("un modèle hors catalogue n'est jamais testé", () => {
    expect(base("direction", qual(["claude-opus-5-5", "modele-inconnu"], ["direction.explain_action"]))).toEqual([]);
  });

  it("un agent hors table n'exige que la conversation", () => {
    expect(requiredTasks("agent-inconnu")).toEqual(["direction.explain_action"]);
  });

  it("l'ordre est celui du catalogue", () => {
    const q = qual(["claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6-luna"], ["direction.explain_action"]);
    expect(base("direction", q)).toEqual(["claude-haiku-5-5", "gpt-6-luna", "claude-sonnet-5-5"]);
  });

  it("isTestedFor : un modèle économique n'est pas testé pour l'audit même si une ligne le dit", () => {
    const haiku = CATALOG.find((m) => m.modelId === "claude-haiku-5-5")!;
    expect(isTestedFor("audit", haiku, qual(["claude-haiku-5-5"], ["audit.independent_review", "direction.explain_action"]))).toBe(false);
  });
});
