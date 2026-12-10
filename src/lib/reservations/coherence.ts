/**
 * Contrôles automatiques de cohérence des réservations (US-054, suite : lot 1 du plan « rapprochement réservé aux pilotes »).
 * Module pur, aucun accès base. Ils protègent les indicateurs de tous les logements, y compris ceux dont les réservations ne sont pas
 * rapprochées d'un relevé : ce sont des CONSEILS (jamais bloquants), affichés dans la checklist de qualité.
 *
 * Ce qui n'est jamais compté : les réservations annulées, et les fiches déjà écartées par le propriétaire (`setAside`, voir
 * `setAsideBy` de `statements/confirmations.ts` : fiche « Direct » déclarée être le même séjour qu'une ligne de relevé, migration 0040).
 * Aucune donnée de voyageur n'est lue ni renvoyée : dates, canal, montant d'hébergement et identifiant chez la source seulement.
 */
import { diffDays, type ISODate } from "../dates";
import { nightsOf, type Snap } from "./nights";

/** Nombre de fiches « Direct » créées le même jour à partir duquel la saisie est jugée suspecte (import manuel). Constaté en réel : 49 le même jour ; une saisie à la main dépasse rarement quelques fiches par jour. */
export const DIRECT_BULK_THRESHOLD = 10;
/** Réservations détaillées au plus par contrôle ; le reste est compté (`more`). */
export const COHERENCE_MAX_LINES = 10;
/** Origine des réservations ajoutées d'après un relevé : leurs montants viennent d'un relevé, jamais d'une saisie. */
const STATEMENT_SOURCE = "STATEMENT";

export type CoherenceRule = "DIRECT_OVERLAP" | "DOUBLE_NIGHTS" | "ZERO_AMOUNT" | "DIRECT_BULK";
export const COHERENCE_RULES: CoherenceRule[] = ["DIRECT_OVERLAP", "DOUBLE_NIGHTS", "ZERO_AMOUNT", "DIRECT_BULK"];

export type CoherenceResa = {
  externalId: string; channel: string; status: string; checkIn: ISODate; checkOut: ISODate;
  /** Centimes d'hébergement. */
  grossRoomCents: number; bookedAt: ISODate; source?: string | null; amountsFromStatement?: boolean | null;
};
/** Une réservation en cause, sans donnée personnelle. */
export type CoherenceLine = { externalId: string; channel: string; status: string; checkIn: ISODate; checkOut: ISODate; amountCents: number; bookedAt: ISODate };
export type CoherenceFinding = {
  rule: CoherenceRule;
  /** Fiches « Direct » en cause (DIRECT_OVERLAP, DIRECT_BULK), nuits comptées en trop (DOUBLE_NIGHTS), réservations à 0 € (ZERO_AMOUNT). */
  count: number;
  /** Au plus COHERENCE_MAX_LINES réservations, de l'arrivée la plus récente à la plus ancienne. */
  lines: CoherenceLine[];
  /** Réservations en cause non détaillées. */
  more: number;
  /** DIRECT_BULK : jours concernés et nombre de fiches créées ce jour-là. */
  days?: { date: ISODate; count: number }[];
};
export type CoherenceReport = Record<CoherenceRule, CoherenceFinding>;

const lineOf = (r: CoherenceResa): CoherenceLine => ({ externalId: r.externalId, channel: r.channel, status: r.status, checkIn: r.checkIn, checkOut: r.checkOut, amountCents: r.grossRoomCents, bookedAt: r.bookedAt });
/** Du séjour le plus récent au plus ancien : le détail, limité, montre d'abord ce qui est le plus utile à corriger. */
const byStay = (a: CoherenceResa, b: CoherenceResa) => b.checkIn.localeCompare(a.checkIn) || a.externalId.localeCompare(b.externalId);
function finding(rule: CoherenceRule, count: number, involved: CoherenceResa[], days?: CoherenceFinding["days"]): CoherenceFinding {
  const rows = [...new Map(involved.map((r) => [r.externalId, r])).values()].sort(byStay);
  return { rule, count, lines: rows.slice(0, COHERENCE_MAX_LINES).map(lineOf), more: Math.max(0, rows.length - COHERENCE_MAX_LINES), ...(days ? { days } : {}) };
}
/** Séjours qui se recouvrent : un départ le jour d'une arrivée n'est PAS un chevauchement. */
export const staysOverlap = (a: { checkIn: ISODate; checkOut: ISODate }, b: { checkIn: ISODate; checkOut: ISODate }) => a.checkIn < b.checkOut && b.checkIn < a.checkOut;
const hasNights = (r: CoherenceResa) => diffDays(r.checkOut, r.checkIn) >= 1;
const live = (r: CoherenceResa) => r.status === "CONFIRMED" || r.status === "DUPLICATE";

/** Fiche « Direct » dont les dates recouvrent celles d'un séjour Airbnb ou Booking.com (une fiche sortie des calculs en doublon compte : c'est le séjour à vérifier). */
function directOverlap(rows: CoherenceResa[]): CoherenceFinding {
  const directs = rows.filter((r) => r.channel === "DIRECT" && live(r) && hasNights(r));
  const others = rows.filter((r) => r.channel !== "DIRECT" && r.channel !== "INCONNU" && live(r) && hasNights(r));
  const involved: CoherenceResa[] = [], guilty = new Set<string>();
  for (const d of directs) for (const o of others) {
    if ((d.status !== "CONFIRMED" && o.status !== "CONFIRMED") || !staysOverlap(d, o)) continue; // deux doublons déjà écartés ne faussent rien
    guilty.add(d.externalId); involved.push(d, o);
  }
  return finding("DIRECT_OVERLAP", guilty.size, involved);
}

/** Nuits vendues plusieurs fois : même définition que `overlappingNights` des KPI (nuits vendues − nuits distinctes), sur toute la durée connue. */
export function doubleCountedNights(rows: CoherenceResa[]): { count: number; involved: CoherenceResa[] } {
  const byNight = new Map<ISODate, CoherenceResa[]>();
  for (const r of rows) {
    if (r.status !== "CONFIRMED") continue; // seules les nuits confirmées sont vendues
    const snap: Snap = { status: "CONFIRMED", channel: r.channel, checkIn: r.checkIn, checkOut: r.checkOut, grossRoomCents: r.grossRoomCents, cleaningCents: null, commissionCents: null, paymentFeeCents: null };
    for (const n of nightsOf(snap)) { const l = byNight.get(n.night); if (l) l.push(r); else byNight.set(n.night, [r]); }
  }
  let count = 0; const involved: CoherenceResa[] = [];
  for (const l of byNight.values()) if (l.length > 1) { count += l.length - 1; involved.push(...l); }
  return { count, involved };
}

/** Réservation d'une plateforme ou « Direct » sans aucun hébergement : tenue pour un blocage, son revenu ne compte pas (un blocage du propriétaire, lui, n'a pas de canal). */
function zeroAmount(rows: CoherenceResa[]): CoherenceFinding {
  const zero = rows.filter((r) => (r.status === "CONFIRMED" || r.status === "BLOCKED") && r.grossRoomCents === 0 && ["AIRBNB", "BOOKING", "DIRECT"].includes(r.channel) && r.source !== STATEMENT_SOURCE && !r.amountsFromStatement && hasNights(r));
  return finding("ZERO_AMOUNT", zero.length, zero);
}

/** Au moins DIRECT_BULK_THRESHOLD fiches « Direct » créées (réservées) le même jour. */
function directBulk(rows: CoherenceResa[]): CoherenceFinding {
  const perDay = new Map<ISODate, CoherenceResa[]>();
  for (const r of rows) if (r.channel === "DIRECT" && live(r) && r.source !== STATEMENT_SOURCE) { const l = perDay.get(r.bookedAt); if (l) l.push(r); else perDay.set(r.bookedAt, [r]); }
  const hit = [...perDay.entries()].filter(([, l]) => l.length >= DIRECT_BULK_THRESHOLD).sort((a, b) => a[0].localeCompare(b[0]));
  return finding("DIRECT_BULK", hit.reduce((s, [, l]) => s + l.length, 0), hit.flatMap(([, l]) => l), hit.map(([date, l]) => ({ date, count: l.length })));
}

/** Les quatre contrôles. `setAside` : identifiants (chez la source) des fiches écartées par le propriétaire ; elles ne déclenchent aucune alerte. */
export function coherenceCheck(all: CoherenceResa[], setAside: ReadonlySet<string> = new Set()): CoherenceReport {
  const rows = all.filter((r) => r.status !== "CANCELLED" && !setAside.has(r.externalId));
  const nights = doubleCountedNights(rows);
  return { DIRECT_OVERLAP: directOverlap(rows), DOUBLE_NIGHTS: finding("DOUBLE_NIGHTS", nights.count, nights.involved), ZERO_AMOUNT: zeroAmount(rows), DIRECT_BULK: directBulk(rows) };
}

const none = (rule: CoherenceRule): CoherenceFinding => ({ rule, count: 0, lines: [], more: 0, ...(rule === "DIRECT_BULK" ? { days: [] } : {}) });
/** Rapport sans aucune alerte. */
export const NO_COHERENCE_ALERT: CoherenceReport = { DIRECT_OVERLAP: none("DIRECT_OVERLAP"), DOUBLE_NIGHTS: none("DOUBLE_NIGHTS"), ZERO_AMOUNT: none("ZERO_AMOUNT"), DIRECT_BULK: none("DIRECT_BULK") };
