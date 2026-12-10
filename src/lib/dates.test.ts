import { describe, expect, it } from "vitest";
import { addDays, todayISO } from "./dates";

describe("todayISO : jour civil de Paris (formateur créé une seule fois, US-124)", () => {
  it("passe au lendemain à minuit, heure de Paris, été comme hiver", () => {
    expect(todayISO(new Date("2026-07-14T21:59:59Z"))).toBe("2026-07-14"); // 23 h 59 en été (UTC+2)
    expect(todayISO(new Date("2026-07-14T22:00:00Z"))).toBe("2026-07-15");
    expect(todayISO(new Date("2026-12-10T22:59:59Z"))).toBe("2026-12-10"); // 23 h 59 en hiver (UTC+1)
    expect(todayISO(new Date("2026-12-10T23:00:00Z"))).toBe("2026-12-11");
  });
  it("appels répétés : toujours le même résultat pour le même instant, format AAAA-MM-JJ", () => {
    const d = new Date("2027-01-01T00:30:00Z");
    for (let i = 0; i < 3; i++) expect(todayISO(d)).toBe("2027-01-01");
    expect(todayISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("addDays traverse les fins de mois et d'année", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
});
