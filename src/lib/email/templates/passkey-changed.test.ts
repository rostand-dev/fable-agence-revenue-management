import { describe, expect, it } from "vitest";
import { passkeyChangedEmail } from "./passkey-changed";

describe("e-mail d'alerte de passkey", () => {
  const base = { appUrl: "https://app.exemple.test/", when: "12 décembre 2026 à 10:00", passkeyName: "Téléphone de Léa", name: "Léa" };
  it("ajout : sujet, nom de la passkey, lien vers la sécurité, gabarit mobile", () => {
    const m = passkeyChangedEmail({ ...base, change: "added" });
    expect(m.subject).toMatch(/ajoutée/);
    expect(m.html).toContain('name="viewport"');
    expect(m.html).toContain("max-width:480px");
    expect(m.html).toContain("Téléphone de Léa");
    expect(m.html).toContain("https://app.exemple.test/parametres/compte#securite");
    expect(m.text).toContain("Bonjour Léa,");
    expect(m.text).toContain("Ce n'est pas vous");
  });
  it("retrait : message distinct, nom échappé", () => {
    const m = passkeyChangedEmail({ ...base, change: "removed", passkeyName: "<img src=x>" });
    expect(m.subject).toMatch(/retirée/);
    expect(m.html).not.toContain("<img src=x>");
    expect(m.html).toContain("&lt;img");
  });
});
