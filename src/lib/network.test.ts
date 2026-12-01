import { describe, expect, it } from "vitest";
import { isUnreachable } from "./network";

describe("serveur injoignable", () => {
  it("reconnaît une requête qui n'aboutit pas, quel que soit le navigateur", () => {
    for (const m of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed", "network error"]) expect(isUnreachable(new TypeError(m)), m).toBe(true);
    expect(isUnreachable(new Error("An unexpected response was received from the server."))).toBe(true);
  });
  it("laisse passer les autres erreurs : redirection, erreur du serveur, défaut du code", () => {
    expect(isUnreachable(new Error("NEXT_REDIRECT"))).toBe(false);
    expect(isUnreachable(new TypeError("x is undefined"))).toBe(false);
    expect(isUnreachable(new Error("Failed to fetch"))).toBe(false);
    expect(isUnreachable("Failed to fetch")).toBe(false);
  });
});
