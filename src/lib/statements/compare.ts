/**
 * Comparaison des relevés importés avec les réservations d'un logement (US-054) : écarts réservation par réservation, lignes hors échantillon,
 * remboursements à confirmer et état du rapprochement que lit la checklist de qualité. Module pur (serveur), recalculé à chaque lecture : une
 * relecture SuperHote, un remboursement ou un changement d'encaissement se voient aussitôt.
 */
import { RECONCILIATION_MAX_GAP_PCT, type ReconciliationState } from "../activation-gates";
import type { ISODate } from "../dates";
import { appPayoutCents, reconcile, type Reconciliation, type RowGap } from "../metrics/reconcile";
import { addedOverlap, covering, coveredByOther, declaredRecord, lineStillHolds, noLodging, replaceable, setAsideBy, STATEMENT_SOURCE, type Confirmation, type Replaced } from "./confirmations";
import { buildSample, type AppReservation, type BookingCollection, type Excluded, type MatchedRow } from "./match";
import { STATEMENT_CHANNEL_LABEL } from "./labels";
import type { StatementChannel, StatementLine } from "./types";

export type StoredStatement = {
  channel: StatementChannel; lines: StatementLine[]; ignored: Record<string, number>;
  /** Jour de l'import : un séjour non terminé ce jour-là reste hors échantillon, le relevé ne pouvant pas le couvrir en entier. */
  asOf: ISODate; importedByName: string; importedAt: string;
};

export type RefundState =
  /** Le relevé montre une retenue que la somme calculée ne contient pas entièrement : montant à confirmer. */
  | {
    kind: "TO_CONFIRM"; /** Montant total qui serait déduit. */ amountCents: number; /** Retenue totale du relevé. */ withheldCents: number;
    /** Part déjà déduite par une confirmation précédente. */ appliedCents: number; /** Écart entre NuitSignal (sans remboursement) et le relevé. */ remainingCents: number;
    /** L'écart est inférieur à la retenue (au-delà de la tolérance) : la source en a retiré une partie, ou une autre cause joue. La confirmation demande une vérification expresse. */
    mismatch: boolean;
  }
  /** Un remboursement confirmé est pris en compte (`appliedCents` = 0 : la source l'a depuis retiré elle-même). */
  | { kind: "CONFIRMED"; appliedCents: number }
  /** Le relevé montre une retenue et la somme calculée concorde déjà : la source l'a prise en compte. */
  | { kind: "IN_SOURCE" }
  | null;

/** Ce qu'une personne peut confirmer d'après cette ligne de relevé. */
export type Offer =
  /** Le montant du relevé dépasse celui de la source, qui ne détaille aucune taxe, frais concordants : la différence peut être la taxe de séjour. */
  | { kind: "TAX"; /** Différence proposée. */ taxCents: number; /** Montant du relevé. */ amountCents: number; /** Hébergement + ménage selon la source. */ sourceTotalCents: number; matchedBy: MatchedRow["matchedBy"] }
  /** Séjour que la source ne transmet pas : il peut être ajouté d'après le relevé. `replaces` : une fiche « Direct » aux mêmes dates sortirait alors des calculs. */
  | { kind: "ADD"; amountCents: number; commissionCents: number; paymentFeeCents: number | null; withheldTaxCents: number | null; replaces: Replaced | null }
  /** Séjour absent de NuitSignal qui ne peut pas être ajouté : des réservations parlent déjà de lui ou occupent ses nuits. */
  /** `reason` : des réservations occupent le séjour ; plusieurs lignes du relevé à ces dates ; une confirmation lie déjà la ligne, ou la fiche, ailleurs. */
  | { kind: "BLOCKED"; blockers: Blocker[]; reason: "OCCUPIED" | "SEVERAL_LINES" | "CONFIRMATION" }
  /** Réservation reçue sans montant d'hébergement : ses montants peuvent être repris du relevé. */
  | { kind: "AMOUNTS"; amountCents: number; commissionCents: number; paymentFeeCents: number | null; /** Taxe détaillée par le relevé ; null = à saisir. */ withheldTaxCents: number | null; matchedBy: MatchedRow["matchedBy"]; /** Comptée comme blocage aujourd'hui. */ blocked: boolean }
  | null;

/** Réservation qui empêche d'ajouter un séjour d'après le relevé ; montant en centimes (hébergement et ménage). */
export type Blocker = { externalId: string; source: string | null; channel: string; reference: string | null; checkIn: ISODate; checkOut: ISODate; status: string; amountCents: number };

export type ComparedRow = MatchedRow & { gap: RowGap; refund: RefundState; offer: Offer };
/** Réservation confirmée dans NuitSignal, sur la période d'un relevé importé, qu'aucune de ses lignes ne désigne. */
export type Absent = { id: string; channel: StatementChannel; reference: string | null; checkIn: ISODate; checkOut: ISODate };
/** Plateforme où le logement a des séjours confirmés et terminés, sans qu'aucune ligne de relevé n'y soit rapprochée. `imported` : un relevé existe, mais rien n'en entre dans l'échantillon. */
export type Missing = { channel: StatementChannel; stays: number; imported: boolean };
export type Comparison = { rows: ComparedRow[]; excluded: Excluded[]; result: Reconciliation; absent: Absent[]; missing: Missing[] };

const CHANNELS: StatementChannel[] = ["AIRBNB", "BOOKING"];
const firstArrival = (lines: StatementLine[]) => lines.reduce<ISODate | null>((m, l) => (l.checkIn && (m === null || l.checkIn < m) ? l.checkIn : m), null);

/** Séjours confirmés d'un canal, arrivés depuis `from` et terminés au `to`. */
const staysIn = (all: AppReservation[], channel: string, from: ISODate, to: ISODate) => all.filter((r) => r.channel === channel && r.status === "CONFIRMED" && r.checkIn >= from && r.checkOut <= to);

function coverage(reservations: AppReservation[], statements: StoredStatement[], matched: MatchedRow[]): { absent: Absent[]; missing: Missing[] } {
  // une réservation reprise d'une ligne importée y figure par construction, même quand elle n'est désignée que par ses dates
  const taken = reservations.filter((r) => r.amountsFromStatement && r.takeover && statements.some((s) => s.lines.some((l) => lineStillHolds(r.takeover!, l))));
  const used = new Set([...matched.map((m) => m.id), ...taken.map((r) => r.id)]), absent: Absent[] = [];
  for (const s of statements) {
    const from = firstArrival(s.lines);
    if (!from) continue;
    const named = new Set(s.lines.map((l) => l.reference.trim().toUpperCase()));
    for (const r of staysIn(reservations, s.channel, from, s.asOf)) {
      if (!used.has(r.id) && !(r.platformRef && named.has(r.platformRef.trim().toUpperCase()))) absent.push({ id: r.id, channel: s.channel, reference: r.platformRef, checkIn: r.checkIn, checkOut: r.checkOut });
    }
  }
  // sans borne de début : une période déduite des relevés restants rétrécirait quand on en retire un
  const to = statements.reduce<ISODate | null>((m, s) => (m === null || s.asOf > m ? s.asOf : m), null);
  // un relevé dont toutes les lignes sont hors échantillon ne couvre rien : le canal reste exigé
  const missing = !to ? [] : CHANNELS.filter((c) => !matched.some((m) => m.channel === c))
    .map((channel) => ({ channel, stays: staysIn(reservations, channel, "0000-01-01", to).length, imported: statements.some((s) => s.channel === channel) })).filter((m) => m.stays > 0);
  return { absent: absent.sort((a, b) => b.checkIn.localeCompare(a.checkIn)), missing };
}

export function compareStatements(input: { reservations: (AppReservation & { externalId: string })[]; statements: StoredStatement[]; bookingCollection: BookingCollection | null; confirmations?: Confirmation[] }): Comparison {
  const matched: MatchedRow[] = [], excluded: Excluded[] = [];
  const of = (kind: Confirmation["kind"]) => new Map((input.confirmations ?? []).filter((c) => c.kind === kind).map((c) => [c.externalId, c]));
  const taxes = of("TAX"), takeovers = new Map([...of("AMOUNTS"), ...of("ADDED")]);
  const reservations = input.reservations.map((r) => ({ ...r, taxConfirmation: taxes.get(r.externalId) ?? null, takeover: takeovers.get(r.externalId) ?? null }));
  for (const s of input.statements) {
    const sample = buildSample({ reservations, lines: s.lines, bookingCollection: input.bookingCollection, today: s.asOf });
    matched.push(...sample.rows); excluded.push(...sample.excluded);
  }
  const result = reconcile(matched);
  const aside = setAsideBy(input.confirmations ?? [], input.reservations);
  const lineOf = new Map<string, StatementLine>(input.statements.flatMap((s) => s.lines.map((l) => [`${l.channel}:${l.reference}`, l] as const)));
  const byId = new Map(reservations.map((r) => [r.id, r]));
  const rows: ComparedRow[] = matched.map((m, i) => {
    const gap = result.rows[i], reservation = byId.get(m.id), line = lineOf.get(`${m.channel}:${m.reference}`)!;
    const claimedOnce = matched.filter((x) => x.id === m.id).length === 1;
    // fiches que des confirmations de cette ligne ont déclarées être son séjour
    const own = (c: Confirmation) => c.channel === line.channel && c.reference === line.reference;
    const declared = (input.confirmations ?? []).filter(own).flatMap((c) => declaredRecord(c, reservations));
    // fiches déjà déclarées être le séjour d'une autre ligne
    const claimed = new Set((input.confirmations ?? []).filter((c) => !own(c)).flatMap((c) => (c.replaced ? [c.replaced.externalId] : [])));
    // reprendre des montants alors que la fiche déclarée a changé compterait le séjour deux fois
    const changed = declared.some((r) => !aside.has(r.externalId) && r.id !== reservation?.id);
    const offer = !claimedOnce || m.channel !== "BOOKING" || input.bookingCollection === null ? null
      : !reservation ? addOffer(line, input.bookingCollection, reservations, aside, input.statements.find((s) => s.channel === m.channel)!.lines, declared, claimed)
      : taxOffer(gap, m, reservation, line, input.bookingCollection) ?? (changed ? null : amountsOffer(m, reservation, line, input.bookingCollection, reservations));
    return { ...m, gap, refund: refundState(gap, m, reservation, line), offer };
  });
  return { rows, excluded, result, ...coverage(reservations, input.statements, matched) };
}

/**
 * Taxe de séjour à confirmer : seulement si ni le relevé ni la source n'en détaillent, que le montant du relevé dépasse celui de la source et
 * que les frais concordent (à ±1 %). Un écart venu de la commission ou des frais n'est donc jamais présenté comme une taxe.
 */
function taxOffer(gap: RowGap, m: MatchedRow, r: AppReservation, l: StatementLine, collection: BookingCollection): Offer {
  // sans hébergement du tout, l'écart n'est pas une taxe : ce sont les montants qui manquent
  if (gap.status !== "GAP" || gap.sourcePayoutCents === null || r.status !== "CONFIRMED" || r.source !== "SUPERHOTE" || r.grossRoomCents === 0 || r.cityTaxCents !== 0 || l.taxWithheldCents !== null || m.confirmedTaxCents !== null) return null;
  const paid = collection === "PLATFORM";
  if (l.amountCents === null || l.commissionCents === null || (paid && l.paymentFeeCents === null) || m.app.commissionCents === null) return null;
  const sourceTotal = r.grossRoomCents + (r.cleaningCents ?? 0), tax = l.amountCents - sourceTotal;
  if (tax < ROUNDING_CENTS || tax >= l.amountCents) return null;
  const feeGap = m.app.commissionCents + (paid ? m.app.paymentFeeCents ?? 0 : 0) - l.commissionCents - (paid ? l.paymentFeeCents! : 0);
  if (Math.abs(feeGap) * 100 > RECONCILIATION_MAX_GAP_PCT * Math.abs(gap.sourcePayoutCents - tax)) return null;
  return { kind: "TAX", taxCents: tax, amountCents: l.amountCents, sourceTotalCents: sourceTotal, matchedBy: m.matchedBy };
}

/** Réservation sans hébergement chez la source mais payée selon le relevé : ses montants peuvent en être repris si rien d'autre n'occupe ces nuits. */
function amountsOffer(m: MatchedRow, r: AppReservation, l: StatementLine, collection: BookingCollection, all: AppReservation[]): Offer {
  if (r.amountsFromStatement || !noLodging(r)) return null;
  if (l.cancelled || l.issues.length > 0 || l.adjustments.length > 0 || r.checkIn !== l.checkIn || r.checkOut !== l.checkOut) return null;
  if (l.amountCents === null || l.amountCents <= 0 || l.commissionCents === null || (collection === "PLATFORM" && l.paymentFeeCents === null)) return null;
  if (l.taxWithheldCents !== null && l.taxWithheldCents >= l.amountCents) return null;
  // un doublon écarté qui porte un hébergement occupe aussi ces nuits : c'est lui qui doit compter, pas une reprise
  if (coveredByOther(r, all.map((o) => (o.status === "DUPLICATE" && o.grossRoomCents > 0 ? { ...o, status: "CONFIRMED" } : o)))) return null;
  return { kind: "AMOUNTS", amountCents: l.amountCents, commissionCents: l.commissionCents, paymentFeeCents: l.paymentFeeCents, withheldTaxCents: l.taxWithheldCents, matchedBy: m.matchedBy, blocked: r.status === "BLOCKED" };
}

/**
 * Séjour du relevé que la source ne transmet pas du tout : il peut être ajouté si la ligne est complète, ni annulée ni régularisée, que le
 * logement lit SuperHote et qu'aucune réservation ne porte sa référence, n'occupe ses nuits ou n'a ses dates sans autre référence. Quand la seule
 * en cause est une fiche « Direct » aux dates exactes, et que le relevé n'a qu'une ligne à ces dates, l'ajout est proposé à sa place, sur
 * confirmation. Sinon les réservations en cause sont nommées. `aside` : fiches déjà écartées, qui n'empêchent rien, sauf celle de cette ligne
 * (`declared`) : une seconde fiche ne peut pas la remplacer sans que la première soit libérée. Une fiche liée à une autre ligne (`claimed`) ne
 * se déclare pas une seconde fois.
 */
function addOffer(l: StatementLine, collection: BookingCollection, all: (AppReservation & { externalId: string })[], aside: Set<string>, lines: StatementLine[], declared: (AppReservation & { externalId: string })[], claimed: Set<string>): Offer {
  if (l.cancelled || l.issues.length > 0 || l.adjustments.length > 0 || !l.checkIn || !l.checkOut || l.checkOut <= l.checkIn) return null;
  if (l.amountCents === null || l.amountCents <= 0 || l.commissionCents === null || (collection === "PLATFORM" && l.paymentFeeCents === null)) return null;
  if (l.taxWithheldCents !== null && l.taxWithheldCents >= l.amountCents) return null;
  const stay = { channel: l.channel, reference: l.reference, checkIn: l.checkIn, checkOut: l.checkOut };
  if (!all.some((r) => r.source === "SUPERHOTE")) return null;
  const free = all.filter((r) => !aside.has(r.externalId));
  const blockers = [...new Set([...covering(stay, free), ...free.filter((r) => r.source === STATEMENT_SOURCE && addedOverlap(stay, [r])), ...declared])];
  const candidate = blockers.length === 1 && replaceable(stay, blockers[0]) ? blockers[0] : null;
  const alone = lines.filter((x) => !x.cancelled && x.checkIn === l.checkIn && x.checkOut === l.checkOut).length === 1;
  const taken = !!candidate && claimed.has(candidate.externalId);
  const only = alone && !taken ? candidate : null;
  if (blockers.length > 0 && !only) {
    const reason = declared.length > 0 || taken ? "CONFIRMATION" : candidate ? "SEVERAL_LINES" : "OCCUPIED";
    return { kind: "BLOCKED", reason, blockers: blockers.map((r) => ({ externalId: r.externalId, source: r.source ?? null, channel: r.channel, reference: r.platformRef, checkIn: r.checkIn, checkOut: r.checkOut, status: r.status, amountCents: r.grossRoomCents + (r.cleaningCents ?? 0) })) };
  }
  return { kind: "ADD", amountCents: l.amountCents, commissionCents: l.commissionCents, paymentFeeCents: l.paymentFeeCents, withheldTaxCents: l.taxWithheldCents, replaces: only ? { externalId: only.externalId, grossRoomCents: only.grossRoomCents, cleaningCents: only.cleaningCents } : null };
}

/** En deçà (centimes), un reste dans la tolérance de ±1 % est tenu pour un arrondi, pas pour une retenue à confirmer. */
const ROUNDING_CENTS = 100;

/**
 * Retenue du relevé (solde négatif des régularisations) face à la somme calculée. On ne propose jamais plus que l'écart qui reste SANS
 * remboursement : ce que la source a déjà retiré n'est donc pas retiré une seconde fois. Si cet écart est inférieur à la retenue, rien ne
 * prouve qu'il vienne d'elle : l'offre le signale.
 */
function refundState(gap: RowGap, m: MatchedRow, r: AppReservation | undefined, line: StatementLine): RefundState {
  const applied = r?.refundCents ?? null;
  const withheld = -line.adjustments.reduce((a, x) => a + x.cents, 0);
  const without = appPayoutCents({ ...m.app, refundCents: null });
  const source = gap.sourcePayoutCents;
  const remaining = without === null || source === null ? null : without - source;
  if (r && r.status === "CONFIRMED" && withheld > 0 && remaining !== null && source !== null) {
    const target = Math.min(withheld, remaining, r.grossRoomCents + (r.cleaningCents ?? 0));
    if (target > (applied ?? 0) && (gap.status === "GAP" || (applied === null && target >= ROUNDING_CENTS))) {
      const mismatch = (withheld - remaining) * 100 > RECONCILIATION_MAX_GAP_PCT * Math.abs(source);
      return { kind: "TO_CONFIRM", amountCents: target, withheldCents: withheld, appliedCents: applied ?? 0, remainingCents: remaining, mismatch };
    }
  }
  if (applied !== null) return { kind: "CONFIRMED", appliedCents: applied };
  return withheld > 0 && gap.status === "OK" && remaining !== null && remaining < Math.min(withheld, ROUNDING_CENTS) ? { kind: "IN_SOURCE" } : null;
}

const ceilPct = (p: number | null) => (p === null || !Number.isFinite(p) ? null : Math.ceil(p * 100 - 1e-9) / 100 + 0); // + 0 : jamais « -0 »

/**
 * État du rapprochement calculé, tel que le lit la checklist : conforme seulement si assez de lignes sont comparées, TOUTES à ±1 %, sans ligne
 * inconnue, et si chaque plateforme où le logement a des séjours terminés a au moins une réservation dans l'échantillon (retirer un relevé,
 * ou le remplacer par un fichier qui n'y met rien, ne rend donc pas conforme).
 */
export function computedState(statements: StoredStatement[], c: Comparison): ReconciliationState {
  const last = [...statements].sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0];
  if (!last) return { status: "NONE", sampleSize: null, maxGapPct: null, by: null, at: null, computed: { gaps: 0, unknown: 0, channels: [], missing: [] } };
  const { result, missing } = c;
  const status = missing.length && result.status !== "GAP" ? "UNKNOWN" : result.status;
  return {
    status, sampleSize: result.compared, maxGapPct: ceilPct(result.maxGapPct), by: last.importedByName, at: last.importedAt,
    computed: { gaps: result.rows.filter((r) => r.status === "GAP").length, unknown: result.unknown, channels: statements.map((s) => STATEMENT_CHANNEL_LABEL[s.channel]).sort(), missing: missing.map((m) => ({ channel: STATEMENT_CHANNEL_LABEL[m.channel], stays: m.stays })) },
  };
}

export const RECONCILIATION_SOURCE = (channels: string[]) => `Relevés ${channels.join(" et ")} comparés à NuitSignal (écart toléré ${RECONCILIATION_MAX_GAP_PCT} %)`;
