import { describe, expect, it } from "vitest";
import { notVerifiedCopy } from "./NotVerifiedBanner";

describe("notVerifiedCopy", () => {
  it("sans aucun rapprochement : contrôles automatiques seuls, « pas rapprochées »", () => {
    const c = notVerifiedCopy("NOT_REQUIRED");
    expect(c.title).toContain("contrôles automatiques de cohérence uniquement");
    expect(c.body).toContain("ne sont pas rapprochées de vos relevés");
  });
  it.each(["GAP", "TOO_SMALL", "UNKNOWN", "NONE"])("relevés importés, état %s : ne prétend pas qu'aucun rapprochement n'existe", (status) => {
    const c = notVerifiedCopy(status);
    expect(c.title).toBe("Rapprochement sur relevés incomplet ou en écart (non exigé pour ce logement)");
    expect(c.body).not.toContain("ne sont pas rapprochées");
    expect(c.title).not.toContain("contrôles automatiques de cohérence uniquement");
  });
});
