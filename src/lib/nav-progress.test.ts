import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Le magasin est un singleton : chaque test repart d'un module neuf. */
const charger = async () => { vi.resetModules(); return import("./nav-progress"); };
const faux = () => {
  const ecrits: string[] = [];
  const history = {
    pushState: (_d: unknown, _t: string, u?: string | URL | null) => { ecrits.push(`push ${u}`); },
    replaceState: (_d: unknown, _t: string, u?: string | URL | null) => { ecrits.push(`replace ${u}`); },
  } as unknown as History;
  return { history, ecrits };
};
const ICI = "https://app.test/historique?p=1";
const tour = () => new Promise<void>((ok) => queueMicrotask(ok));

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("progression de navigation", () => {
  it("reconnaît la page affichée : l'ancre ne compte pas, les paramètres si", async () => {
    const { isSamePage } = await charger();
    expect(isSamePage("/historique?p=1#journal", ICI)).toBe(true);
    expect(isSamePage("#journal", ICI)).toBe(true);
    expect(isSamePage("/historique?p=2", ICI)).toBe(false);
    expect(isSamePage("/alertes", ICI)).toBe(false);
    expect(isSamePage("https://ailleurs.test/historique?p=1", ICI)).toBe(false);
  });

  it("dure du départ jusqu'à l'écriture de la nouvelle adresse, sans changer l'effet de cette écriture", async () => {
    const nav = await charger();
    const { history, ecrits } = faux();
    const vus: boolean[] = [];
    nav.subscribeNav(() => vus.push(nav.navActive()));
    nav.navStart("/alertes", "push", ICI, history);
    expect(nav.navActive()).toBe(true);
    await tour();
    history.pushState(null, "", "/alertes");
    expect(nav.navActive()).toBe(false);
    expect(ecrits).toEqual(["push /alertes"]);
    await tour();
    expect(vus).toEqual([true, false]);
  });

  it("n'enveloppe l'historique qu'une fois, et prend aussi un remplacement d'adresse", async () => {
    const nav = await charger();
    const { history, ecrits } = faux();
    nav.navStart("/alertes", "push", ICI, history);
    const enveloppe = history.pushState;
    nav.navStart("/rapports", "replace", ICI, history);
    expect(history.pushState).toBe(enveloppe);
    history.replaceState(null, "", "/rapports");
    expect(nav.navActive()).toBe(false);
    expect(ecrits).toEqual(["replace /rapports"]);
  });

  it("ignore un lien vers la page affichée, mais pas un retour en arrière (l'adresse a déjà changé)", async () => {
    const nav = await charger();
    const { history } = faux();
    nav.navStart("/historique?p=1#journal", "push", ICI, history);
    expect(nav.navActive()).toBe(false);
    nav.navStart(ICI, "traverse", ICI, history);
    expect(nav.navActive()).toBe(true);
  });

  it("désigne l'écran attendu quand il change, pas pour des filtres ni un retour en arrière", async () => {
    const nav = await charger();
    const { history } = faux();
    nav.navStart("/dossier/S-1?option=2", "push", ICI, history);
    expect(nav.navTarget()).toBe("/dossier/S-1?option=2");
    history.pushState(null, "", "/dossier/S-1");
    expect(nav.navTarget()).toBeNull();
    nav.navStart("/historique?p=2", "push", ICI, history);
    expect([nav.navActive(), nav.navTarget()]).toEqual([true, null]);
    nav.navStart("/alertes", "traverse", ICI, history);
    expect([nav.navActive(), nav.navTarget()]).toEqual([true, null]);
  });

  it("découvre la page affichée dès qu'on y revient pendant qu'une autre se fait attendre", async () => {
    const nav = await charger();
    const { history } = faux();
    nav.navStart("/dossier/S-1", "push", ICI, history);
    nav.navStart(ICI, "push", ICI, history);
    expect([nav.navActive(), nav.navTarget()]).toEqual([true, null]);
    history.pushState(null, "", ICI);
    expect(nav.navActive()).toBe(false);
  });

  it("abandonne après le délai de garde", async () => {
    const nav = await charger();
    nav.navStart("/alertes", "push", ICI, faux().history);
    vi.advanceTimersByTime(nav.NAV_GIVE_UP_MS - 1);
    expect(nav.navActive()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(nav.navActive()).toBe(false);
  });
});
