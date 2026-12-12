import { describe, expect, it } from "vitest";
import { canUnlinkIdentity } from "./service-rules";
import { DEFAULT_GOOGLE_ISSUER, frenchDayFromIso, isoParisDay, GOOGLE_MESSAGES, googleConfig, googleEnabledFor, IDP_FRESH_MINUTES, isIdpFresh, issuerFromEnv, NOT_CONFIGURED } from "./config";

const ok = { OIDC_GOOGLE_ENABLED: "true", OIDC_GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", OIDC_GOOGLE_CLIENT_SECRET: "s3cret", APP_URL: "https://connect.nuitsignal.rosyops.io" };

describe("configuration Google", () => {
  it("désactivée par défaut, ou sans « true » exact", () => {
    expect(googleConfig({})).toBeNull();
    expect(googleConfig({ ...ok, OIDC_GOOGLE_ENABLED: "false" })).toBeNull();
    expect(googleConfig({ ...ok, OIDC_GOOGLE_ENABLED: "" })).toBeNull();
    expect(googleConfig({ ...ok, OIDC_GOOGLE_ENABLED: "1" })).toBeNull();
    expect(googleConfig({ ...ok, OIDC_GOOGLE_ENABLED: " TRUE " })).not.toBeNull();
  });
  it("identifiants absents, vides ou « non-configure » : masqué même si activé", () => {
    for (const v of [undefined, "", "  ", NOT_CONFIGURED, "Non-Configure"]) {
      expect(googleConfig({ ...ok, OIDC_GOOGLE_CLIENT_ID: v }), String(v)).toBeNull();
      expect(googleConfig({ ...ok, OIDC_GOOGLE_CLIENT_SECRET: v }), String(v)).toBeNull();
    }
  });
  it("URI de redirection : l'origine d'APP_URL + /api/auth/google/callback", () => {
    expect(googleConfig(ok)).toMatchObject({ redirectUri: "https://connect.nuitsignal.rosyops.io/api/auth/google/callback", issuer: DEFAULT_GOOGLE_ISSUER, clientId: ok.OIDC_GOOGLE_CLIENT_ID });
    expect(googleConfig({ ...ok, APP_URL: "https://staging.nuitsignal.rosyops.io/chemin?x=1" })?.redirectUri).toBe("https://staging.nuitsignal.rosyops.io/api/auth/google/callback");
    expect(googleConfig({ ...ok, APP_URL: undefined })?.redirectUri).toBe("http://localhost:3000/api/auth/google/callback");
    expect(googleConfig({ ...ok, OIDC_GOOGLE_ORIGIN: "http://localhost:3000" })?.redirectUri).toBe("http://localhost:3000/api/auth/google/callback");
  });
  it("OIDC_GOOGLE_ORIGIN : acceptée seulement si l'hôte est local, sinon ignorée (APP_URL s'applique)", () => {
    for (const o of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) expect(googleConfig({ ...ok, OIDC_GOOGLE_ORIGIN: o })?.appOrigin, o).toBe(new URL(o).origin);
    for (const o of ["https://evil.example", "http://evil.example:3000", "https://localhost.evil.example", "http://10.0.0.5:3000"]) expect(googleConfig({ ...ok, OIDC_GOOGLE_ORIGIN: o })?.redirectUri, o).toBe("https://connect.nuitsignal.rosyops.io/api/auth/google/callback");
  });
  it("émetteur : Google par défaut ; http seulement vers la machine locale", () => {
    expect(issuerFromEnv({})).toBe(DEFAULT_GOOGLE_ISSUER);
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "" })).toBe(DEFAULT_GOOGLE_ISSUER);
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "n'importe quoi" })).toBe(DEFAULT_GOOGLE_ISSUER);
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "http://evil.example" })).toBe(DEFAULT_GOOGLE_ISSUER);
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "ftp://127.0.0.1" })).toBe(DEFAULT_GOOGLE_ISSUER);
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "http://127.0.0.1:4020" })).toBe("http://127.0.0.1:4020");
    expect(issuerFromEnv({ OIDC_GOOGLE_ISSUER: "https://idp.example/realm/" })).toBe("https://idp.example/realm");
  });
  it("proposé seulement depuis l'adresse d'APP_URL (previews et IP exclues)", () => {
    expect(googleEnabledFor("https://connect.nuitsignal.rosyops.io", ok)).not.toBeNull();
    expect(googleEnabledFor("https://nuit-signal.rosyops.io", ok)).toBeNull(); // preview
    expect(googleEnabledFor("http://127.0.0.1:3000", ok)).toBeNull();
    expect(googleEnabledFor(null, ok)).toBeNull();
    expect(googleEnabledFor("https://connect.nuitsignal.rosyops.io", { ...ok, OIDC_GOOGLE_ENABLED: "false" })).toBeNull();
  });
});

describe("confirmation d'identité chez Google", () => {
  it("fraîche pendant IDP_FRESH_MINUTES", () => {
    const now = Date.now();
    expect(isIdpFresh(null)).toBe(false);
    expect(isIdpFresh(new Date(now - (IDP_FRESH_MINUTES * 60_000 - 1000)), now)).toBe(true);
    expect(isIdpFresh(new Date(now - IDP_FRESH_MINUTES * 60_000), now)).toBe(false);
  });
});

describe("date de la bannière de suppression", () => {
  it("ISO strict reformatée ; tout autre texte est ignoré", () => {
    expect(frenchDayFromIso("2026-12-31")).toBe("31 décembre 2026");
    for (const bad of [undefined, "", "31/12/2026", "2026-13-01", "2026-02-30", "<script>alert(1)</script>", "2026-12-31<b>", "2026-12-31T00:00:00Z", "Il sera supprimé demain"]) expect(frenchDayFromIso(bad), String(bad)).toBeUndefined();
  });
  it("jour de Paris au format ISO", () => { expect(isoParisDay(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01"); });
});

describe("dernier moyen de connexion", () => {
  it("Google seul : refusé ; avec mot de passe, passkey ou autre identité : permis", () => {
    expect(canUnlinkIdentity({ password: false, passkeys: 0, identities: 1 })).toMatchObject({ ok: false });
    expect(canUnlinkIdentity({ password: true, passkeys: 0, identities: 1 })).toEqual({ ok: true });
    expect(canUnlinkIdentity({ password: false, passkeys: 1, identities: 1 })).toEqual({ ok: true });
    expect(canUnlinkIdentity({ password: false, passkeys: 0, identities: 2 })).toEqual({ ok: true });
  });
});

describe("messages de retour", () => {
  it("ne révèlent rien de plus que nécessaire", () => {
    expect(GOOGLE_MESSAGES["email-existant"].text).toContain("Connectez-vous d'abord avec votre mot de passe");
    expect(GOOGLE_MESSAGES["email-existant"].text).not.toMatch(/passkey|Google est lié|déjà lié/);
    expect(Object.hasOwn(GOOGLE_MESSAGES, "__proto__")).toBe(false);
  });
});
