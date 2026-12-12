import { describe, expect, it } from "vitest";
import { DEFAULT_MFA_ISSUER, isMfaFresh, MFA_FRESH_MINUTES, mfaIssuerFromEnv } from "./policy";

describe("MFA_ISSUER_NAME", () => {
  it("absent, vide ou espaces : « NuitSignal », jamais une valeur vide", () => {
    for (const v of [undefined, "", "   ", ":::", "\n"]) expect(mfaIssuerFromEnv(v)).toBe(DEFAULT_MFA_ISSUER);
  });
  it("garde le nom choisi, sans deux-points ni saut de ligne, 60 caractères au plus", () => {
    expect(mfaIssuerFromEnv("NuitSignal (staging)")).toBe("NuitSignal (staging)");
    expect(mfaIssuerFromEnv(" Mon: agence \n")).toBe("Mon agence");
    expect(mfaIssuerFromEnv("x".repeat(100))).toHaveLength(60);
  });
});

describe("fraîcheur du second facteur", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  it("récent : vrai ; ancien ou absent : faux", () => {
    expect(isMfaFresh(new Date(now - 60_000), now)).toBe(true);
    expect(isMfaFresh(new Date(now - MFA_FRESH_MINUTES * 60_000), now)).toBe(false);
    expect(isMfaFresh(null, now)).toBe(false);
    expect(isMfaFresh(undefined, now)).toBe(false);
  });
});
