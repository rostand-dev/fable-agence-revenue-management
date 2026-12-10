import { describe, expect, it } from "vitest";
import { executionAlertBody } from "./execution-alert";

const o = { title: "Écart chez PriceLabs <urgent>", detail: "a & b", link: "https://nuit-signal.example/alertes" };

describe("e-mail d'alerte d'exécution", () => {
  it("contient le lien vers l'écran Alertes et vers la procédure", () => {
    const u = "https://github.com/rostand-dev/fable-agence-revenue-management/blob/main/docs/runbooks/pricelabs-ecriture-en-echec.md";
    const m = executionAlertBody({ ...o, runbookUrl: u });
    expect(m.html).toContain('href="https://nuit-signal.example/alertes"');
    expect(m.html).toContain(`href="${u}"`);
    expect(m.text).toContain(`Procédure à suivre : ${u}`);
    expect(m.html).toContain("&lt;urgent&gt;"); expect(m.html).toContain("a &amp; b");
  });
  it("sans lien de procédure ni adresse publique, rien n'est ajouté", () => {
    const m = executionAlertBody({ ...o, link: "" });
    expect(m.html).not.toContain("href"); expect(m.text).not.toContain("Procédure");
  });
});
