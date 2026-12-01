/**
 * Rapproche les lignes d'un relevé des réservations d'UN logement et prépare l'échantillon à comparer (US-054, `metrics/reconcile.ts`).
 *
 * Base comparée : la somme versée, ménage compris, hors taxe de séjour.
 * - Airbnb et Booking.com qui verse : versement du relevé ↔ hébergement + ménage − commission − frais de paiement.
 * - Booking.com encaissé par le propriétaire : montant de la réservation − commission facturée ↔ hébergement + ménage − commission
 *   (les frais de son prestataire de paiement ne figurent sur aucun relevé Booking.com : ils sont hors comparaison).
 *
 * Rien n'est écarté en silence : une réservation du relevé introuvable, ambiguë ou illisible devient une ligne « inconnue » qui empêche
 * d'attester, de même qu'une taxe de séjour inconnue (c'est le cas des réservations qui ne viennent pas de SuperHote), des frais de paiement
 * Booking.com inconnus ou des dates divergentes. Les lignes volontairement hors échantillon (annulées des deux côtés, annulées sans
 * versement et absentes de NuitSignal, séjour non terminé, période, avant l'historique) sont listées avec leur motif et leur versement.
 */
import type { ISODate } from "../dates";
import type { SampleRow } from "../metrics/reconcile";
import { euro } from "../format";
import { lineStillHolds, noLodging, taxStillValid, type Confirmation } from "./confirmations";
import type { StatementChannel, StatementLine } from "./types";

export type BookingCollection = "PLATFORM" | "OWNER";
export const isBookingCollection = (v: unknown): v is BookingCollection => v === "PLATFORM" || v === "OWNER";

export type AppReservation = {
  id: string; channel: string; checkIn: ISODate; checkOut: ISODate; status: string; platformRef: string | null;
  grossRoomCents: number; cleaningCents: number | null; commissionCents: number | null; paymentFeeCents: number | null; cityTaxCents: number | null;
  commissionEstimated: boolean | null; paymentFeeEstimated: boolean | null;
  /** Remboursement au voyageur confirmé, déduit de la somme calculée. */
  refundCents?: number | null;
  /** Origine de la réservation (SUPERHOTE, PRICELABS, DEMO). */
  source?: string | null;
  /** Montants repris d'un relevé : la réservation ne peut pas être comparée à lui. */
  amountsFromStatement?: boolean | null;
  /** Taxe de séjour qu'une personne a confirmée d'après un relevé. */
  taxConfirmation?: Confirmation | null;
  /** Confirmation d'où viennent les montants repris. */
  takeover?: Confirmation | null;
};

export type MatchedRow = SampleRow & {
  reference: string; checkIn: ISODate | null; checkOut: ISODate | null; matchedBy: "REFERENCE" | "DATES" | null; notes: string[];
  /** Centimes — taxe confirmée effectivement retirée du côté du relevé sur cette ligne ; null sinon. */
  confirmedTaxCents: number | null;
};
export type ExclusionReason = "ANNULEE" | "ANNULEE_ABSENTE" | "SEJOUR_NON_TERMINE" | "HORS_PERIODE" | "AVANT_HISTORIQUE" | "MONTANTS_REPRIS";
export type Excluded = { channel: StatementChannel; reference: string; checkIn: ISODate | null; checkOut: ISODate | null; reason: ExclusionReason; /** Somme du relevé (frais d'annulation compris), à montrer même hors échantillon. */ payoutCents: number | null };
export type Sample = { rows: MatchedRow[]; excluded: Excluded[] };

const norm = (s: string) => s.trim().toUpperCase();
/** Forme des références chez chaque plateforme : deux références de cette forme qui diffèrent désignent deux réservations différentes. */
const REFERENCE_SHAPE: Record<StatementChannel, RegExp> = { AIRBNB: /^HM[A-Z0-9]{8}$/, BOOKING: /^\d{9,10}$/ };
const NO_AMOUNTS: SampleRow["app"] = { grossRoomCents: 0, cleaningCents: null, commissionCents: null, paymentFeeCents: null };

export function buildSample(input: { reservations: AppReservation[]; lines: StatementLine[]; bookingCollection: BookingCollection | null; today: ISODate; /** Premier jour d'arrivée retenu (facultatif). */ from?: ISODate | null }): Sample {
  const { reservations, lines, bookingCollection, today, from } = input;
  const history = reservations.reduce<ISODate | null>((m, r) => (m === null || r.checkIn < m ? r.checkIn : m), null);
  const excluded: Excluded[] = [];
  const exclude = (l: StatementLine, reason: ExclusionReason) => excluded.push({ channel: l.channel, reference: l.reference, checkIn: l.checkIn, checkOut: l.checkOut, reason, payoutCents: l.payoutCents });
  const sameRef = (l: StatementLine) => (r: AppReservation) => r.channel === l.channel && r.platformRef !== null && norm(r.platformRef) === norm(l.reference);
  const kept: StatementLine[] = [];
  for (const l of lines) {
    // un motif d'exclusion ne s'applique qu'à des dates lisibles : une ligne illisible reste dans l'échantillon, en « inconnue »
    const reason: ExclusionReason | null = !l.checkIn || !l.checkOut ? null
      : from && l.checkIn < from ? "HORS_PERIODE"
      : l.checkOut > today ? "SEJOUR_NON_TERMINE"
      : history !== null && l.checkIn < history && !reservations.some(sameRef(l)) ? "AVANT_HISTORIQUE" : null;
    if (reason) exclude(l, reason);
    else kept.push(l);
  }

  // 1. par référence de la plateforme ; 2. à défaut, par canal et dates exactes, seulement s'il n'y a qu'un candidat de chaque côté
  //    et si la réservation ne porte pas une AUTRE référence de la même plateforme
  const found = new Map<StatementLine, { r: AppReservation | null; by: MatchedRow["matchedBy"]; ambiguous: boolean; otherReference?: boolean }>();
  const prefer = (c: AppReservation[]) => { const live = c.filter((r) => r.status === "CONFIRMED"); return live.length ? live : c; };
  for (const l of kept) {
    const c = prefer(reservations.filter(sameRef(l)));
    if (c.length) found.set(l, { r: c.length === 1 ? c[0] : null, by: c.length === 1 ? "REFERENCE" : null, ambiguous: c.length > 1 });
  }
  const taken = new Set([...found.values()].map((f) => f.r?.id).filter(Boolean));
  const rest = kept.filter((l) => !found.has(l));
  for (const l of rest) {
    const same = (x: { channel: string; checkIn: ISODate | null; checkOut: ISODate | null }) => x.channel === l.channel && x.checkIn === l.checkIn && x.checkOut === l.checkOut;
    const dated = reservations.filter((r) => !taken.has(r.id) && same(r));
    const c = prefer(dated.filter((r) => r.platformRef === null || !REFERENCE_SHAPE[l.channel].test(norm(r.platformRef))));
    const twins = rest.filter(same).length;
    found.set(l, c.length === 1 && twins === 1 ? { r: c[0], by: "DATES", ambiguous: false } : { r: null, by: null, ambiguous: c.length > 0, otherReference: c.length === 0 && dated.length > 0 });
  }

  const rows: MatchedRow[] = [];
  for (const l of kept) {
    const f = found.get(l)!, r = f.r;
    // montants repris de cette ligne : la comparer reviendrait à vérifier le relevé contre lui-même ; d'une AUTRE ligne, elle reste « inconnue »
    if (r?.amountsFromStatement && r.takeover && lineStillHolds(r.takeover, l)) { exclude(l, "MONTANTS_REPRIS"); continue; }
    // hors échantillon seulement si l'annulation est établie des deux côtés, ou si rien n'a été versé pour une réservation inconnue ici
    if (l.cancelled && l.issues.length === 0 && !f.ambiguous) {
      const reason: ExclusionReason | null = r?.status === "CANCELLED" ? "ANNULEE" : !r && l.payoutCents === 0 ? "ANNULEE_ABSENTE" : null;
      if (reason) { exclude(l, reason); continue; }
    }
    const notes: string[] = [...l.issues, ...l.adjustments.map((a) => `régularisation incluse dans le versement : ${a.label}`)];
    let blocked = l.issues.length > 0, app = NO_AMOUNTS, source: number | null = l.payoutCents, confirmedTax: number | null = null;
    if (!r) {
      blocked = true;
      notes.push(f.ambiguous ? "plusieurs réservations possibles" : f.otherReference ? "absente de NuitSignal (à ces dates, la réservation porte une autre référence)" : "absente de NuitSignal");
      if (l.cancelled) notes.push("annulée sur le relevé");
    }
    else {
      if (f.by === "DATES") notes.push("rapprochée par les dates (référence non retrouvée)");
      else if (r.checkIn !== l.checkIn || r.checkOut !== l.checkOut) { blocked = true; notes.push("dates différentes entre le relevé et NuitSignal"); }
      if (l.cancelled) { blocked = true; notes.push(r.status === "CONFIRMED" ? "annulée sur le relevé, confirmée dans NuitSignal" : r.status === "CANCELLED" ? "annulée des deux côtés, mais la ligne du relevé est en anomalie" : "annulée sur le relevé, pas dans NuitSignal"); }
      else if (r.status !== "CONFIRMED") { blocked = true; notes.push(r.status === "CANCELLED" ? "annulée dans NuitSignal, pas sur le relevé" : "non comptée comme réservation dans NuitSignal"); }
      if (r.amountsFromStatement) { blocked = true; notes.push("montants repris d'une autre ligne de relevé : celle-ci ne peut pas lui être comparée"); }
      // reçue sans hébergement : la taxe et les frais manquent faute de montants, une relecture seule ne les donnerait pas
      const empty = noLodging(r);
      if (empty && !l.cancelled) notes.push(r.status === "BLOCKED" ? "reçue à 0 € de la source des réservations" : "reçue sans montant d'hébergement de la source des réservations");
      const ownerCollects = l.channel === "BOOKING" && bookingCollection === "OWNER";
      app = { grossRoomCents: r.grossRoomCents, cleaningCents: r.cleaningCents, commissionCents: r.commissionCents, paymentFeeCents: ownerCollects ? 0 : r.paymentFeeCents, refundCents: r.refundCents ?? null };
      if (r.commissionEstimated) notes.push("commission estimée au taux déclaré");
      if (r.paymentFeeEstimated && !ownerCollects) notes.push("frais de paiement estimés au taux déclaré");
      if (r.cityTaxCents === null) { blocked = true; if (!empty) notes.push("taxe de séjour inconnue : relisez les réservations SuperHote"); }
      if (l.channel === "BOOKING") {
        if (!ownerCollects && r.paymentFeeCents === null) { blocked = true; if (!empty) notes.push("frais de paiement inconnus : déclarez le taux Booking.com puis relisez les réservations"); }
        if (bookingCollection === null) { blocked = true; notes.push("mode d'encaissement Booking.com non déclaré"); }
        else {
          // la taxe de séjour est retirée du côté du relevé : celle qu'il détaille, sinon celle lue à la source, sinon celle qu'une personne a confirmée
          const c = r.taxConfirmation;
          confirmedTax = c && l.taxWithheldCents === null && lineStillHolds(c, l) && taxStillValid(c, r) ? c.taxCents : null;
          const tax = confirmedTax ?? r.cityTaxCents ?? 0;
          if (ownerCollects) source = l.amountCents === null || l.commissionCents === null ? null : l.amountCents - l.commissionCents - (l.taxWithheldCents ?? tax);
          else if (l.taxWithheldCents === null) source = l.payoutCents === null ? null : l.payoutCents - tax;
          if (confirmedTax !== null) notes.push(`taxe de séjour confirmée d'après le relevé : ${euro(confirmedTax, true)} retirés du montant du relevé`);
          else if (l.taxWithheldCents === null && r.cityTaxCents !== null && !empty) notes.push(r.cityTaxCents > 0 ? "taxe de séjour absente du relevé : retirée d'après la source, non vérifiée sur cette ligne" : "aucune taxe de séjour détaillée par le relevé ni par la source : non vérifiée");
        }
      }
    }
    rows.push({ id: r?.id ?? `releve:${l.channel}:${l.reference}`, channel: l.channel, app, sourcePayoutCents: blocked ? null : source, reference: l.reference, checkIn: l.checkIn, checkOut: l.checkOut, matchedBy: f.by, notes, confirmedTaxCents: blocked ? null : confirmedTax });
  }
  // une même réservation réclamée par deux lignes du relevé : aucune des deux n'est comparée
  const uses = new Map<string, number>();
  for (const r of rows) uses.set(r.id, (uses.get(r.id) ?? 0) + 1);
  for (const r of rows) if (uses.get(r.id)! > 1) { r.sourcePayoutCents = null; r.notes.push("deux lignes du relevé désignent la même réservation"); }
  return { rows, excluded };
}
