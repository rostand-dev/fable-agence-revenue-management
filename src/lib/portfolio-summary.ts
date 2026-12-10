import { addDays } from "@/lib/dates";
import { monthlyKpis } from "@/lib/engine/metrics";
import { computeKpi, monthPeriod, nightFactsFromResas, type KpiPeriod, type NetStatus } from "@/lib/metrics/kpi";
import type { Resa } from "@/lib/engine/types";
import { reinforcedNeeded, urgent, guarded, type InboxItem } from "@/lib/inbox";

export type PropertyLite = { id: string; name: string; status: string; isDemo: boolean };
export type ActionLite = { status: string; opportunityId: string };

export type PropertyRow = { id: string; name: string; status: string; isDemo: boolean; open: number; vetoes: number; urgent: number };
export type PortfolioSummary = {
  properties: number;
  /** logements réellement observés (hors saisie en cours) */
  active: number;
  open: number; vetoes: number; urgent: number; reinforced: number; guarded: number;
  /** Actions du circuit qui attendent quelqu'un : à exécuter (approuvées), à vérifier (exécutées), en échec. */
  actions: { toExecute: number; toVerify: number; failed: number };
  rows: PropertyRow[];
};

/** Agrège le portefeuille. Les dossiers ouverts sont supposés classés par priorité (`rows` garde l'ordre des logements, puis tri par veto et dossiers). */
export function summarizePortfolio(props: PropertyLite[], opps: InboxItem[], actions: ActionLite[], today: string): PortfolioSummary {
  const open = opps.filter((o) => o.status === "OPEN");
  const known = new Set(props.map((p) => p.id));
  const mine = open.filter((o) => known.has(o.propertyId)); // jamais de dossier orphelin dans les totaux
  const rows = props.map((p) => {
    const os = mine.filter((o) => o.propertyId === p.id);
    return { id: p.id, name: p.name, status: p.status, isDemo: p.isDemo, open: os.length, vetoes: os.filter((o) => o.veto).length, urgent: os.filter((o) => urgent(o, today)).length };
  }).sort((a, b) => b.vetoes - a.vetoes || b.urgent - a.urgent || b.open - a.open || a.name.localeCompare(b.name, "fr"));
  const n = (s: string) => actions.filter((a) => a.status === s).length;
  return {
    properties: props.length, active: props.filter((p) => p.status !== "ONBOARDING").length,
    open: mine.length, vetoes: mine.filter((o) => o.veto).length, urgent: mine.filter((o) => urgent(o, today)).length,
    reinforced: mine.filter(reinforcedNeeded).length, guarded: mine.filter(guarded).length,
    actions: { toExecute: n("APPROVED"), toVerify: n("EXECUTED"), failed: n("FAILED") },
    rows,
  };
}

export type Occupancy = { nights: number; available: number; rate: number | null; properties: number };
/**
 * Occupation des mois donnés, logement par logement (les nuits bloquées d'un logement ne retirent rien aux autres), puis sommée.
 * Les logements en saisie sont exclus ; un logement sans aucune réservation lue n'a pas d'historique : il n'entre pas
 * (sinon ses nuits « disponibles » feraient passer l'inconnu pour 0 %). Aucun logement avec historique : rate = null.
 */
export type ResaWithProperty = Resa & { propertyId: string };
/** Réservations regroupées par logement : à faire une seule fois puis à passer à `portfolioOccupation` et `portfolioNet`. */
export function groupByProperty(resas: ResaWithProperty[]): Map<string, ResaWithProperty[]> {
  const m = new Map<string, ResaWithProperty[]>();
  for (const r of resas) { const l = m.get(r.propertyId); if (l) l.push(r); else m.set(r.propertyId, [r]); }
  return m;
}
const grouped = (resas: ResaWithProperty[] | Map<string, ResaWithProperty[]>) => (resas instanceof Map ? resas : groupByProperty(resas));

/**
 * `hasHistory` : logements qui ont au moins une réservation lue, quelle que soit sa date. À fournir quand `resasIn` est limité aux mois demandés
 * (US-124) : un logement dont l'historique est plus ancien garde alors son « historique » sans que ses réservations soient toutes chargées.
 * Absent : un logement a un historique s'il a au moins une réservation dans `resasIn` (comportement d'origine).
 */
export function portfolioOccupation(props: PropertyLite[], resasIn: ResaWithProperty[] | Map<string, ResaWithProperty[]>, months: string[], hasHistory?: Set<string>): Occupancy {
  const byProp = grouped(resasIn);
  let nights = 0, available = 0, n = 0;
  for (const p of props) {
    if (p.status === "ONBOARDING") continue;
    const mine = byProp.get(p.id) ?? [];
    if (hasHistory ? !hasHistory.has(p.id) : mine.length === 0) continue;
    const k = monthlyKpis(mine, months);
    nights += k.reduce((a, m) => a + m.nights, 0); available += k.reduce((a, m) => a + m.available, 0); n++;
  }
  return { nights, available, rate: available > 0 ? nights / available : null, properties: n };
}

/** NO_HISTORY : aucun logement observé n'a de réservation lue (on ne sait rien, ce n'est pas « 0 € »). */
export type PortfolioNetStatus = NetStatus | "NO_HISTORY";
export type PropertyNet = { netCents: number | null; netRevpanCents: number | null; status: NetStatus };
export type PortfolioNet = {
  /** Période couverte : nuits du `from` inclus au `to` exclu (les mêmes mois que l'occupation). */
  period: KpiPeriod;
  status: PortfolioNetStatus;
  /** Somme des revenus nets connus ; null si inconnu (aucune commission connue), sans nuit vendue ou sans historique. Partiel si status = PARTIAL. */
  netCents: number | null;
  /** Revenu net total ÷ nuits disponibles totales (jamais une moyenne de moyennes) ; null tant que le net n'est pas connu pour toutes les nuits vendues. */
  netRevpanCents: number | null;
  availableNights: number; soldNights: number;
  /** Logements entrés dans le calcul (observés, avec historique) et, parmi eux, ceux dont le net est partiel ou inconnu. */
  properties: number; incomplete: number;
  byProperty: Record<string, PropertyNet>;
};

/**
 * Revenu net et Net RevPAN du portefeuille sur les mois donnés (consécutifs), avec exactement les fonctions et règles de `metrics/kpi.ts` :
 * `computeKpi` logement par logement sur toute la période, puis addition des centimes et des nuits disponibles (le Net RevPAN du portefeuille
 * est le net total ÷ les nuits disponibles totales, jamais la moyenne des Net RevPAN). Mêmes logements que l'occupation : saisie en cours
 * et logements sans aucune réservation lue exclus. Une commission inconnue exclut la nuit du net : le net du portefeuille est alors « partiel »
 * et le Net RevPAN, qui serait sous-évalué, reste null.
 */
export function portfolioNet(props: PropertyLite[], resasIn: ResaWithProperty[] | Map<string, ResaWithProperty[]>, months: string[], hasHistory?: Set<string>): PortfolioNet {
  const byProp = grouped(resasIn);
  const period: KpiPeriod = { from: monthPeriod(months[0]).from, to: monthPeriod(months[months.length - 1]).to };
  const byProperty: Record<string, PropertyNet> = {};
  let net = 0, available = 0, sold = 0, soldWithNet = 0, n = 0, incomplete = 0;
  for (const p of props) {
    if (p.status === "ONBOARDING") continue;
    const mine = byProp.get(p.id) ?? [];
    if (hasHistory ? !hasHistory.has(p.id) : mine.length === 0) continue;
    const { sold: nights, blocked } = nightFactsFromResas(mine);
    const k = computeKpi(period, nights, blocked);
    byProperty[p.id] = { netCents: k.netStatus === "NONE" ? null : k.netRoomCents, netRevpanCents: k.netRevpanCents, status: k.netStatus };
    n++; available += k.availableNights; sold += k.soldNights; soldWithNet += k.netNights;
    if (k.netRoomCents !== null) net += k.netRoomCents; // UNKNOWN : null, rien n'est ajouté ; NONE : vrai zéro
    if (k.netStatus === "PARTIAL" || k.netStatus === "UNKNOWN") incomplete++;
  }
  const status: PortfolioNetStatus = n === 0 ? "NO_HISTORY" : sold === 0 ? "NONE" : soldWithNet === sold ? "COMPLETE" : soldWithNet === 0 ? "UNKNOWN" : "PARTIAL";
  return {
    period, status, properties: n, incomplete, availableNights: available, soldNights: sold, byProperty,
    netCents: status === "COMPLETE" || status === "PARTIAL" ? net : null,
    netRevpanCents: status === "COMPLETE" && available > 0 ? Math.round(net / available) : null,
  };
}
/** Dernier jour inclus de la période (le `to` est exclu), pour l'affichage. */
export const periodLastDay = (p: KpiPeriod) => addDays(p.to, -1);
