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
