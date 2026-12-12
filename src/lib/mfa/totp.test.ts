import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateSecret, groupSecret, hotp, looksLikeTotpCode, normalizeCode, otpauthUri, stepAt, totpAt, verifyTotp } from "./totp";

// Secret de test de la RFC 6238 (annexe B) : « 12345678901234567890 » en ASCII.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("HOTP (RFC 4226, annexe D)", () => {
  it("retrouve les 10 valeurs de référence", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expected.forEach((code, i) => expect(hotp(Buffer.from("12345678901234567890"), i)).toBe(code));
  });
});

describe("TOTP (RFC 6238, annexe B, SHA-1)", () => {
  // La RFC donne 8 chiffres ; les 6 derniers sont notre code à 6 chiffres (même troncature, modulo 10^6).
  const vectors: [number, string][] = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]];
  it.each(vectors)("à %i s : %s", (t, eight) => {
    expect(totpAt(RFC_SECRET, t * 1000, 8)).toBe(eight);
    expect(totpAt(RFC_SECRET, t * 1000)).toBe(eight.slice(2));
  });
});

describe("base32", () => {
  it("aller-retour, casse et séparateurs ignorés", () => {
    const raw = Buffer.from("secret de test 0123");
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
    expect(base32Decode(groupSecret(base32Encode(raw)).toLowerCase()).equals(raw)).toBe(true);
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI"); // vecteur de la RFC 4648
    expect(() => base32Decode("pas@base32")).toThrow();
  });
  it("génère des secrets de 160 bits, tous différents", () => {
    const a = generateSecret(), b = generateSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(a).not.toBe(b);
  });
});

describe("vérification et fenêtre", () => {
  const now = 1_700_000_000_000, step = stepAt(now);
  const at = (delta: number) => totpAt(RFC_SECRET, now + delta * 30_000);
  it("accepte le pas courant et renvoie son numéro", () => { expect(verifyTotp(RFC_SECRET, at(0), { nowMs: now })).toBe(step); });
  it("tolère un pas d'écart de chaque côté, pas deux", () => {
    expect(verifyTotp(RFC_SECRET, at(-1), { nowMs: now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, at(1), { nowMs: now })).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, at(-2), { nowMs: now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, at(2), { nowMs: now })).toBeNull();
  });
  it("une fenêtre élargie ou nulle est respectée", () => {
    expect(verifyTotp(RFC_SECRET, at(-2), { nowMs: now, window: 2 })).toBe(step - 2);
    expect(verifyTotp(RFC_SECRET, at(-1), { nowMs: now, window: 0 })).toBeNull();
  });
  it("accepte espaces et tirets, refuse tout ce qui n'est pas 6 chiffres", () => {
    const c = at(0);
    expect(verifyTotp(RFC_SECRET, `${c.slice(0, 3)} ${c.slice(3)}`, { nowMs: now })).toBe(step);
    expect(verifyTotp(RFC_SECRET, `${c.slice(0, 3)}-${c.slice(3)}`, { nowMs: now })).toBe(step);
    for (const bad of ["", "12345", "1234567", "abcdef", "12 34 5a"]) expect(verifyTotp(RFC_SECRET, bad, { nowMs: now })).toBeNull();
    expect(looksLikeTotpCode("123 456")).toBe(true);
    expect(looksLikeTotpCode("ABCDE-FGHJK")).toBe(false);
    expect(normalizeCode(" 12-34 56 ")).toBe("123456");
  });
  it("mauvais secret : refusé", () => { expect(verifyTotp(generateSecret(), at(0), { nowMs: now })).toBeNull(); });
});

describe("anti-rejeu", () => {
  const now = 1_700_000_000_000, step = stepAt(now);
  const code = (delta: number) => totpAt(RFC_SECRET, now + delta * 30_000);
  it("un code dont le pas est déjà accepté est refusé", () => {
    expect(verifyTotp(RFC_SECRET, code(0), { nowMs: now, lastUsedStep: step })).toBeNull();
  });
  it("un code plus ancien que le dernier accepté est refusé aussi", () => {
    expect(verifyTotp(RFC_SECRET, code(-1), { nowMs: now, lastUsedStep: step })).toBeNull();
  });
  it("le pas suivant reste utilisable", () => {
    expect(verifyTotp(RFC_SECRET, code(1), { nowMs: now, lastUsedStep: step })).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, code(0), { nowMs: now, lastUsedStep: step - 1 })).toBe(step);
  });
});

describe("URI otpauth", () => {
  it("contient émetteur, compte (encodé), secret et paramètres", () => {
    const uri = otpauthUri({ secret: "ABCDEFGH", account: "léa+test@exemple.fr", issuer: "NuitSignal (staging)" });
    const u = new URL(uri);
    expect(u.protocol).toBe("otpauth:");
    expect(u.host).toBe("totp");
    expect(decodeURIComponent(u.pathname.slice(1))).toBe("NuitSignal (staging):léa+test@exemple.fr");
    expect(u.searchParams.get("secret")).toBe("ABCDEFGH");
    expect(u.searchParams.get("issuer")).toBe("NuitSignal (staging)");
    expect(u.searchParams.get("digits")).toBe("6");
    expect(u.searchParams.get("period")).toBe("30");
  });
});
