import { describe, expect, it } from "vitest";
import { canRemovePasskey, cleanPasskeyName, DEFAULT_RP_NAME, isValidRpId, originFitsRp, originsFromEnv, passkeysEnabledFor, requestOrigin, rpIdFromEnv, rpNameFromEnv, webauthnConfig } from "./config";

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

describe("WEBAUTHN_RP_ID", () => {
  it("défaut : le nom d'hôte d'APP_URL, sans port ; jamais vide", () => {
    expect(rpIdFromEnv({ APP_URL: "https://connect.nuitsignal.rosyops.io" })).toBe("connect.nuitsignal.rosyops.io");
    expect(rpIdFromEnv({ APP_URL: "http://localhost:3000" })).toBe("localhost");
    expect(rpIdFromEnv({})).toBe("localhost");
    expect(rpIdFromEnv({ APP_URL: "n'importe quoi" })).toBe("localhost");
  });
  it("valeur propre : normalisée ; invalide (IP, port, schéma, espaces) : retour au défaut", () => {
    expect(rpIdFromEnv({ WEBAUTHN_RP_ID: " NuitSignal.RosyOps.io ", APP_URL: "https://x.test" })).toBe("nuitsignal.rosyops.io");
    for (const bad of ["", "   ", "10.0.0.1", "exemple.test:3000", "https://exemple.test", "a b", "-x.test"]) expect(rpIdFromEnv({ WEBAUTHN_RP_ID: bad, APP_URL: "https://defaut.test" }), bad).toBe("defaut.test");
    expect(isValidRpId("127.0.0.1")).toBe(false);
    expect(isValidRpId("localhost")).toBe(true);
  });
});

describe("WEBAUTHN_ORIGINS", () => {
  it("défaut : l'origine d'APP_URL", () => {
    expect(originsFromEnv({ APP_URL: "https://connect.nuitsignal.rosyops.io/chemin" })).toEqual(["https://connect.nuitsignal.rosyops.io"]);
    expect(originsFromEnv({})).toEqual(["http://localhost:3000"]);
    expect(originsFromEnv({ WEBAUTHN_ORIGINS: " , ,", APP_URL: "https://a.test" })).toEqual(["https://a.test"]);
  });
  it("liste séparée par des virgules : normalisée, sans doublon, sans valeur invalide", () => {
    expect(originsFromEnv({ WEBAUTHN_ORIGINS: "https://a.test/, https://b.test:8443 ,https://a.test,ftp://x.test,pas une url" })).toEqual(["https://a.test", "https://b.test:8443"]);
  });
});

describe("nom et configuration", () => {
  it("WEBAUTHN_RP_NAME : défaut « NuitSignal », jamais vide", () => {
    for (const v of [undefined, "", "  ", "\n"]) expect(rpNameFromEnv({ WEBAUTHN_RP_NAME: v })).toBe(DEFAULT_RP_NAME);
    expect(rpNameFromEnv({ WEBAUTHN_RP_NAME: " Mon  agence " })).toBe("Mon agence");
    expect(rpNameFromEnv({ WEBAUTHN_RP_NAME: "x".repeat(90) })).toHaveLength(60);
  });
  it("sans aucune variable : configuration locale complète", () => {
    expect(webauthnConfig({})).toEqual({ rpId: "localhost", rpName: "NuitSignal", origins: ["http://localhost:3000"] });
  });
});

describe("origine et domaine", () => {
  it("l'origine dépend du RP ID (même hôte ou sous-domaine), en https ou sur localhost", () => {
    expect(originFitsRp("https://connect.nuitsignal.rosyops.io", "nuitsignal.rosyops.io")).toBe(true);
    expect(originFitsRp("https://nuitsignal.rosyops.io", "nuitsignal.rosyops.io")).toBe(true);
    expect(originFitsRp("https://nuit-signal.rosyops.io", "nuitsignal.rosyops.io")).toBe(false); // preview
    expect(originFitsRp("https://evilnuitsignal.rosyops.io", "nuitsignal.rosyops.io")).toBe(false);
    expect(originFitsRp("http://connect.nuitsignal.rosyops.io", "nuitsignal.rosyops.io")).toBe(false); // pas de https
    expect(originFitsRp("http://localhost:3000", "localhost")).toBe(true);
  });
  const cfg = { rpId: "nuitsignal.rosyops.io", rpName: "NuitSignal", origins: ["https://connect.nuitsignal.rosyops.io", "https://staging.nuitsignal.rosyops.io"] };
  it("passkeys offertes seulement depuis une origine listée", () => {
    expect(passkeysEnabledFor("https://connect.nuitsignal.rosyops.io", cfg)).toBe(true);
    expect(passkeysEnabledFor("https://nuit-signal.rosyops.io", cfg)).toBe(false);
    expect(passkeysEnabledFor("https://autre.nuitsignal.rosyops.io", cfg)).toBe(false); // sous le domaine, mais non listée
    expect(passkeysEnabledFor(null, cfg)).toBe(false);
    expect(passkeysEnabledFor("n'importe quoi", cfg)).toBe(false);
  });
  it("origine de la requête : en-têtes du proxy en priorité, http local par défaut", () => {
    expect(requestOrigin(h({ "x-forwarded-host": "connect.nuitsignal.rosyops.io", "x-forwarded-proto": "https", host: "10.0.0.5:3000" }))).toBe("https://connect.nuitsignal.rosyops.io");
    expect(requestOrigin(h({ host: "localhost:3000" }))).toBe("http://localhost:3000");
    expect(requestOrigin(h({ host: "127.0.0.1:3000" }))).toBe("http://127.0.0.1:3000");
    expect(requestOrigin(h({ host: "app.test" }), { APP_URL: "https://app.test" })).toBe("https://app.test");
    expect(requestOrigin(h({}))).toBeNull();
  });
});

describe("noms et retrait", () => {
  it("nom de passkey : nettoyé, borné, défaut si vide", () => {
    expect(cleanPasskeyName("  Mon   téléphone\n", "Défaut")).toBe("Mon téléphone");
    expect(cleanPasskeyName("   ", "Défaut")).toBe("Défaut");
    expect(cleanPasskeyName(null, "Défaut")).toBe("Défaut");
    expect(cleanPasskeyName("y".repeat(100), "D")).toHaveLength(60);
  });
  it("la dernière passkey d'un compte sans mot de passe ne se retire pas", () => {
    expect(canRemovePasskey({ hasPassword: false, passkeys: 1 }).ok).toBe(false);
    expect(canRemovePasskey({ hasPassword: false, passkeys: 2 }).ok).toBe(true);
    expect(canRemovePasskey({ hasPassword: true, passkeys: 1 }).ok).toBe(true);
  });
});
