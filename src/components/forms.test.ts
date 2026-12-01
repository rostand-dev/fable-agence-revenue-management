import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Rendu serveur de React, sans navigateur : l'état de l'envoi et la fin des délais (300 ms, 20 s) sont simulés.
const sim = vi.hoisted(() => ({ pending: false, data: null as FormData | null, isPending: false, delayOver: false, slow: false }));
vi.mock("react-dom", async (load) => ({ ...(await load<typeof import("react-dom")>()), useFormStatus: () => ({ pending: sim.pending, data: sim.data }) }));
vi.mock("react", async (load) => ({ ...(await load<typeof import("react")>()), useActionState: () => [null, () => {}, sim.isPending] }));
vi.mock("./pending", async (load) => ({ ...(await load<typeof import("./pending")>()), useDelayed: (active: boolean, ms?: number) => active && (ms === undefined ? sim.delayOver : sim.slow) }));

import { ActionForm, Submit } from "./forms";
import { LockContext, ScopeContext } from "./pending";

const bouton = (props: Partial<Parameters<typeof Submit>[0]> = {}) => h(Submit, { pendingLabel: "Synchronisation…", icon: "history", ...props, children: "Relire" });
const html = (el: ReactNode) => renderToStaticMarkup(el);

beforeEach(() => { Object.assign(sim, { pending: false, data: null, isPending: false, delayOver: false, slow: false }); });

describe("Submit", () => {
  it("au repos : libellé et icône d'origine, aucun état", () => {
    const out = html(bouton());
    expect(out).toContain("Relire");
    expect(out).not.toMatch(/data-pending|data-hold|disabled=""|od-icon-spin/);
  });
  it("dès l'envoi : bloqué et marqué « en cours », mais encore le même aspect", () => {
    sim.pending = true;
    const out = html(bouton());
    expect(out).toContain('disabled=""');
    expect(out).toContain('data-pending=""');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Relire");
    expect(out).not.toContain("od-icon-spin");
  });
  it("après 300 ms : icône animée et libellé de l'action", () => {
    Object.assign(sim, { pending: true, delayOver: true });
    const out = html(bouton());
    expect(out).toContain("od-icon-spin");
    expect(out).toContain("Synchronisation…");
    expect(out).not.toContain(">Relire<");
  });
  it("après 20 s : dit que l'attente est plus longue que prévu, sauf bouton réduit à son icône", () => {
    Object.assign(sim, { pending: true, delayOver: true, slow: true });
    expect(html(bouton())).toContain("Ça prend plus longtemps que prévu…");
    expect(html(h(Submit, { pendingLabel: "", icon: "logout", ariaLabel: "Se déconnecter", children: null }))).not.toContain("plus longtemps");
  });
  it("ajoute l'icône animée à un bouton qui n'en avait pas", () => {
    Object.assign(sim, { pending: true, delayOver: true });
    expect(html(bouton({ icon: undefined }))).toContain("od-icon-spin");
  });
  it("un autre bouton du même formulaire reste à son libellé et paraît indisponible après le délai", () => {
    Object.assign(sim, { pending: true, delayOver: true, data: new FormData() });
    sim.data!.set("intent", "save");
    const out = html(bouton({ name: "intent", value: "certify" }));
    expect(out).toContain('disabled=""');
    expect(out).not.toMatch(/data-pending|data-hold|od-icon-spin/);
    expect(out).toContain("Relire");
  });
  it("un refus (disabled) n'est jamais présenté comme « en cours »", () => {
    const out = html(bouton({ disabled: true }));
    expect(out).toContain('disabled=""');
    expect(out).not.toMatch(/data-pending|data-hold/);
  });
  it("suit un envoi hors action serveur (formulaire de filtres)", () => {
    sim.delayOver = true;
    expect(html(h(LockContext.Provider, { value: { pending: true, busy: true, hold: false, submitter: null } }, bouton()))).toContain("Synchronisation…");
  });
});

describe("verrouillage d'un formulaire", () => {
  const formulaire = () => h(ActionForm, { action: async () => null, children: [h("input", { key: "i", name: "nom" }), h(Submit, { key: "b", pendingLabel: "Enregistrement…", children: "Enregistrer" })] });

  it("au repos : rien n'est verrouillé", () => {
    const out = html(formulaire());
    expect(out).toContain('<fieldset class="form-lock">');
    expect(out).not.toMatch(/disabled=""|aria-busy|data-pending/);
  });
  it("pendant l'envoi : tous les champs et boutons sont verrouillés, sans changer d'aspect avant 300 ms", () => {
    sim.isPending = true;
    const out = html(formulaire());
    expect(out).toContain('<fieldset class="form-lock" disabled="" data-hold="">');
    expect(out).toContain('aria-busy="true"');
  });
  it("pendant l'action d'un voisin de la carte : verrouillé, sans bouton « en cours »", () => {
    sim.delayOver = true;
    const out = html(h(ScopeContext.Provider, { value: { busy: true, report: () => () => {} } }, formulaire()));
    expect(out).toContain('<fieldset class="form-lock" disabled="">');
    expect(out).not.toMatch(/data-pending|od-icon-spin/);
    expect(out).toContain("Enregistrer");
  });
});
