import { describe, expect, it } from "vitest";
import { mfaChangedEmail } from "./mfa-changed";

describe("e-mail d'alerte de double authentification", () => {
  const base = { appUrl: "https://app.exemple.test/", when: "12 décembre 2026 à 10:00", name: "Léa" };
  it("activation : sujet, lien vers la sécurité du compte, gabarit mobile", () => {
    const m = mfaChangedEmail({ ...base, enabled: true });
    expect(m.subject).toMatch(/activée/);
    expect(m.html).toContain('name="viewport"');
    expect(m.html).toContain("max-width:480px");
    expect(m.html).toContain("https://app.exemple.test/parametres/compte#securite");
    expect(m.text).toContain("Bonjour Léa,");
    expect(m.text).toContain("Ce n'est pas vous");
  });
  it("désactivation : message distinct, prénom échappé", () => {
    const m = mfaChangedEmail({ ...base, enabled: false, name: "<b>x</b>" });
    expect(m.subject).toMatch(/désactivée/);
    expect(m.html).not.toContain("<b>x</b>");
    expect(m.html).toContain("&lt;b&gt;");
  });
});
