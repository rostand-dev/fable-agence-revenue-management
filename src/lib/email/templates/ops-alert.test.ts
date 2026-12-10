import { describe, expect, it } from "vitest";
import { opsAlertEmail } from "./ops-alert";

const base = { appUrl: "https://nuit-signal.example", severity: "CRITICAL" as const, title: "Tâche planifiée en retard : Planificateur", detail: "Aucun passage réussi depuis 40 min, pour une cadence de 15 min.", openedAt: new Date("2026-12-10T08:30:00Z") };

describe("e-mail d'alerte d'exploitation", () => {
  it("utilise le gabarit responsive commun, avec bouton vers l'écran de santé", () => {
    const m = opsAlertEmail(base);
    expect(m.subject).toBe("[NuitSignal exploitation] Alerte critique : Tâche planifiée en retard : Planificateur");
    expect(m.html).toContain('name="viewport"');
    expect(m.html).toContain("@media only screen and (max-width:480px)");
    expect(m.html).toContain('href="https://nuit-signal.example/parametres/sante"');
    expect(m.html).toContain("Alerte critique : à traiter sans attendre.");
    expect(m.text).toContain("https://nuit-signal.example/parametres/sante");
  });
  it("rappel et alerte non critique", () => {
    const m = opsAlertEmail({ ...base, severity: "WARNING", reminder: true });
    expect(m.subject).toContain("Rappel : Alerte :");
    expect(m.html).toContain("rappel : toujours ouverte");
    expect(m.html).not.toContain("à traiter sans attendre");
  });
  it("échappe le HTML et fonctionne sans adresse publique", () => {
    const m = opsAlertEmail({ ...base, appUrl: "", title: "<b>x</b>", detail: "a & b" });
    expect(m.html).not.toContain("<b>x</b>"); expect(m.html).toContain("&lt;b&gt;x&lt;/b&gt;"); expect(m.html).toContain("a &amp; b");
    expect(m.html).not.toContain("parametres/sante");
  });
  it("ajoute le lien vers la procédure quand il est connu, échappé, en HTML et en texte", () => {
    const u = "https://github.com/rostand-dev/fable-agence-revenue-management/blob/main/docs/runbooks/tache-planifiee-en-retard.md";
    const m = opsAlertEmail({ ...base, runbookUrl: u });
    expect(m.html).toContain(`href="${u}"`);
    expect(m.text).toContain(`Procédure à suivre : ${u}`);
    expect(opsAlertEmail({ ...base, runbookUrl: 'https://x/?a=1&b="2"' }).html).toContain("a=1&amp;b=&quot;2&quot;");
    expect(opsAlertEmail(base).html).not.toContain("Procédure à suivre");
  });
});
