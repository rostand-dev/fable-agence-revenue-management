import { describe, expect, it } from "vitest";
import { generateRecoveryCode, generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode, RECOVERY_CODE_COUNT } from "./recovery";

describe("codes de secours", () => {
  it("dix codes distincts au format XXXXX-XXXXX, sans caractère ambigu", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  });
  it("la saisie est normalisée : casse, espaces et tiret sans importance", () => {
    const c = generateRecoveryCode();
    const canonical = normalizeRecoveryCode(c)!;
    expect(canonical).toHaveLength(10);
    expect(normalizeRecoveryCode(c.toLowerCase())).toBe(canonical);
    expect(normalizeRecoveryCode(c.replace("-", " "))).toBe(canonical);
    expect(normalizeRecoveryCode(canonical)).toBe(canonical);
  });
  it("ce qui ne peut pas être un code est refusé", () => {
    for (const bad of ["", "123456", "ABCDE-FGHJ", "ABCDE-FGHJKL", "ABCDE-FGHJ0", "ABCDE-FGHJI"]) expect(normalizeRecoveryCode(bad)).toBeNull();
  });
  it("hachage stable, dépendant du secret du serveur, jamais le code en clair", () => {
    const canonical = normalizeRecoveryCode(generateRecoveryCode())!;
    const h = hashRecoveryCode(canonical, "secret-a");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(hashRecoveryCode(canonical, "secret-a"));
    expect(h).not.toBe(hashRecoveryCode(canonical, "secret-b"));
    expect(h).not.toContain(canonical);
  });
});
