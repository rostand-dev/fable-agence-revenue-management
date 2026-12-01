import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { dedupeConfirmed, type PlReservation } from "../integrations/pricelabs-map";
import { appliedRefundCents, nightsOf, type Snap } from "../reservations/nights";
import { addedOverlap, cancelledUnderReference, coveredByOther, covering, declaredRecord, inherits, normRef, setAsideBy, sourceBasis, sourceStillEmpty, sourceValues, stillReplaces, STATEMENT_SOURCE, takenOverValues, type Confirmation } from "../statements/confirmations";
import { diffDays } from "../dates";

const { reservations, reservationNights, guestRefunds, statementConfirmations } = schema;
/** STATEMENT : réservation ajoutée d'après un relevé (US-054), qu'aucune lecture de la source ne remplace. */
export type ReservationSource = "SUPERHOTE" | "PRICELABS" | "DEMO" | "STATEMENT";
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

/** Confirmations qui portent sur des montants (reprises et ajouts), par ancienneté. */
export const takeoversOf = async (tx: Tx, tenantId: string, propertyId: string) =>
  tx.select().from(statementConfirmations).where(and(eq(statementConfirmations.tenantId, tenantId), eq(statementConfirmations.propertyId, propertyId), inArray(statementConfirmations.kind, ["AMOUNTS", "ADDED"]))).orderBy(statementConfirmations.createdAt);

/** Une réservation sans hébergement qui attend une reprise, ou une fiche écartée au profit d'un relevé, ne départage aucun chevauchement : les autres sont départagées sans elle. */
async function yieldingToOthers(tx: Tx, tenantId: string, propertyId: string, rows: PlReservation[]): Promise<PlReservation[]> {
  const taken = await takeoversOf(tx, tenantId, propertyId);
  const read = rows.map((r) => ({ ...r, cityTaxCents: r.cityTaxCents ?? null, cleaningCents: r.cleaningCents ?? null, source: "SUPERHOTE" }));
  const aside = setAsideBy(taken as Confirmation[], read);
  const held = new Set(read.filter((r) => aside.has(r.externalId) || taken.some((c) => c.externalId === r.externalId && sourceStillEmpty(c as Confirmation, r))).map((r) => r.externalId));
  if (held.size === 0) return rows;
  const others = dedupeConfirmed(rows.filter((r) => !held.has(r.externalId)).map((r) => ({ ...r, status: r.status === "DUPLICATE" ? ("CONFIRMED" as const) : r.status })));
  const byExt = new Map(others.map((r) => [r.externalId, r]));
  return rows.map((r) => byExt.get(r.externalId) ?? r);
}

/**
 * Met les réservations d'accord avec les montants confirmés d'après un relevé (US-054). À rejouer après toute écriture de réservations. La
 * source passe toujours d'abord, rien n'est compté deux fois :
 * 1. un séjour ajouté dont la source ne dit rien d'autre qu'une réservation sans hébergement aux mêmes dates devient une reprise sur elle ;
 * 2. une reprise s'applique tant que la source ne donne aucun hébergement aux mêmes dates et qu'aucune autre réservation de la source n'occupe
 *    ces nuits ni ne porte la même référence ; ce que la source dit au moment d'appliquer est mémorisé : c'est à lui que la relecture suivante se
 *    compare, et lui qui revient au retrait ;
 * 3. un séjour ajouté existe tant que la source ne dit rien de lui (`covering`).
 * Une fiche « Direct » déclarée être ce même séjour (`replaced`) est d'abord sortie des calculs, tant qu'elle ne change pas à la source.
 */
export async function settleTakeovers(tx: Tx, tenantId: string, propertyId: string): Promise<void> {
  const confirmed = await takeoversOf(tx, tenantId, propertyId);
  if (confirmed.length === 0) return;
  const rows = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  const withdraw = async (externalId: string) => {
    const i = rows.findIndex((x) => x.externalId === externalId && x.source === STATEMENT_SOURCE);
    if (i < 0) return;
    await tx.delete(reservations).where(eq(reservations.id, rows[i].id)); // ses nuits suivent (cascade)
    rows.splice(i, 1);
  };
  const aside = setAsideBy(confirmed as Confirmation[], rows);
  for (const r of rows.filter((x) => aside.has(x.externalId) && x.status !== "DUPLICATE")) {
    await tx.update(reservations).set({ status: "DUPLICATE" }).where(eq(reservations.id, r.id));
    r.status = "DUPLICATE";
    await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: "DUPLICATE" }));
  }
  /** La fiche déclarée être ce séjour, quand elle n'est plus écartée : elle a changé à la source, où qu'elle l'ait mis. */
  const changed = (c: Confirmation) => declaredRecord(c, rows).filter((r) => !aside.has(r.externalId));
  /** Ce que la source dit d'un séjour, hors fiches écartées. */
  const speaking = (c: Confirmation) => [...covering(c, rows).filter((r) => !aside.has(r.externalId)), ...changed(c)];
  const takeovers = confirmed.filter((c) => c.kind === "AMOUNTS"), added: typeof confirmed = [];
  for (const row of confirmed.filter((c) => c.kind === "ADDED")) {
    const c = row as Confirmation;
    // tout ce que la source dit du séjour doit attendre ses montants : une annulation ou une réservation chiffrée l'emportent
    const cover = speaking(c);
    const heir = cover.length > 0 && cover.every((r) => inherits(c, r)) ? cover.find((r) => r.platformRef !== null && normRef(r.platformRef) === normRef(c.reference)) ?? cover[0] : undefined;
    if (!heir) { added.push(row); continue; }
    await withdraw(c.externalId);
    const same = takeovers.find((t) => t.externalId === heir.externalId);
    if (same) {
      // la fiche écartée le reste : la reprise déjà enregistrée en hérite
      if (row.replaced && !same.replaced) { await tx.update(statementConfirmations).set({ replaced: row.replaced }).where(eq(statementConfirmations.id, same.id)); same.replaced = row.replaced; }
      await tx.delete(statementConfirmations).where(eq(statementConfirmations.id, row.id));
    } else {
      const next = { kind: "AMOUNTS", externalId: heir.externalId, ...sourceBasis(heir) };
      await tx.update(statementConfirmations).set(next).where(eq(statementConfirmations.id, row.id));
      takeovers.push({ ...row, ...next });
    }
  }
  for (const row of takeovers) {
    let c = row as Confirmation;
    const r = rows.find((x) => x.externalId === c.externalId);
    if (!r) continue;
    // reçue sans référence, la réservation répond à celle de la ligne : le même séjour transmis à d'autres dates ne compte pas deux fois, et
    // son annulation sous cette référence ne laisse rien à compter
    const covered = coveredByOther({ ...r, platformRef: r.platformRef ?? c.reference }, rows.filter((x) => x.source !== STATEMENT_SOURCE)) || cancelledUnderReference(c, r, rows)
      || changed(c).some((x) => x.id !== r.id);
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
  for (const row of added) {
    const c = row as Confirmation;
    if (speaking(c).length > 0) { await withdraw(c.externalId); continue; }
    if (rows.some((r) => r.externalId === c.externalId) || addedOverlap(c, rows)) continue;
    const values = {
      ...takenOverValues(c), id: newId("res"), tenantId, propertyId, externalId: c.externalId, channel: c.channel, checkIn: c.checkIn, checkOut: c.checkOut,
      nights: diffDays(c.checkOut, c.checkIn), platformRef: c.reference, bookedAt: c.checkIn, source: STATEMENT_SOURCE, // date de réservation inconnue : celle de l'arrivée
    };
    const [r] = await tx.insert(reservations).values(values).returning();
    rows.push(r);
    await writeNights(tx, tenantId, propertyId, r.id, snapOf({ ...r, status: "CONFIRMED" }));
  }
}

/**
 * Rend à la source une fiche qu'une confirmation retirée écartait : elle redevient confirmée, sauf si une autre réservation de la source avec
 * hébergement occupe ses nuits ; une réservation sans hébergement, elle, lui cède la place. Une fiche qui a changé depuis a déjà retrouvé le
 * statut de la source.
 */
export async function releaseReplaced(tx: Tx, tenantId: string, propertyId: string, c: Confirmation): Promise<void> {
  if (!c.replaced) return;
  const rows = await tx.select().from(reservations).where(and(eq(reservations.tenantId, tenantId), eq(reservations.propertyId, propertyId)));
  const r = rows.find((x) => stillReplaces(c, x));
  if (!r || r.status !== "DUPLICATE") return;
  const others = rows.filter((x) => x.id !== r.id && x.source !== STATEMENT_SOURCE && x.status === "CONFIRMED" && x.checkIn < r.checkOut && r.checkIn < x.checkOut);
  if (others.some((x) => x.grossRoomCents > 0)) return;
  for (const [x, status] of [...others.map((o) => [o, "DUPLICATE"] as const), [r, "CONFIRMED"] as const]) {
    await tx.update(reservations).set({ status }).where(eq(reservations.id, x.id));
    await writeNights(tx, tenantId, propertyId, x.id, snapOf({ ...x, status }));
  }
}

/**
 * Remplace les réservations lues d'un logement (jamais les réservations de démonstration) par celles de la source donnée.
 * Une réservation vient d'une seule source à la fois : SuperHote dès qu'il est rattaché, PriceLabs sinon.
 * Les nuits suivent : supprimer une réservation supprime ses nuits (cascade), insérer en recrée.
 */
export async function replaceReservations(tx: Tx, tenantId: string, propertyId: string, rows: PlReservation[], source: Exclude<ReservationSource, "DEMO" | "STATEMENT">): Promise<void> {
  await tx.delete(reservations).where(and(eq(reservations.propertyId, propertyId), inArray(reservations.source, ["PRICELABS", "SUPERHOTE"])));
  await insertReservations(tx, tenantId, propertyId, rows, source);
}
