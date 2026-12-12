import { describe, expect, it } from "vitest";
import { memberChangedEmail } from "./member-changed";
import { memberInvitationEmail } from "./member-invitation";

const base = { appUrl: "https://app.exemple.test/", link: "https://app.exemple.test/invitation/TOKEN", days: 7, tenantName: "Agence <Soleil>", inviterName: "Léa", roleLabel: "Analyste", roleSummary: "Lit les dossiers.", mfaRequired: false };
describe("e-mail d'invitation", () => {
  it("gabarit mobile, lien en bouton et en clair, texte brut, échappement", () => {
    const m = memberInvitationEmail(base);
    // objet fixe : ni le nom de l'invitant ni celui de l'espace (libres) n'y figurent
    expect(m.subject).toBe("Invitation à rejoindre un espace NuitSignal");
    expect(m.subject).not.toMatch(/Léa|Soleil/);
    expect(m.text).toContain("Léa vous invite");
    expect(m.html).toContain('name="viewport"');
    expect(m.html).toContain("max-width:480px");
    expect(m.html).toContain("https://app.exemple.test/invitation/TOKEN");
    expect(m.html).not.toContain("<Soleil>");
    expect(m.html).toContain("&lt;Soleil&gt;");
    expect(m.text).toContain("https://app.exemple.test/invitation/TOKEN");
    expect(m.text).toContain("7 jours");
    expect(m.html).not.toMatch(/double authentification/i);
  });
  it("rôle soumis à la MFA : le message le dit", () => {
    const m = memberInvitationEmail({ ...base, mfaRequired: true, days: 1 });
    expect(m.html).toMatch(/double authentification/);
    expect(m.text).toMatch(/double authentification/);
    expect(m.text).toContain("1 jour.");
  });
});
describe("e-mail d'alerte au membre", () => {
  const o = { appUrl: "https://app.exemple.test", when: "12 décembre 2026 à 10:00", tenantName: "Agence", byName: "Léa", name: "Paul" };
  it("changement de rôle : ancien et nouveau rôle, avertissement MFA", () => {
    const m = memberChangedEmail({ ...o, change: "role", roleLabel: "Revenue manager", previousRoleLabel: "Analyste", mfaRequired: true });
    expect(m.subject).toMatch(/rôle/);
    expect(m.text).toContain("« Analyste » à « Revenue manager »");
    expect(m.text).toMatch(/double authentification/);
    expect(m.html).toContain('name="viewport"');
  });
  it("retrait : accès retiré, pas de bouton vers l'application", () => {
    const m = memberChangedEmail({ ...o, change: "removed" });
    expect(m.subject).toMatch(/ne faites plus partie/);
    expect(m.text).toContain("supprimé");
    expect(m.html).not.toContain('class="btn"');
  });
});
