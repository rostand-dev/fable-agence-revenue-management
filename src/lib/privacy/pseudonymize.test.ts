import { describe, expect, it } from "vitest";
import { isPseudonym, kindOfKey, pseudonym, scrubTravellerPayload } from "./pseudonymize";
import { ACCOUNT_DELETION_GRACE_DAYS, accountPurgeAt, daysUntilPurge, isPastRetention, pseudonymizationDue, retentionCutoff, retentionMode } from "./retention";

const SECRET = "secret-de-test-0123456789";

describe("pseudonyme", () => {
  it("est déterministe : même valeur, même clé, même nature → même pseudonyme", () => {
    expect(pseudonym("Marie Dupont", "name", SECRET)).toBe(pseudonym("Marie Dupont", "name", SECRET));
  });
  it("ne dépend ni de la casse ni des espaces superflus (nom, e-mail), ni de la mise en forme d'un téléphone", () => {
    expect(pseudonym("  marie   DUPONT ", "name", SECRET)).toBe(pseudonym("Marie Dupont", "name", SECRET));
    expect(pseudonym("Marie@Exemple.FR", "email", SECRET)).toBe(pseudonym("marie@exemple.fr", "email", SECRET));
    expect(pseudonym("+33 6 12 34 56 78", "phone", SECRET)).toBe(pseudonym("+33612345678", "phone", SECRET));
  });
  it("sépare les valeurs, les natures et les clés", () => {
    expect(pseudonym("a", "name", SECRET)).not.toBe(pseudonym("b", "name", SECRET));
    expect(pseudonym("a", "name", SECRET)).not.toBe(pseudonym("a", "email", SECRET));
    expect(pseudonym("a", "name", SECRET)).not.toBe(pseudonym("a", "name", SECRET + "x"));
  });
  it("est irréversible : forme fixe, ne contient rien de la valeur, indépendant de sa longueur", () => {
    for (const v of ["Marie Dupont", "marie@exemple.fr", "+33612345678", "x".repeat(500)]) {
      const p = pseudonym(v, "text", SECRET);
      expect(p).toMatch(/^ps_[0-9a-f]{24}$/);
      expect(p).toHaveLength(27);
      expect(p.toLowerCase()).not.toContain(v.toLowerCase().slice(0, 4));
    }
  });
  it("refuse de travailler sans clé sûre", () => {
    expect(() => pseudonym("a", "name", "")).toThrow(/APP_SECRET/);
    expect(() => pseudonym("a", "name", "court")).toThrow(/APP_SECRET/);
  });
  it("devine la nature d'une clé", () => {
    expect([kindOfKey("guest_email"), kindOfKey("phone"), kindOfKey("guest_name"), kindOfKey("passport_number")]).toEqual(["email", "phone", "name", "text"]);
  });
});

const RAW = { id: 12, checkin: "2022-03-01", checkout: "2022-03-05", nights: 4, total_price: 480.5, platform_name: "Airbnb", guests_count: 3,
  guest: { first_name: "Marie", last_name: "Dupont", email: "marie@exemple.fr", phone: "+33 6 12 34 56 78" }, guest_name: "Marie Dupont", price_details: [{ type: "cleaning_fee", label: "Ménage", total: 40 }] };

describe("pseudonymisation d'une charge utile", () => {
  it("remplace l'identité, garde montants, dates, nuits, canal et compteurs", () => {
    const { value, changed } = scrubTravellerPayload(RAW, { secret: SECRET });
    expect(changed).toBe(5);
    expect(value).toMatchObject({ id: 12, checkin: "2022-03-01", checkout: "2022-03-05", nights: 4, total_price: 480.5, platform_name: "Airbnb", guests_count: 3, price_details: RAW.price_details });
    expect(isPseudonym(value.guest_name)).toBe(true);
    expect(isPseudonym((value.guest as any).email)).toBe(true);
    expect(JSON.stringify(value)).not.toMatch(/Marie|Dupont|exemple\.fr|12 34/);
    // le même nom donne le même pseudonyme d'un champ à l'autre
    expect(value.guest_name).toBe(pseudonym("Marie Dupont", "name", SECRET));
  });
  it("est idempotent : un second passage ne change plus rien", () => {
    const once = scrubTravellerPayload(RAW, { secret: SECRET });
    const twice = scrubTravellerPayload(once.value, { secret: SECRET });
    expect(twice.changed).toBe(0);
    expect(twice.value).toEqual(once.value);
  });
  it("ne modifie pas l'entrée", () => {
    const copy = JSON.parse(JSON.stringify(RAW));
    scrubTravellerPayload(RAW, { secret: SECRET });
    expect(RAW).toEqual(copy);
  });
  it("sans clé : masque au lieu de pseudonymiser, sans jamais conserver la valeur", () => {
    const { value } = scrubTravellerPayload({ guest_name: "Marie Dupont" });
    expect(JSON.stringify(value)).not.toContain("Marie");
  });
  it("une charge utile sans identité est rendue telle quelle (0 modification)", () => {
    const clean = { id: 1, checkin: "2022-03-01", nights: 2, total_price: 100 };
    expect(scrubTravellerPayload(clean, { secret: SECRET })).toEqual({ value: clean, changed: 0 });
  });
  it("au-delà de la profondeur analysée, la valeur est masquée au lieu de passer telle quelle (et le masque est stable)", () => {
    let deep: any = { guest_email: "cache@exemple.fr", note: "Marie Dupont" };
    for (let i = 0; i < 20; i++) deep = { n: deep };
    const r = scrubTravellerPayload({ montant: 12, imbrique: deep }, { secret: SECRET });
    expect(JSON.stringify(r.value)).not.toMatch(/cache@exemple|Marie|Dupont/);
    expect(JSON.stringify(r.value)).toContain("[donnée personnelle masquée]");
    expect(r.changed).toBeGreaterThan(0);
    expect((r.value as any).montant).toBe(12);
    expect(scrubTravellerPayload(r.value, { secret: SECRET }).changed).toBe(0); // idempotent
  });
  it("maskText : nettoie aussi les e-mails et téléphones d'un texte libre, pas sans l'option", () => {
    const txt = { error: "échec pour marie@exemple.fr, tél. +33 6 12 34 56 78" };
    expect(scrubTravellerPayload(txt, { secret: SECRET }).changed).toBe(0);
    const r = scrubTravellerPayload(txt, { secret: SECRET, maskText: true });
    expect(r.changed).toBe(1);
    expect(r.value.error).not.toMatch(/exemple|12 34/);
  });
});

describe("échéances de conservation", () => {
  it("trois ans jour pour jour après le départ", () => {
    expect(pseudonymizationDue("2023-06-15")).toBe("2026-06-15");
    expect(isPastRetention("2023-06-15", "2026-06-14")).toBe(false);
    expect(isPastRetention("2023-06-15", "2026-06-15")).toBe(true);
  });
  it("un départ un 29 février ne fait jamais avancer l'échéance : 1er mars", () => {
    expect(pseudonymizationDue("2024-02-29")).toBe("2027-03-01");
    expect(isPastRetention("2024-02-29", "2027-02-28")).toBe(false);
    expect(isPastRetention("2024-02-29", "2027-03-01")).toBe(true);
  });
  it("la date limite d'un jour donné est cohérente avec l'échéance de chaque séjour (autour du 29 février)", () => {
    for (const today of ["2027-02-28", "2027-03-01", "2028-02-28", "2028-02-29", "2028-03-01", "2026-12-10"]) {
      const cutoff = retentionCutoff(today);
      for (let k = -3; k <= 3; k++) {
        const co = new Date(Date.parse(cutoff + "T00:00:00Z") + k * 86_400_000).toISOString().slice(0, 10);
        expect(co <= cutoff, `${today} ${co}`).toBe(isPastRetention(co, today));
      }
    }
    expect(retentionCutoff("2026-12-10")).toBe("2023-12-10");
  });
  it("purge d'un compte : 30 jours après la demande", () => {
    const asked = new Date("2026-12-10T09:00:00Z");
    expect(ACCOUNT_DELETION_GRACE_DAYS).toBe(30);
    expect(accountPurgeAt(asked).toISOString()).toBe("2027-01-09T09:00:00.000Z");
    expect(daysUntilPurge(accountPurgeAt(asked), asked)).toBe(30);
    expect(daysUntilPurge(accountPurgeAt(asked), new Date("2027-01-09T09:00:01Z"))).toBe(0);
  });
  it("mode : rapport seul par défaut, valeur inconnue jamais prise pour une activation", () => {
    expect(retentionMode(undefined)).toEqual({ mode: "report", invalid: false });
    expect(retentionMode("")).toEqual({ mode: "report", invalid: false });
    expect(retentionMode(" Active ")).toEqual({ mode: "active", invalid: false });
    expect(retentionMode("true")).toEqual({ mode: "report", invalid: true });
    expect(retentionMode("on")).toEqual({ mode: "report", invalid: true });
  });
});
