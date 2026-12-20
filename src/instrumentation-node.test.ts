import { describe, expect, it } from "vitest";
import { migrationRetryDelayMs } from "./instrumentation-node";

describe("reprise des migrations au démarrage", () => {
  it("attend 5 s, 10 s, 20 s… puis plafonne à 5 minutes", () => {
    expect([1, 2, 3, 4].map(migrationRetryDelayMs)).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(migrationRetryDelayMs(7)).toBe(300_000);
    expect(migrationRetryDelayMs(50)).toBe(300_000);
  });
  it("ne descend jamais sous 5 s, même avec un numéro de tentative invalide", () => {
    expect(migrationRetryDelayMs(0)).toBe(5_000);
    expect(migrationRetryDelayMs(-3)).toBe(5_000);
  });
});
