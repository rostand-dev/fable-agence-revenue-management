/**
 * Confirmations d'après un relevé (US-054) : ce qu'une personne a validé quand la source des réservations ne transmet pas un montant.
 * - `TAX` : taxe de séjour comprise dans le montant du relevé mais absente de la source ; retirée du côté du relevé pour la COMPARAISON seulement.
 * - `AMOUNTS` : réservation reçue sans montant d'hébergement (à 0 €, elle est tenue pour un blocage) ; ses montants sont repris du relevé
 *   (revenu et nuits), et elle sort de l'échantillon, un relevé ne pouvant pas être vérifié contre ses propres chiffres.
 * - `ADDED` : réservation d'un relevé que la source ne transmet pas du tout ; NuitSignal l'enregistre d'après la ligne (origine `STATEMENT`) et
 *   l'efface dès que la source transmet ce séjour ou occupe ses nuits ; reçue sans hébergement, elle devient une reprise `AMOUNTS`.
 * Une confirmation ne vaut que pour la ligne du relevé et la réservation telles que la personne les a vues. Module pur.
 */
import type { ISODate } from "../dates";
import type { StatementChannel, StatementLine } from "./types";

export type ConfirmationKind = "TAX" | "AMOUNTS" | "ADDED";

/** Origine d'une réservation enregistrée d'après un relevé : aucune lecture de la source ne la remplace ni ne l'annule. */
export const STATEMENT_SOURCE = "STATEMENT";
export const statementExternalId = (channel: string, reference: string) => `releve:${channel}:${reference}`;
/** Forme des références chez chaque plateforme : deux références de cette forme qui diffèrent désignent deux réservations différentes. */
export const REFERENCE_SHAPE: Record<StatementChannel, RegExp> = { AIRBNB: /^HM[A-Z0-9]{8}$/, BOOKING: /^\d{9,10}$/ };
export const normRef = (s: string) => s.trim().toUpperCase();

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
 * ne s'y soit ajoutée (ses montants ne diraient plus ce qui a été versé) ; de même pour une réservation ajoutée.
 */
export const lineStillHolds = (c: Confirmation, l: StatementLine) => sameLine(c, l) && !l.cancelled && l.issues.length === 0 && (c.kind === "TAX" || l.adjustments.length === 0);

type Stay = { channel: string; reference: string; checkIn: ISODate; checkOut: ISODate };
const sameStay = (c: Stay, r: { channel: string; checkIn: ISODate; checkOut: ISODate }) => c.channel === r.channel && c.checkIn === r.checkIn && c.checkOut === r.checkOut;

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

/**
 * Réservation sous laquelle la source se met à transmettre un séjour ajouté, sans ses montants : sans hébergement, aux mêmes dates, avec sa
 * référence ou aucune.
 */
export const inherits = (c: Confirmation, r: Row & { platformRef: string | null }) => {
  if (c.kind !== "ADDED" || !noLodging({ ...r, status: r.status === "DUPLICATE" ? "CONFIRMED" : r.status }) || !sameStay(c, r)) return false;
  const ref = r.platformRef ? normRef(r.platformRef) : null;
  return ref === null || ref === normRef(c.reference) || !REFERENCE_SHAPE[c.channel as StatementChannel].test(ref);
};

type Candidate = { source?: string | null; status: string; channel: string; platformRef: string | null; checkIn: ISODate; checkOut: ISODate; grossRoomCents: number };
const overlaps = (a: { checkIn: ISODate; checkOut: ISODate }, b: { checkIn: ISODate; checkOut: ISODate }) => a.checkIn < b.checkOut && b.checkIn < a.checkOut;
/**
 * Réservations de la source qui disent déjà quelque chose de ce séjour, absent jusque-là : même référence (quels que soient dates, canal et
 * statut, annulation comprise), mêmes dates sur la plateforme sans autre référence, ou nuits occupées (confirmée, ou doublon avec hébergement).
 */
export const covering = <T extends Candidate>(stay: Stay, all: T[]): T[] => all.filter((r) => {
  if (r.source === STATEMENT_SOURCE) return false;
  const ref = r.platformRef ? normRef(r.platformRef) : null;
  return ref === normRef(stay.reference)
    || (sameStay(stay, r) && (ref === null || !REFERENCE_SHAPE[stay.channel as StatementChannel].test(ref)))
    || (overlaps(stay, r) && (r.status === "CONFIRMED" || (r.status === "DUPLICATE" && r.grossRoomCents > 0)));
});
/** Une réservation déjà ajoutée d'après un relevé occupe-t-elle une de ces nuits ? */
export const addedOverlap = (stay: { checkIn: ISODate; checkOut: ISODate }, all: Candidate[]) => all.some((r) => r.source === STATEMENT_SOURCE && r.status === "CONFIRMED" && overlaps(stay, r));

/** La source annonce-t-elle ce séjour annulé sous la référence de la ligne, que cette réservation ne porte pas ? */
export const cancelledUnderReference = (c: Confirmation, r: { id: string; platformRef: string | null }, all: { id: string; status: string; channel: string; platformRef: string | null; source?: string | null }[]) => {
  const ref = normRef(c.reference);
  if (r.platformRef !== null && normRef(r.platformRef) === ref) return false; // la même référence recréée : c'est elle qui compte
  return all.some((o) => o.id !== r.id && o.source !== STATEMENT_SOURCE && o.status === "CANCELLED" && o.channel === c.channel && o.platformRef !== null && normRef(o.platformRef) === ref);
};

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
  /** Reprise ou ajout suspendu : une autre réservation occupe ces nuits, ou la source transmet ce séjour. */
  | "OVERLAP";
