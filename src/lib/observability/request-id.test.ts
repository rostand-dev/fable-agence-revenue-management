import { describe, expect, it } from "vitest";
import { isValidRequestId, newRequestId, REQUEST_ID_HEADER, resolveRequestId } from "./request-id";

describe("identifiant de requête (US-120)", () => {
  it("garde un identifiant reçu s'il est raisonnable", () => {
    expect(REQUEST_ID_HEADER).toBe("x-request-id");
    expect(resolveRequestId("abc12345")).toBe("abc12345");
    expect(resolveRequestId("8f14e45f-ceea-467a-9575-1e5c3a1b9d2e")).toBe("8f14e45f-ceea-467a-9575-1e5c3a1b9d2e");
    expect(resolveRequestId("trace:app.1_2-3")).toBe("trace:app.1_2-3");
  });
  it("en génère un si l'identifiant manque ou est douteux (trop court, trop long, espaces, saut de ligne, guillemets)", () => {
    for (const bad of [null, undefined, "", "court", "a".repeat(129), "avec espace1", "ligne\nbrisée1", 'guill"emet1', "<script>1234"]) {
      const id = resolveRequestId(bad);
      expect(id).toMatch(/^req_[a-f0-9]{20}$/);
      expect(isValidRequestId(id)).toBe(true);
    }
  });
  it("génère des identifiants distincts", () => { expect(newRequestId()).not.toBe(newRequestId()); });
});
