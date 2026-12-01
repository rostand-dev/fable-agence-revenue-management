import { describe, expect, it } from "vitest";
import { parseAmountCents } from "./input";

describe("montant saisi à la main", () => {
  it("accepte virgule, point, espaces et symbole", () => {
    expect([["35,82", 3582], ["35.8", 3580], [" 1 234,50 € ", 123450], ["0", 0], ["1 200", 120000]].map(([t]) => parseAmountCents(String(t)))).toEqual([3582, 3580, 123450, 0, 120000]);
  });
  it("refuse ce qui n'est pas un montant positif à deux décimales au plus", () => {
    for (const t of ["", "-3", "3,456", "douze", "3,5,0", "1e3", "12345678", "€"]) expect(parseAmountCents(t), t).toBeNull();
  });
});
