import { describe, expect, it } from "vitest";
import type { InboxItem } from "./inbox";
import { monthlyKpis } from "./engine/metrics";
import { computeKpi, monthPeriod, nightFactsFromResas } from "./metrics/kpi";
import { groupByProperty, portfolioNet, portfolioOccupation, summarizePortfolio } from "./portfolio-summary";

const cand = (verdict = "APPROVE") => [{ audit: { verdict }, risk: "LOW" }];
const opp = (id: string, propertyId: string, o: Partial<InboxItem> = {}): InboxItem => ({ id, propertyId, playbook: "PB-01", status: "OPEN", veto: false, priority: 1, stayFrom: "2027-03-01", stayTo: "2027-03-05", impactCents: 0, candidates: cand(), selected: 0, ...o });
const P = [{ id: "a", name: "Zèbre", status: "ACTIVE", isDemo: false }, { id: "b", name: "Alpha", status: "ACTIVE", isDemo: true }, { id: "c", name: "Brouillon", status: "ONBOARDING", isDemo: false }];
const T = "2026-12-01";

describe("summarizePortfolio", () => {
  it("totaux : ouverts, vetos, urgents, validation renforcée, garde-fous ; seuls les dossiers ouverts comptent", () => {
    const s = summarizePortfolio(P, [
      opp("1", "a", { veto: true, stayFrom: "2026-12-05", stayTo: "2026-12-08" }),
      opp("2", "a", { candidates: cand("NEEDS_HUMAN") }),
      opp("3", "b", { stayFrom: "2026-12-10", stayTo: "2026-12-12" }),
      opp("4", "b", { status: "DECIDED", veto: true }),
    ], [], T);
    expect(s).toMatchObject({ properties: 3, active: 2, open: 3, vetoes: 1, urgent: 2, reinforced: 1, guarded: 1 });
  });
  it("un dossier d'un logement inconnu n'entre jamais dans les totaux", () => {
    expect(summarizePortfolio(P, [opp("x", "ailleurs", { veto: true })], [], T).open).toBe(0);
  });
  it("lignes triées : veto d'abord, puis urgence, puis volume, puis nom", () => {
    const s = summarizePortfolio(P, [opp("1", "a"), opp("2", "b", { veto: true }), opp("3", "a")], [], T);
    expect(s.rows.map((r) => r.id)).toEqual(["b", "a", "c"]);
    const eq = summarizePortfolio(P, [], [], T);
    expect(eq.rows.map((r) => r.name)).toEqual(["Alpha", "Brouillon", "Zèbre"]);
  });
  it("actions en attente : à exécuter, à vérifier, en échec ; les autres états sont ignorés", () => {
    const acts = ["APPROVED", "APPROVED", "EXECUTED", "FAILED", "CLOSED", "VERIFIED", "REJECTED"].map((status, i) => ({ status, opportunityId: "o" + i }));
    expect(summarizePortfolio(P, [], acts, T).actions).toEqual({ toExecute: 2, toVerify: 1, failed: 1 });
  });
  it("portefeuille vide : tout à zéro, aucune erreur", () => {
    expect(summarizePortfolio([], [], [], T)).toMatchObject({ properties: 0, active: 0, open: 0, rows: [], actions: { toExecute: 0, toVerify: 0, failed: 0 } });
  });
});

describe("portfolioOccupation", () => {
  const resa = (propertyId: string, checkIn: string, checkOut: string, nights: number) => ({ propertyId, channel: "AIRBNB", checkIn, checkOut, nights, grossRoomCents: 10000 * nights, commissionCents: null, paymentFeeCents: null, bookedAt: "2026-01-01", status: "CONFIRMED" });
  const M = ["2026-03"];
  it("deux logements réservés les mêmes nuits : l'occupation reste un taux (jamais plus de 100 %)", () => {
    const o = portfolioOccupation(P, [resa("a", "2026-03-01", "2026-03-11", 10), resa("b", "2026-03-01", "2026-03-11", 10)], M);
    expect(o).toMatchObject({ nights: 20, available: 62, properties: 2 });
    expect(o.rate).toBeCloseTo(20 / 62);
    expect(o.rate!).toBeLessThanOrEqual(1);
  });
  it("sans aucune réservation lue : inconnue (null), jamais 0 %", () => {
    expect(portfolioOccupation(P, [], M).rate).toBeNull();
  });
  it("un logement sans historique ou en saisie n'entre pas dans le dénominateur", () => {
    const o = portfolioOccupation(P, [resa("a", "2026-03-01", "2026-03-11", 10), resa("c", "2026-03-01", "2026-03-11", 10)], M);
    expect(o).toMatchObject({ nights: 10, available: 31, properties: 1 });
  });
});

describe("cas supplémentaires du résumé", () => {
  it("un séjour terminé n'est pas urgent ; la validation renforcée suit l'option retenue, pas une autre candidate", () => {
    const fini = opp("1", "a", { stayFrom: "2026-11-01", stayTo: "2026-11-05" });
    const autre = opp("2", "a", { candidates: [{ audit: { verdict: "APPROVE" }, risk: "LOW" }, { audit: { verdict: "NEEDS_HUMAN" }, risk: "LOW" }], selected: 0 });
    const s = summarizePortfolio(P, [fini, autre], [], T);
    expect(s.urgent).toBe(0);
    expect(s.reinforced).toBe(0);
  });
});

describe("US-124 : réservations limitées aux mois demandés, historique connu à part", () => {
  const r = (propertyId: string, checkIn: string, checkOut: string, nights: number, commissionCents: number | null = 1000) =>
    ({ propertyId, channel: "AIRBNB", checkIn, checkOut, nights, grossRoomCents: 10000 * nights, commissionCents, paymentFeeCents: null, bookedAt: "2025-01-01", status: "CONFIRMED" });
  const M = ["2026-02", "2026-03", "2026-04"];
  // réservations anciennes (hors des trois mois) et réservations des trois mois, sur deux logements ; « c » est en saisie
  const old = [r("a", "2024-05-01", "2024-05-08", 7), r("a", "2025-11-10", "2025-11-14", 4), r("b", "2025-01-02", "2025-01-06", 4)];
  const inWindow = [r("a", "2026-02-27", "2026-03-03", 4), r("a", "2026-04-10", "2026-04-20", 10), r("b", "2026-03-05", "2026-03-09", 4)];
  const inPeriod = (x: { checkIn: string; checkOut: string }) => x.checkOut > "2026-02-01" && x.checkIn < "2026-05-01";
  it("ne charger que les réservations qui touchent la période donne exactement les mêmes occupation et revenu net que l'historique complet", () => {
    const all = [...old, ...inWindow];
    const limited = all.filter(inPeriod), history = new Set(all.map((x) => x.propertyId));
    expect(limited).toEqual(inWindow); // le filtre de dates est bien celui de la requête (arrivée avant la fin, départ après le début)
    expect(portfolioOccupation(P, limited, M, history)).toEqual(portfolioOccupation(P, all, M));
    expect(portfolioNet(P, limited, M, history)).toEqual(portfolioNet(P, all, M));
  });
  it("un logement dont toutes les réservations sont plus anciennes garde son historique : il compte dans les nuits disponibles, sans nuit vendue", () => {
    const all = [...old], limited = all.filter(inPeriod), history = new Set(all.map((x) => x.propertyId));
    expect(limited).toEqual([]);
    const o = portfolioOccupation(P, limited, M, history);
    expect(o).toMatchObject({ nights: 0, properties: 2 });
    expect(o.rate).toBe(0); // vrai zéro : des nuits disponibles, aucune vendue
    expect(portfolioOccupation(P, limited, M, history)).toEqual(portfolioOccupation(P, all, M));
    // sans l'ensemble « historique », le comportement d'origine reste : aucune réservation dans la liste = aucun historique (null, jamais 0 %)
    expect(portfolioOccupation(P, limited, M).rate).toBeNull();
    expect(portfolioNet(P, limited, M).status).toBe("NO_HISTORY");
    expect(portfolioNet(P, limited, M, history).status).toBe("NONE");
  });
  it("un logement en saisie n'entre jamais, même s'il a un historique", () => {
    const history = new Set(["a", "b", "c"]);
    expect(portfolioOccupation(P, inWindow, M, history).properties).toBe(2);
    expect(portfolioNet(P, inWindow, M, history).byProperty).not.toHaveProperty("c");
  });
});

describe("portfolioNet : revenu net et Net RevPAN du portefeuille", () => {
  // 100 € la nuit par défaut ; commission en centimes pour toute la réservation (null = inconnue)
  const r = (propertyId: string, checkIn: string, checkOut: string, nights: number, commissionCents: number | null, o: { status?: string; gross?: number } = {}) =>
    ({ propertyId, channel: "AIRBNB", checkIn, checkOut, nights, grossRoomCents: o.gross ?? 10000 * nights, commissionCents, paymentFeeCents: null, bookedAt: "2026-01-01", status: o.status ?? "CONFIRMED" });
  const M = ["2026-03"];

  it("Net RevPAN = net total ÷ nuits disponibles totales, pas la moyenne des Net RevPAN des logements", () => {
    // a : 10 nuits, net 800 € sur 31 nuits disponibles ; b : 5 nuits à 200 €, net 900 €, 21 nuits bloquées donc 10 disponibles
    const resas = [r("a", "2026-03-01", "2026-03-11", 10, 20000), r("b", "2026-03-01", "2026-03-06", 5, 10000, { gross: 100000 }), r("b", "2026-03-10", "2026-03-31", 21, null, { status: "BLOCKED", gross: 0 })];
    const n = portfolioNet(P, resas, M);
    expect(n).toMatchObject({ status: "COMPLETE", netCents: 80000 + 90000, availableNights: 31 + 10, properties: 2, incomplete: 0 });
    expect(n.netRevpanCents).toBe(Math.round(170000 / 41));
    const moyenne = Math.round((80000 / 31 + 90000 / 10) / 2);
    expect(n.netRevpanCents).not.toBe(moyenne);
  });
  it("mêmes valeurs que les fonctions existantes : computeKpi par logement et monthlyKpis sur un seul mois", () => {
    const resas = [r("a", "2026-03-01", "2026-03-11", 10, 20000), r("b", "2026-03-02", "2026-03-04", 2, 5000)];
    const n = portfolioNet(P, resas, M);
    const k = monthlyKpis(resas.filter((x) => x.propertyId === "a"), M)[0];
    expect(n.byProperty.a.netCents).toBe(k.netCents);
    expect(n.byProperty.a.netRevpanCents).toBe(k.netRevpanCents);
    const { sold, blocked } = nightFactsFromResas(resas.filter((x) => x.propertyId === "b"));
    expect(n.byProperty.b).toMatchObject({ netCents: computeKpi(monthPeriod("2026-03"), sold, blocked).netRoomCents, status: "COMPLETE" });
  });
  it("trois mois : la période affichée va du 1er du premier mois au dernier jour (exclu : lendemain) du dernier", () => {
    const n = portfolioNet(P, [r("a", "2026-02-01", "2026-02-04", 3, 3000)], ["2026-01", "2026-02", "2026-03"]);
    expect(n.period).toEqual({ from: "2026-01-01", to: "2026-04-01" });
    expect(n.availableNights).toBe(31 + 28 + 31);
    expect(n.netCents).toBe(27000);
  });
  it("commission inconnue sur une partie des nuits : net partiel (somme du connu), Net RevPAN inconnu, jamais complété par un zéro", () => {
    const n = portfolioNet(P, [r("a", "2026-03-01", "2026-03-06", 5, 10000), r("b", "2026-03-01", "2026-03-06", 5, null)], M);
    expect(n).toMatchObject({ status: "PARTIAL", netCents: 40000, incomplete: 1 });
    expect(n.netRevpanCents).toBeNull();
    expect(n.byProperty.b).toMatchObject({ netCents: null, netRevpanCents: null, status: "UNKNOWN" });
  });
  it("commission inconnue partout : net et Net RevPAN null (inconnu, pas 0 €)", () => {
    const n = portfolioNet(P, [r("a", "2026-03-01", "2026-03-06", 5, null)], M);
    expect(n).toMatchObject({ status: "UNKNOWN", netCents: null, netRevpanCents: null });
  });
  it("aucune réservation lue, ou seulement des logements en saisie : NO_HISTORY, tout à null", () => {
    expect(portfolioNet(P, [], M)).toMatchObject({ status: "NO_HISTORY", netCents: null, netRevpanCents: null, properties: 0, availableNights: 0 });
    expect(portfolioNet(P, [r("c", "2026-03-01", "2026-03-06", 5, 10000)], M).status).toBe("NO_HISTORY");
  });
  it("logement observé sans réservation : absent de byProperty, sans effet sur les autres ; regroupement par Map identique au tableau", () => {
    const resas = [r("a", "2026-03-01", "2026-03-11", 10, 20000)];
    const n = portfolioNet(P, resas, M); // « b » est observé (ACTIVE) mais n'a aucune réservation
    expect(n.byProperty.b).toBeUndefined();
    expect(n).toMatchObject({ status: "COMPLETE", properties: 1 });
    expect(portfolioNet(P, groupByProperty(resas), M)).toEqual(n);
    expect(portfolioOccupation(P, groupByProperty(resas), M)).toEqual(portfolioOccupation(P, resas, M));
  });
  it("réservations lues mais aucune nuit vendue sur la période : « — » (NONE), pas un 0 € affiché ; le logement sans historique n'entre pas", () => {
    const n = portfolioNet(P, [r("a", "2025-06-01", "2025-06-04", 3, 3000)], M);
    expect(n).toMatchObject({ status: "NONE", netCents: null, netRevpanCents: null, properties: 1 });
    expect(n.byProperty.a.netCents).toBeNull();
    expect(n.byProperty.b).toBeUndefined();
  });
  it("un logement sans vente dans un portefeuille qui vend : ses nuits disponibles comptent au dénominateur (vrai zéro)", () => {
    const n = portfolioNet(P, [r("a", "2026-03-01", "2026-03-11", 10, 20000), r("b", "2025-06-01", "2025-06-04", 3, 3000)], M);
    expect(n.status).toBe("COMPLETE");
    expect(n.netRevpanCents).toBe(Math.round(80000 / 62));
  });
});
