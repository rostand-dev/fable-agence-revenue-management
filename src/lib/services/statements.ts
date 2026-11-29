/**
 * Relevés des plateformes d'un logement (US-054) : import (sans conserver le fichier), comparaison avec les réservations, remboursements
 * aux voyageurs confirmés par une personne. L'attestation du rapprochement n'est plus saisie : elle est calculée à chaque lecture.
 */
import { and, eq } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { recordAudit } from "@/lib/audit/log";
import { userActor } from "@/lib/audit/types";
import { todayISO } from "@/lib/dates";
import { euro } from "@/lib/format";
import type { Snap } from "@/lib/reservations/nights";
import { compareStatements, computedState, RECONCILIATION_SOURCE, type Comparison, type StoredStatement } from "@/lib/statements/compare";
import { listingsOf, MAX_STATEMENT_BYTES, STATEMENT_CHANNEL_LABEL, STATEMENT_TOO_LARGE } from "@/lib/statements/labels";
import { isBookingCollection } from "@/lib/statements/match";
import { parseStatement } from "@/lib/statements/parse";
import { StatementError, type StatementChannel, type StatementLine } from "@/lib/statements/types";
import { PortfolioError, type PortfolioActor } from "./portfolio";
import { lockProperty, type IngestTx } from "./reservation-ingest";
import { snapOf, writeNights } from "./reservations-store";

const { properties, reservations, statementImports, guestRefunds, activationValidations: av } = schema;
type Ex = Pick<typeof db, "select">;

export const MAX_STATEMENT_LINES = 5000;

export type RefundView = {
  externalId: string; channel: string; reference: string; amountCents: number; confirmedByName: string; createdAt: string;
  /** Part déduite ; null sans réservation de cet identifiant. */
  appliedCents: number | null; reservationStatus: string | null; grossRoomCents: number | null;
};
export type StatementsView = { statements: StoredStatement[]; comparison: Comparison; refunds: RefundView[] };

async function loadStatements(ex: Ex, tenantId: string, propertyId: string): Promise<StoredStatement[]> {
  const rows = await ex.select().from(statementImports).where(and(eq(statementImports.tenantId, tenantId), eq(statementImports.propertyId, propertyId))).orderBy(statementImports.channel);
  return rows.map((r) => ({ channel: r.channel as StatementChannel, lines: r.lines, ignored: r.ignored, asOf: todayISO(r.importedAt), importedByName: r.importedByName, importedAt: r.importedAt.toISOString() }));
}

/** Relevés importés et leur comparaison avec l'état actuel des réservations. */
export async function loadComparison(ex: Ex, tenantId: string, propertyId: string): Promise<{ statements: StoredStatement[]; comparison: Comparison }> {
  const statements = await loadStatements(ex, tenantId, propertyId);
  const [p] = await ex.select({ c: properties.bookingCollection }).from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  const rows = statements.length ? await ex.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId))) : [];
  return { statements, comparison: compareStatements({ reservations: rows, statements, bookingCollection: isBookingCollection(p?.c) ? p.c : null }) };
}

export async function getStatements(tenantId: string, propertyId: string): Promise<StatementsView> {
  const [p] = await db.select({ id: properties.id }).from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, tenantId)));
  if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
  const [loaded, refunds, applied] = await Promise.all([
    loadComparison(db, tenantId, propertyId),
    db.select().from(guestRefunds).where(and(eq(guestRefunds.tenantId, tenantId), eq(guestRefunds.propertyId, propertyId))).orderBy(guestRefunds.createdAt),
    db.select({ externalId: reservations.externalId, refundCents: reservations.refundCents, status: reservations.status, grossRoomCents: reservations.grossRoomCents }).from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId))),
  ]);
  const byExt = new Map(applied.map((a) => [a.externalId, a]));
  return { ...loaded, refunds: refunds.map((r) => { const a = byExt.get(r.externalId); return { externalId: r.externalId, channel: r.channel, reference: r.reference, amountCents: r.amountCents, appliedCents: a?.refundCents ?? null, reservationStatus: a?.status ?? null, grossRoomCents: a?.grossRoomCents ?? null, confirmedByName: r.confirmedByName, createdAt: r.createdAt.toISOString() }; }) };
}

/** Verrou du logement (même ordre que l'ingestion), puis vérifie qu'il est à la personne et n'est pas une démonstration. */
async function owned(tx: IngestTx, u: PortfolioActor, propertyId: string) {
  await lockProperty(tx, propertyId);
  const [p] = await tx.select().from(properties).where(and(eq(properties.id, propertyId), eq(properties.tenantId, u.tenantId))).for("update");
  if (!p) throw new PortfolioError("NOT_FOUND", "Logement introuvable.");
  if (p.isDemo) throw new PortfolioError("INVALID", "Un logement de démonstration ne se rapproche pas de relevés.");
  return p;
}

/** Trace du rapprochement calculé après un changement fait par une personne ; marque aussi que l'ancienne saisie manuelle ne compte plus. */
async function record(tx: IngestTx, u: PortfolioActor, propertyId: string) {
  const { statements, comparison } = await loadComparison(tx, u.tenantId, propertyId);
  const s = computedState(statements, comparison);
  const payload = { auto: true, status: s.status, sampleSize: s.sampleSize, maxGapPct: s.maxGapPct, gaps: s.computed!.gaps, unknown: s.computed!.unknown, missing: s.computed!.missing, source: statements.length ? RECONCILIATION_SOURCE(s.computed!.channels) : "Aucun relevé importé" };
  await tx.insert(av).values({ id: newId("val"), tenantId: u.tenantId, propertyId, kind: "RECONCILIATION", fingerprint: null, payload, validatedBy: u.id, validatedByName: u.name, note: null, createdAt: new Date() });
  return payload;
}

export type ImportResult = { channel: StatementChannel; lines: number; otherListings: number };

/** Lit un relevé et remplace celui du même canal. Un fichier couvrant plusieurs annonces exige de choisir celles du logement. */
export async function importStatement(u: PortfolioActor, propertyId: string, text: string, listings: string[]): Promise<ImportResult> {
  if (!text.trim()) throw new PortfolioError("INVALID", "Choisissez le fichier CSV du relevé.");
  if (text.includes("\u0000")) throw new PortfolioError("INVALID", "Fichier illisible : exportez le relevé au format CSV.");
  if (Buffer.byteLength(text) > MAX_STATEMENT_BYTES) throw new PortfolioError("INVALID", STATEMENT_TOO_LARGE);
  let parsed;
  try { parsed = parseStatement(text); } catch (e) { if (e instanceof StatementError) throw new PortfolioError("INVALID", e.message); throw e; }
  const names = listingsOf(parsed.lines).map((l) => l.name);
  let lines: StatementLine[] = parsed.lines;
  const ignored = { ...parsed.ignored };
  if (names.length > 1) {
    const chosen = new Set(listings.filter((l) => names.includes(l)));
    if (chosen.size === 0) throw new PortfolioError("INVALID", `Ce fichier couvre plusieurs annonces : cochez celle de ce logement (${names.join(" ; ")}).`);
    lines = parsed.lines.filter((l) => l.listing !== null && chosen.has(l.listing));
    const unnamed = parsed.lines.filter((l) => l.listing === null).length, others = parsed.lines.length - lines.length - unnamed;
    if (others > 0) ignored["réservations d'autres annonces"] = others;
    if (unnamed > 0) ignored["réservations sans nom d'annonce"] = unnamed;
  }
  if (lines.length === 0) throw new PortfolioError("INVALID", "Aucune réservation dans ce fichier.");
  if (lines.length > MAX_STATEMENT_LINES) throw new PortfolioError("INVALID", `Plus de ${MAX_STATEMENT_LINES} réservations : exportez une période plus courte.`);
  const label = STATEMENT_CHANNEL_LABEL[parsed.channel];
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const values = { lines, ignored, importedBy: u.id, importedByName: u.name, importedAt: new Date() };
    await tx.insert(statementImports).values({ id: newId("stm"), tenantId: u.tenantId, propertyId: p.id, channel: parsed.channel, ...values })
      .onConflictDoUpdate({ target: [statementImports.propertyId, statementImports.channel], set: values });
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_imported", entity: "Property", entityId: p.id, summary: `${u.name} importe un relevé ${label} pour ${p.name} (${lines.length} réservations).`, payload: { channel: parsed.channel, lines: lines.length, reconciliation: state } });
  });
  return { channel: parsed.channel, lines: lines.length, otherListings: parsed.lines.length - lines.length };
}

export async function removeStatement(u: PortfolioActor, propertyId: string, channel: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const gone = await tx.delete(statementImports).where(and(eq(statementImports.tenantId, u.tenantId), eq(statementImports.propertyId, p.id), eq(statementImports.channel, channel))).returning({ channel: statementImports.channel });
    if (gone.length === 0) throw new PortfolioError("NOT_FOUND", "Relevé introuvable.");
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.statement_removed", entity: "Property", entityId: p.id, summary: `${u.name} retire le relevé ${STATEMENT_CHANNEL_LABEL[channel as StatementChannel]} de ${p.name}.`, payload: { channel, reconciliation: state } });
  });
}

/** Réécrit les nuits d'une réservation après l'ajout ou le retrait de son remboursement. */
async function rewrite(tx: IngestTx, tenantId: string, propertyId: string, externalId: string) {
  const [r] = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId), eq(reservations.externalId, externalId)));
  if (!r) return;
  await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: r.status as Snap["status"] }));
}

/**
 * Confirme un remboursement constaté sur un relevé. Le montant est recalculé ici : s'il diffère de celui que la personne a vu (relevé ou
 * réservations changés entre-temps), rien n'est enregistré. Un écart inférieur à la retenue exige que la personne dise l'avoir vérifié.
 */
export async function confirmRefund(u: PortfolioActor, propertyId: string, channel: string, reference: string, seenAmountCents: number, checked = false): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const { comparison } = await loadComparison(tx, u.tenantId, p.id);
    const row = comparison.rows.find((r) => r.channel === channel && r.reference === reference);
    if (!row || row.refund?.kind !== "TO_CONFIRM" || row.refund.amountCents !== seenAmountCents) throw new PortfolioError("CONFLICT", "Les chiffres ont changé depuis l'affichage : rechargez la page avant de confirmer.");
    if (row.refund.mismatch && !checked) throw new PortfolioError("INVALID", "L'écart est inférieur à la retenue : cochez la case après avoir vérifié qu'il vient bien de ce remboursement.");
    const [r] = await tx.select().from(reservations).where(and(eq(reservations.id, row.id), eq(reservations.tenantId, u.tenantId), eq(reservations.propertyId, p.id)));
    const values = { channel, reference, amountCents: row.refund.amountCents, basisCents: r.grossRoomCents + (r.cleaningCents ?? 0), basisFeesCents: (r.commissionCents ?? 0) + (r.paymentFeeCents ?? 0), confirmedBy: u.id, confirmedByName: u.name, createdAt: new Date() };
    await tx.insert(guestRefunds).values({ id: newId("ref"), tenantId: u.tenantId, propertyId: p.id, externalId: r.externalId, ...values })
      .onConflictDoUpdate({ target: [guestRefunds.propertyId, guestRefunds.externalId], set: values });
    await rewrite(tx, u.tenantId, p.id, r.externalId);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.guest_refund_confirmed", entity: "Property", entityId: p.id, summary: `${u.name} confirme un remboursement de ${euro(values.amountCents, true)} sur la réservation ${reference} de ${p.name}.`, payload: { channel, reference, amountCents: values.amountCents, ...(row.refund.mismatch ? { gapBelowWithheld: true } : {}), reconciliation: state } });
  });
}

export async function removeRefund(u: PortfolioActor, propertyId: string, externalId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const p = await owned(tx, u, propertyId);
    const [gone] = await tx.delete(guestRefunds).where(and(eq(guestRefunds.tenantId, u.tenantId), eq(guestRefunds.propertyId, p.id), eq(guestRefunds.externalId, externalId))).returning();
    if (!gone) throw new PortfolioError("NOT_FOUND", "Remboursement introuvable.");
    await rewrite(tx, u.tenantId, p.id, externalId);
    const state = await record(tx, u, p.id);
    await recordAudit(tx, { tenantId: u.tenantId, actor: userActor(u.id), type: "property.guest_refund_removed", entity: "Property", entityId: p.id, summary: `${u.name} retire le remboursement de ${euro(gone.amountCents, true)} sur la réservation ${gone.reference} de ${p.name}.`, payload: { channel: gone.channel, reference: gone.reference, amountCents: gone.amountCents, reconciliation: state } });
  });
}
