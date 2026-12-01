import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { dedupeConfirmed, type PlReservation } from "../integrations/pricelabs-map";
import { appliedRefundCents, nightsOf, type Snap } from "../reservations/nights";
import { coveredByOther, sourceBasis, sourceStillEmpty, sourceValues, takenOverValues, type Confirmation } from "../statements/confirmations";

const { reservations, reservationNights, guestRefunds, statementConfirmations } = schema;
export type ReservationSource = "SUPERHOTE" | "PRICELABS" | "DEMO";
type Tx = Pick<typeof db, "delete" | "insert" | "select" | "update">;

export const snapOf = (r: Pick<Snap, keyof Snap>): Snap => ({ status: r.status, channel: r.channel, checkIn: r.checkIn, checkOut: r.checkOut, grossRoomCents: r.grossRoomCents, cleaningCents: r.cleaningCents, commissionCents: r.commissionCents, paymentFeeCents: r.paymentFeeCents });

/** Remplace les nuits d'une réservation par celles de son état courant (aucune si annulée ou doublon), remboursement confirmé déduit (US-054). */
export async function writeNights(tx: Tx, tenantId: string, propertyId: string, reservationId: string, snap: Snap): Promise<void> {
  const [refund] = await tx.select({ amountCents: guestRefunds.amountCents, basisCents: guestRefunds.basisCents, basisFeesCents: guestRefunds.basisFeesCents }).from(guestRefunds)
    .innerJoin(reservations, and(eq(reservations.propertyId, guestRefunds.propertyId), eq(reservations.externalId, guestRefunds.externalId)))
    .where(and(eq(reservations.id, reservationId), eq(guestRefunds.tenantId, tenantId)));
  const refundCents = refund ? appliedRefundCents(refund, snap) : null;
  await tx.update(reservations).set({ refundCents }).where(and(eq(reservations.id, reservationId), refundCents === null ? isNotNull(reservations.refundCents) : undefined));
  await tx.delete(reservationNights).where(eq(reservationNights.reservationId, reservationId));
  const nights = nightsOf({ ...snap, refundCents });
  for (let i = 0; i < nights.length; i += 500) await tx.insert(reservationNights).values(nights.slice(i, i + 500).map((n) => ({ reservationId, tenantId, propertyId, ...n })));
}

/** Insère des réservations avec leurs nuits (US-031). Une réservation déjà présente (même logement, même identifiant) est laissée telle quelle. */
export async function insertReservations(tx: Tx, tenantId: string, propertyId: string, all: PlReservation[], source: ReservationSource): Promise<void> {
  const seen = new Set<string>(), unique = all.filter((r) => !seen.has(r.externalId) && !!seen.add(r.externalId)); // un identifiant en double dans le lot : la première occurrence l'emporte
  const rows = source === "SUPERHOTE" ? await yieldingToOthers(tx, tenantId, propertyId, unique) : unique;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map(({ sourceUpdatedAt, ...r }) => ({ id: newId("res"), tenantId, propertyId, ...r, source, sourceUpdatedAt: sourceUpdatedAt ? new Date(sourceUpdatedAt) : null }));
    const inserted = await tx.insert(reservations).values(chunk).onConflictDoNothing().returning({ id: reservations.id, externalId: reservations.externalId });
    const byExt = new Map(chunk.map((c) => [c.externalId, c]));
    const nights = inserted.flatMap((x) => { const c = byExt.get(x.externalId); return c ? nightsOf(snapOf({ ...c, cleaningCents: c.cleaningCents ?? null, commissionCents: c.commissionCents ?? null, paymentFeeCents: c.paymentFeeCents ?? null, status: c.status as Snap["status"] })).map((n) => ({ reservationId: x.id, tenantId, propertyId, ...n })) : []; });
    for (let k = 0; k < nights.length; k += 500) await tx.insert(reservationNights).values(nights.slice(k, k + 500));
  }
  // des réservations recréées par une relecture complète retrouvent leur remboursement confirmé (US-054)
  const refunded = await tx.select({ r: reservations }).from(reservations)
    .innerJoin(guestRefunds, and(eq(guestRefunds.propertyId, reservations.propertyId), eq(guestRefunds.externalId, reservations.externalId)))
    .where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  for (const { r } of refunded) await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: r.status as Snap["status"] }));
  // et leurs montants repris d'un relevé
  await settleTakeovers(tx, tenantId, propertyId);
}

const takeoversOf = async (tx: Tx, tenantId: string, propertyId: string) =>
  tx.select().from(statementConfirmations).where(and(eq(statementConfirmations.tenantId, tenantId), eq(statementConfirmations.propertyId, propertyId), eq(statementConfirmations.kind, "AMOUNTS"))).orderBy(statementConfirmations.createdAt);

/** Une réservation sans hébergement qui attend une reprise ne départage aucun chevauchement : les autres sont départagées sans elle. */
async function yieldingToOthers(tx: Tx, tenantId: string, propertyId: string, rows: PlReservation[]): Promise<PlReservation[]> {
  const taken = await takeoversOf(tx, tenantId, propertyId);
  const held = new Set(rows.filter((r) => taken.some((c) => c.externalId === r.externalId && sourceStillEmpty(c as Confirmation, { ...r, cityTaxCents: r.cityTaxCents ?? null, cleaningCents: r.cleaningCents ?? null, source: "SUPERHOTE" }))).map((r) => r.externalId));
  if (held.size === 0) return rows;
  const others = dedupeConfirmed(rows.filter((r) => !held.has(r.externalId)).map((r) => ({ ...r, status: r.status === "DUPLICATE" ? ("CONFIRMED" as const) : r.status })));
  const byExt = new Map(others.map((r) => [r.externalId, r]));
  return rows.map((r) => byExt.get(r.externalId) ?? r);
}

/**
 * Met les réservations sans hébergement d'accord avec les reprises confirmées d'après un relevé (US-054). À rejouer après toute écriture de
 * réservations : une reprise s'applique tant que la source ne donne aucun hébergement aux mêmes dates et qu'aucune autre réservation
 * n'occupe ces nuits ni ne porte la même référence ; sinon elle cède la place (rien n'est compté deux fois). Ce que la source dit au moment
 * d'appliquer est mémorisé : c'est à lui que la relecture suivante se compare, et lui qui revient au retrait.
 */
export async function settleTakeovers(tx: Tx, tenantId: string, propertyId: string): Promise<void> {
  const taken = await takeoversOf(tx, tenantId, propertyId);
  if (taken.length === 0) return;
  const rows = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  for (const row of taken) {
    let c = row as Confirmation;
    const r = rows.find((x) => x.externalId === c.externalId);
    if (!r) continue;
    const covered = coveredByOther(r, rows);
    let values;
    if (r.amountsFromStatement) {
      if (!covered) continue;
      const back = sourceValues(c);
      // « confirmée » à la source mais ses nuits sont prises : écartée comme tout doublon
      values = { ...back, status: back.status === "CONFIRMED" ? ("DUPLICATE" as const) : back.status };
    } else {
      if (!sourceStillEmpty(c, r)) continue;
      if (covered) {
        if (r.status !== "CONFIRMED") continue;
        values = { status: "DUPLICATE" as const }; // transmise en partie : elle ne reste pas confirmée sur des nuits prises
      } else {
        c = { ...c, ...sourceBasis(r) };
        await tx.update(statementConfirmations).set(sourceBasis(r)).where(eq(statementConfirmations.id, row.id));
        values = takenOverValues(c);
      }
    }
    await tx.update(reservations).set(values).where(eq(reservations.id, r.id));
    Object.assign(r, values);
    await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: values.status }));
  }
}

/**
 * Remplace les réservations lues d'un logement (jamais les réservations de démonstration) par celles de la source donnée.
 * Une réservation vient d'une seule source à la fois : SuperHote dès qu'il est rattaché, PriceLabs sinon.
 * Les nuits suivent : supprimer une réservation supprime ses nuits (cascade), insérer en recrée.
 */
export async function replaceReservations(tx: Tx, tenantId: string, propertyId: string, rows: PlReservation[], source: Exclude<ReservationSource, "DEMO">): Promise<void> {
  await tx.delete(reservations).where(and(eq(reservations.propertyId, propertyId), inArray(reservations.source, ["PRICELABS", "SUPERHOTE"])));
  await insertReservations(tx, tenantId, propertyId, rows, source);
}
