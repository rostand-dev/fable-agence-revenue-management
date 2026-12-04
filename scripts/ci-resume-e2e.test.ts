import { describe, expect, it } from "vitest";
import { lignes, resume } from "./ci-resume-e2e";

const report = {
  suites: [{
    specs: [
      { title: "rapide", file: "a.spec.ts", line: 3, tests: [{ projectName: "bureau", status: "expected", results: [{ duration: 500, status: "passed", retry: 0 }] }] },
      { title: "ignoré", file: "a.spec.ts", line: 9, tests: [{ projectName: "mobile-390", status: "skipped", results: [{ duration: 0, status: "skipped", retry: 0 }] }] },
    ],
    suites: [{
      title: "Sur téléphone",
      specs: [{ title: "lent | instable", file: "b.spec.ts", line: 47, tests: [{ projectName: "mobile-360", status: "flaky", results: [{ duration: 30_000, status: "failed", retry: 0 }, { duration: 4_000, status: "passed", retry: 1 }] }] }],
    }],
  }],
};

describe("résumé des tests E2E", () => {
  it("ignore les tests non exécutés et cumule les essais d'un test relancé", () => {
    const l = lignes(report);
    expect(l).toHaveLength(2);
    expect(l.find((x) => x.titre === "Sur téléphone › lent | instable")).toMatchObject({ duree: 34_000, essais: 2, projet: "mobile-360", lieu: "b.spec.ts:47" });
  });

  it("classe du plus lent au plus rapide et liste les instables", () => {
    const md = resume(report);
    expect(md.indexOf("34.0 s")).toBeLessThan(md.indexOf("0.5 s"));
    expect(md).toContain("Tests instables (réussis seulement à la relance) : 1");
    expect(md).toContain("Sur téléphone › lent \\| instable"); // le tableau Markdown n'est pas cassé par le titre
  });

  it("sans test instable, le dit", () => {
    expect(resume({ suites: [] })).toContain("Aucun.");
  });
});
