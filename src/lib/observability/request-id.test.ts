import { describe, expect, it } from "vitest";
import { CLIENT_REQUEST_ID_HEADER, clientRequestIdOf, isServerRequestId, isValidRequestId, newRequestId, REQUEST_ID_HEADER, serverRequestId } from "./request-id";

describe("identifiant de requête (US-120)", () => {
  it("noms des en-têtes", () => {
    expect(REQUEST_ID_HEADER).toBe("x-request-id");
    expect(CLIENT_REQUEST_ID_HEADER).toBe("x-client-request-id");
  });
  it("l'identifiant du client raisonnable est gardé à part, jamais comme requestId", () => {
    expect(clientRequestIdOf("abc12345")).toBe("abc12345");
    expect(clientRequestIdOf("8f14e45f-ceea-467a-9575-1e5c3a1b9d2e")).toBe("8f14e45f-ceea-467a-9575-1e5c3a1b9d2e");
    expect(clientRequestIdOf("trace:app.1_2-3")).toBe("trace:app.1_2-3");
  });
  it("un identifiant client douteux (trop court, trop long, espaces, saut de ligne, guillemets) est ignoré", () => {
    for (const bad of [null, undefined, "", "court", "a".repeat(129), "avec espace1", "ligne\nbrisée1", 'guill"emet1', "<script>1234"]) expect(clientRequestIdOf(bad)).toBeUndefined();
  });
  it("le requestId est toujours de forme serveur : une valeur libre, même valide, n'est jamais reprise", () => {
    const own = newRequestId();
    expect(own).toMatch(/^req_[a-f0-9]{20}$/);
    expect(isServerRequestId(own)).toBe(true);
    expect(serverRequestId(own)).toBe(own);
    for (const forged of ["abc12345", "req_" + "a".repeat(19), "req_" + "g".repeat(20), null, undefined, ""]) {
      const id = serverRequestId(forged);
      expect(id).not.toBe(forged);
      expect(id).toMatch(/^req_[a-f0-9]{20}$/);
      expect(isValidRequestId(id)).toBe(true);
    }
  });
  it("génère des identifiants distincts", () => { expect(newRequestId()).not.toBe(newRequestId()); });
});
