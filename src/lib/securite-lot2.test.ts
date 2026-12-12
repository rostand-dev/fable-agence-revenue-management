import { describe, expect, it } from "vitest";
import { blockingProblems, startupProblems } from "@/lib/startup-checks";
import { absoluteHoursFromEnv, pastAbsoluteLimit, restoredSessionRefusal } from "@/lib/session-policy";
import { hmacSecret } from "@/lib/secret";

const prod = { NODE_ENV: "production", APP_SECRET: "a".repeat(40), APP_URL: "https://nuitsignal.example", DATABASE_URL: "postgresql://u:solide-mdp-123@db:5432/n" };

describe("contrôles au démarrage (SEC-004)", () => {
  it("rien hors production", () => expect(startupProblems({ NODE_ENV: "development" })).toEqual([]));
  it("configuration saine : aucun problème", () => expect(startupProblems(prod)).toEqual([]));
  it("APP_SECRET absent, court ou public : erreur bloquante", () => {
    for (const secret of [undefined, "", "court", "secret_local_a_remplacer_0123456789", "nuitsignal-dev"]) {
      const p = startupProblems({ ...prod, APP_SECRET: secret });
      expect(p.some((x) => x.level === "error"), String(secret)).toBe(true);
      expect(blockingProblems(p, {})).not.toHaveLength(0);
    }
  });
  it("STARTUP_CHECKS=warn lève le blocage mais le problème reste signalé", () => {
    const p = startupProblems({ ...prod, APP_SECRET: "nuitsignal-dev" });
    expect(blockingProblems(p, { STARTUP_CHECKS: "warn" })).toEqual([]);
    expect(p.length).toBeGreaterThan(0);
  });
  it("secret de 16 à 31 caractères, APP_URL en http, mot de passe de base public : avertissements seulement", () => {
    const p = startupProblems({ ...prod, APP_SECRET: "b".repeat(20), APP_URL: "http://x.test", DATABASE_URL: "postgresql://u:nuitsignal_local@db/n" });
    expect(p.map((x) => x.level)).toEqual(["warning", "warning", "warning"]);
    expect(blockingProblems(p, {})).toEqual([]);
  });
  it("hmacSecret : refuse en production sans APP_SECRET, repli de confort ailleurs", () => {
    expect(() => hmacSecret({ NODE_ENV: "production" })).toThrow(/APP_SECRET/);
    expect(hmacSecret({ NODE_ENV: "test" })).toBe("nuitsignal-dev");
    expect(hmacSecret({ NODE_ENV: "production", APP_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
  });
});

describe("durée de vie absolue de session (SEC-012)", () => {
  it("SESSION_ABSOLUTE_HOURS : 24 par défaut, bornes 1 à 720", () => {
    expect(absoluteHoursFromEnv(undefined)).toBe(24);
    for (const v of ["", "0", "0.5", "721", "abc"]) expect(absoluteHoursFromEnv(v), v).toBe(24);
    expect(absoluteHoursFromEnv("12")).toBe(12);
    expect(absoluteHoursFromEnv("720")).toBe(720);
  });
  it("une session de plus de 24 h est échue même active", () => {
    const now = Date.now();
    expect(pastAbsoluteLimit(new Date(now - 23 * 3_600_000), now, 24)).toBe(false);
    expect(pastAbsoluteLimit(new Date(now - 24 * 3_600_000), now, 24)).toBe(true);
  });
});

describe("session rétablie par « Rester connecté » (SEC-005)", () => {
  it("refusée pour un geste à effet réel ; acceptée si mot de passe, Google ou second facteur a été vu", () => {
    const base = { passwordVerified: false, idpVerifiedAt: null, mfaVerifiedAt: null };
    expect(restoredSessionRefusal(base, "exécuter une action")?.error).toMatch(/exécuter une action.*nouvelle session/);
    expect(restoredSessionRefusal({ ...base, passwordVerified: true }, "x")).toBeNull();
    expect(restoredSessionRefusal({ ...base, idpVerifiedAt: new Date() }, "x")).toBeNull();
    expect(restoredSessionRefusal({ ...base, mfaVerifiedAt: new Date() }, "x")).toBeNull();
  });
});

describe("compte de démonstration et STARTUP_CHECKS=warn", () => {
  it("la démo reçoit un message adapté (pas d'invitation à se reconnecter avec un mot de passe qu'elle n'a pas)", () => {
    const r = restoredSessionRefusal({ passwordVerified: false, idpVerifiedAt: null, mfaVerifiedAt: null, isDemo: true }, "exécuter une action");
    expect(r?.error).toMatch(/démonstration/);
    expect(r?.error).not.toMatch(/mot de passe/);
  });
  it("hmacSecret : STARTUP_CHECKS=warn permet le repli de confort même en production", () => {
    expect(hmacSecret({ NODE_ENV: "production", STARTUP_CHECKS: "warn" })).toBe("nuitsignal-dev");
  });
});
