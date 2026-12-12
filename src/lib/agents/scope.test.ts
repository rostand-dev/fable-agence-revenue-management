import { describe, expect, it } from "vitest";
import { ROLES } from "../rbac";
import { AGENTS } from "./registry";
import { agentScope, allowedDomains, DOMAINS } from "./scope";
import { renderPack } from "./context-pack";

describe("périmètre de données des agents", () => {
  it("la direction voit tous les domaines ; chaque spécialiste en voit moins, jamais plus", () => {
    expect([...agentScope("direction")]).toEqual([...DOMAINS]);
    for (const a of AGENTS.filter((x) => x.id !== "direction")) {
      const s = agentScope(a.id);
      expect(s.length, a.id).toBeGreaterThan(0);
      expect(s.length, a.id).toBeLessThan(DOMAINS.length);
    }
  });
  it("étanchéité : le périmètre d'un spécialiste n'est jamais un sur-ensemble de celui de la direction", () => {
    for (const a of AGENTS) for (const d of agentScope(a.id)) expect(agentScope("direction")).toContain(d);
  });
  it("chaque spécialiste ne voit que son domaine (l'analyste marché ne voit ni la stratégie, ni les promotions)", () => {
    expect(allowedDomains("marche", "OWNER")).toEqual(["portefeuille", "marche"]);
    expect(allowedDomains("marche", "OWNER")).not.toContain("tarif");
    expect(allowedDomains("pricing", "OWNER")).not.toContain("distribution");
    expect(allowedDomains("distribution", "OWNER")).not.toContain("tarif");
  });
  it("l'auditeur reste indépendant : dossiers et verdicts seulement, pas le portefeuille ni les données des autres", () => {
    expect(allowedDomains("audit", "OWNER")).toEqual(["dossiers", "controle"]);
  });
  it("le rôle restreint le périmètre : le propriétaire du bien (lecture) ne voit ni stratégie, ni promotions, ni contrôles, même avec la direction", () => {
    expect(allowedDomains("direction", "OWNER_VIEWER")).toEqual(["portefeuille", "dossiers", "mesure"]);
    expect(allowedDomains("pricing", "OWNER_VIEWER")).toEqual(["portefeuille"]);
    expect(allowedDomains("audit", "OWNER_VIEWER")).toEqual(["dossiers"]);
  });
  it("jamais plus que le périmètre de l'agent, quel que soit le rôle", () => {
    for (const r of ROLES) for (const a of AGENTS) for (const d of allowedDomains(a.id, r)) expect(agentScope(a.id)).toContain(d);
  });
});

describe("renderPack", () => {
  it("rend une section par domaine, et tronque au plafond sans couper une ligne", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `- ligne numéro ${i}`);
    const out = renderPack([{ domain: "portefeuille", lines }, { domain: "dossiers", lines: ["- un dossier"] }], 300);
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out).toContain("liste tronquée");
    expect(out.split("\n").every((l) => l === "" || l.startsWith("##") || l.startsWith("- ") || l.startsWith("…") || l.startsWith("("))).toBe(true);
  });
});
