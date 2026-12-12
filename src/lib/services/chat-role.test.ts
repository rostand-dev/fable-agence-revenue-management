import { describe, expect, it } from "vitest";
import { optionLine } from "@/lib/services/chat";

// Audit SEC-006 : le dossier ouvert dans le chat ne doit pas rendre au propriétaire en lecture seule ce que son rôle ne voit pas (contrôles internes, écarts de contribution).
const cand = { label: "Baisser de 8 %", expectedDeltaCents: 12_300, audit: { verdict: "REVIEW", rules: [{ outcome: "FAIL", detail: "sous le plancher économique" }, { outcome: "PASS", detail: "ok" }] } } as never;

describe("option d'un dossier dans le contexte du chat", () => {
  it("OWNER_VIEWER : libellé seulement, ni écart de contribution, ni verdict, ni règle de l'auditeur", () => {
    const l = optionLine(cand, true, "OWNER_VIEWER");
    expect(l).toBe("- [retenue] Baisser de 8 %");
    expect(l).not.toMatch(/plancher|audit|contribution|REVIEW/);
  });
  it("rôle complet : écart, verdict et règles non conformes", () => {
    const l = optionLine(cand, false, "OWNER");
    expect(l).toContain("Baisser de 8 %");
    expect(l).toMatch(/audit REVIEW/);
    expect(l).toContain("sous le plancher économique");
    expect(l).not.toContain("· ok");
  });
});

import { deterministicAnswer } from "@/lib/services/chat";
describe("réponse par règles (sans clé API)", () => {
  const o = { code: "C1", candidates: [{ type: "NO_ACTION", detail: "d", label: "l", audit: { verdict: "APPROVE", rules: [{ outcome: "FAIL", detail: "secret interne" }] } }], selected: 0, diagnosis: { evidence: [], primaryLabel: "p", confidenceNote: "" }, narrative: null } as never;
  it("OWNER_VIEWER : pas d'avis de l'auditeur ni de règles internes", () => {
    for (const q of ["et si on ne fait rien ?", "quel est le risque ?", "que dit l'audit ?"]) {
      const a = deterministicAnswer("direction", q, o, [], "OWNER_VIEWER");
      expect(a, q).toMatch(/réservés à l'équipe/);
      expect(a).not.toMatch(/secret interne/);
    }
  });
  it("rôle complet : l'avis de l'auditeur est donné", () => {
    expect(deterministicAnswer("direction", "et si on ne fait rien ?", o, [], "OWNER")).toMatch(/secret interne/);
  });
});
