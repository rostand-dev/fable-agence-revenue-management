/**
 * Comparaison des relevés importés avec les réservations d'un logement (US-054) : écarts réservation par réservation, lignes hors échantillon,
 * remboursements à confirmer et état du rapprochement que lit la checklist de qualité. Module pur (serveur), recalculé à chaque lecture : une
 * relecture SuperHote, un remboursement ou un changement d'encaissement se voient aussitôt.
 */
import { RECONCILIATION_MAX_GAP_PCT, type ReconciliationState } from "../activation-gates";
import type { ISODate } from "../dates";
import { appPayoutCents, reconcile, type Reconciliation, type RowGap } from "../metrics/reconcile";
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

export type ComparedRow = MatchedRow & { gap: RowGap; refund: RefundState };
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
  const used = new Set(matched.map((m) => m.id)), absent: Absent[] = [];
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

export function compareStatements(input: { reservations: (AppReservation & { externalId: string })[]; statements: StoredStatement[]; bookingCollection: BookingCollection | null }): Comparison {
  const matched: MatchedRow[] = [], excluded: Excluded[] = [];
  for (const s of input.statements) {
    const sample = buildSample({ reservations: input.reservations, lines: s.lines, bookingCollection: input.bookingCollection, today: s.asOf });
    matched.push(...sample.rows); excluded.push(...sample.excluded);
  }
  const result = reconcile(matched);
  const lineOf = new Map<string, StatementLine>(input.statements.flatMap((s) => s.lines.map((l) => [`${l.channel}:${l.reference}`, l] as const)));
  const byId = new Map(input.reservations.map((r) => [r.id, r]));
  const rows: ComparedRow[] = matched.map((m, i) => {
    const gap = result.rows[i], reservation = byId.get(m.id), line = lineOf.get(`${m.channel}:${m.reference}`)!;
    return { ...m, gap, refund: refundState(gap, m, reservation, line) };
  });
  return { rows, excluded, result, ...coverage(input.reservations, input.statements, matched) };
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
