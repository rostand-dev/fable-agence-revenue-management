/**
 * Confirmations d'après un relevé (US-054) : ce qu'une personne a validé quand la source des réservations ne transmet pas un montant.
 * - `TAX` : taxe de séjour comprise dans le montant du relevé mais absente de la source ; retirée du côté du relevé pour la COMPARAISON seulement.
 * - `AMOUNTS` : réservation reçue sans montant d'hébergement (à 0 €, elle est tenue pour un blocage) ; ses montants sont repris du relevé
 *   (revenu et nuits), et elle sort de l'échantillon, un relevé ne pouvant pas être vérifié contre ses propres chiffres.
 * Une confirmation ne vaut que pour la ligne du relevé et la réservation telles que la personne les a vues. Module pur.
 */
import type { ISODate } from "../dates";
import type { StatementChannel, StatementLine } from "./types";

export type ConfirmationKind = "TAX" | "AMOUNTS";

export type Confirmation = {
  externalId: string; channel: string; reference: string; kind: ConfirmationKind;
  /** Centimes — taxe de séjour confirmée par la personne. */
  taxCents: number;
  /** Dates et montants de la ligne du relevé au moment de la confirmation. */
  checkIn: ISODate; checkOut: ISODate; lineAmountCents: number; lineCommissionCents: number | null; linePaymentFeeCents: number | null; lineTaxWithheldCents: number | null; linePayoutCents: number | null;
  /** Statut et montants de la source des réservations (ceux qui reviennent si la confirmation est retirée), tenus à jour à chaque reprise réappliquée. */
  sourceStatus: string; sourceGrossRoomCents: number; sourceCleaningCents: number | null; sourceCommissionCents: number | null; sourcePaymentFeeCents: number | null; sourceCityTaxCents: number | null;
};

type Row = { status: string; channel: string; checkIn: ISODate; checkOut: ISODate; grossRoomCents: number; cleaningCents: number | null; cityTaxCents: number | null; source?: string | null; amountsFromStatement?: boolean | null };

/** La ligne du relevé est-elle toujours celle qui a été confirmée ? */
export const sameLine = (c: Confirmation, l: StatementLine) =>
  c.channel === l.channel && c.reference === l.reference && c.checkIn === l.checkIn && c.checkOut === l.checkOut && c.lineAmountCents === l.amountCents
  && c.lineCommissionCents === l.commissionCents && c.linePaymentFeeCents === l.paymentFeeCents && c.lineTaxWithheldCents === l.taxWithheldCents && c.linePayoutCents === l.payoutCents;

/**
 * La ligne soutient-elle encore la confirmation ? La même, ni annulée ni en anomalie ; une reprise exige en outre qu'aucune régularisation
 * ne s'y soit ajoutée (ses montants ne diraient plus ce qui a été versé).
 */
export const lineStillHolds = (c: Confirmation, l: StatementLine) => sameLine(c, l) && !l.cancelled && l.issues.length === 0 && (c.kind !== "AMOUNTS" || l.adjustments.length === 0);

const sameStay = (c: Confirmation, r: Row) => c.channel === r.channel && c.checkIn === r.checkIn && c.checkOut === r.checkOut;

/**
 * Une taxe confirmée ne sert que tant que la source n'en détaille aucune et annonce le même montant de séjour : dès qu'elle change l'un ou
 * l'autre, ses chiffres font foi, sans que la taxe puisse être retirée deux fois.
 */
export const taxStillValid = (c: Confirmation, r: Row) =>
  c.kind === "TAX" && r.status === "CONFIRMED" && sameStay(c, r) && r.cityTaxCents === 0 && r.grossRoomCents + (r.cleaningCents ?? 0) === c.sourceGrossRoomCents + (c.sourceCleaningCents ?? 0);

/**
 * Aucun montant d'hébergement chez la source : séjour à 0 € (tenu pour un blocage), ou transmis en partie (taxe ou ménage sans la ligne des
 * nuits, la réservation est alors « confirmée » à 0 d'hébergement). Dans les deux cas le montant manque.
 */
export const noLodging = (r: { status: string; grossRoomCents: number; source?: string | null }) => r.source === "SUPERHOTE" && (r.status === "BLOCKED" || r.status === "CONFIRMED") && r.grossRoomCents === 0;

/**
 * La source ne donne-t-elle toujours aucun hébergement, aux mêmes dates ? Sinon ses chiffres font foi. Un doublon à 0 € compte : c'est l'état
 * d'une réservation transmise en partie dont les nuits ou la référence sont prises par une autre.
 */
export const sourceStillEmpty = (c: Confirmation, r: Row) => c.kind === "AMOUNTS" && noLodging({ ...r, status: r.status === "DUPLICATE" ? "CONFIRMED" : r.status }) && sameStay(c, r);

type Occupant = { id: string; status: string; channel: string; platformRef: string | null; checkIn: ISODate; checkOut: ISODate };
/** Une autre réservation confirmée occupe-t-elle une de ces nuits, ou porte-t-elle la même référence de plateforme (séjour recréé à d'autres dates) ? */
export const coveredByOther = (r: Occupant, all: Occupant[]) =>
  all.some((o) => o.id !== r.id && o.status === "CONFIRMED" && ((o.checkIn < r.checkOut && r.checkIn < o.checkOut) || (r.platformRef !== null && o.channel === r.channel && o.platformRef === r.platformRef)));

/** Montants enregistrés sur la réservation reprise : hébergement = montant du relevé moins la taxe ; le relevé ne détaille pas le ménage. */
export const takenOverValues = (c: Confirmation) => ({
  status: "CONFIRMED" as const, grossRoomCents: c.lineAmountCents - c.taxCents, cleaningCents: null, commissionCents: c.lineCommissionCents, paymentFeeCents: c.linePaymentFeeCents,
  cityTaxCents: c.taxCents, commissionEstimated: false, paymentFeeEstimated: false, amountsFromStatement: true,
});

/** Ce que la source disait de la réservation avant la reprise. */
export const sourceValues = (c: Confirmation) => ({
  status: c.sourceStatus as "BLOCKED" | "CONFIRMED", grossRoomCents: c.sourceGrossRoomCents, cleaningCents: c.sourceCleaningCents, commissionCents: c.sourceCommissionCents, paymentFeeCents: c.sourcePaymentFeeCents,
  cityTaxCents: c.sourceCityTaxCents, commissionEstimated: false, paymentFeeEstimated: false, amountsFromStatement: false,
});

/** Ce que la source dit d'une réservation, tel que le garde sa confirmation. */
export const sourceBasis = (r: { status: string; grossRoomCents: number; cleaningCents: number | null; commissionCents: number | null; paymentFeeCents: number | null; cityTaxCents: number | null }) => ({
  // « doublon » est un départage de NuitSignal : la source, elle, la dit confirmée
  sourceStatus: r.status === "DUPLICATE" ? "CONFIRMED" : r.status, sourceGrossRoomCents: r.grossRoomCents, sourceCleaningCents: r.cleaningCents, sourceCommissionCents: r.commissionCents, sourcePaymentFeeCents: r.paymentFeeCents, sourceCityTaxCents: r.cityTaxCents,
});

/** Ligne d'un relevé reprise d'une confirmation, pour l'enregistrer. */
export const lineBasis = (l: StatementLine & { checkIn: ISODate; checkOut: ISODate; amountCents: number }) => ({
  channel: l.channel as StatementChannel, reference: l.reference, checkIn: l.checkIn, checkOut: l.checkOut, lineAmountCents: l.amountCents, lineCommissionCents: l.commissionCents,
  linePaymentFeeCents: l.paymentFeeCents, lineTaxWithheldCents: l.taxWithheldCents, linePayoutCents: l.payoutCents,
});

export type ConfirmationEffect =
  | "APPLIED"
  /** La réservation n'est plus dans NuitSignal. */
  | "NO_RESERVATION"
  /** La source détaille désormais une taxe, ou transmet des montants. */
  | "SOURCE_CHANGED"
  /** Reprise suspendue : une autre réservation occupe ces nuits. */
  | "OVERLAP";
