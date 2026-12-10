import { and, desc, eq, exists, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { cache } from "react";
import { db, schema } from "@/db";

import type { ISODate } from "./dates";

const { opportunities, properties, revenueActions, reviewRuns, reservations } = schema;

export const openCount = cache(async (tenantId: string): Promise<number> => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(opportunities).where(and(eq(opportunities.tenantId, tenantId), eq(opportunities.status, "OPEN")));
  return r?.n ?? 0;
});
export const listProperties = cache(async (tenantId: string) => db.select().from(properties).where(eq(properties.tenantId, tenantId)).orderBy(properties.createdAt));
/** Menu latéral : le strict nécessaire (identifiant, nom, statut), du plus ancien au plus récent. */
export const menuPropertyList = cache(async (tenantId: string) => db.select({ id: properties.id, name: properties.name, status: properties.status, isDemo: properties.isDemo, kind: properties.kind, city: properties.city, strategyVersion: properties.strategyVersion }).from(properties).where(eq(properties.tenantId, tenantId)).orderBy(properties.createdAt));
export const lastReview = cache(async (tenantId: string) => (await db.select().from(reviewRuns).where(eq(reviewRuns.tenantId, tenantId)).orderBy(desc(reviewRuns.startedAt)).limit(1))[0] ?? null);

export async function listOpportunities(tenantId: string, statuses: string[]) {
  const rows = await db.select().from(opportunities).where(and(eq(opportunities.tenantId, tenantId), inArray(opportunities.status, statuses))).orderBy(desc(opportunities.veto), desc(opportunities.priority), desc(opportunities.createdAt)).limit(200);
  const acts = rows.length ? await db.select().from(revenueActions).where(inArray(revenueActions.opportunityId, rows.map((r) => r.id))) : [];
  const byOpp = new Map(acts.map((a) => [a.opportunityId, a]));
  return rows.map((o) => ({ ...o, action: byOpp.get(o.id) ?? null }));
}
export type OppWithAction = Awaited<ReturnType<typeof listOpportunities>>[number];

export const RECENT_DECISIONS = 10;
/** Dernières décisions rendues (approbations, rejets, inactions retenues), de la plus récente à la plus ancienne, avec leur action. */
export async function recentDecisions(tenantId: string, limit = RECENT_DECISIONS) {
  const rows = await db.select().from(opportunities).where(and(eq(opportunities.tenantId, tenantId), eq(opportunities.status, "DECIDED"), isNotNull(opportunities.decidedAt))).orderBy(desc(opportunities.decidedAt), desc(opportunities.id)).limit(limit);
  const acts = rows.length ? await db.select().from(revenueActions).where(and(eq(revenueActions.tenantId, tenantId), inArray(revenueActions.opportunityId, rows.map((r) => r.id)))) : [];
  const byOpp = new Map(acts.map((a) => [a.opportunityId, a]));
  return rows.map((o) => ({ ...o, action: byOpp.get(o.id) ?? null }));
}
export type Decision = Awaited<ReturnType<typeof recentDecisions>>[number];

/**
 * Réservations de l'espace qui touchent la période [from, to[ (arrivée avant `to`, départ après `from`), avec les seules colonnes des indicateurs.
 * Les écrans de synthèse (tableau de bord, liste des logements) ne lisent que les trois derniers mois : charger tout l'historique (deux ans et plus,
 * des milliers de lignes sur un portefeuille de 100 logements) puis le trier en mémoire coûtait ~300 ms de processeur par page (US-124).
 * Une réservation hors période n'apporte aucune nuit à ces mois : le résultat est identique à celui du chargement complet.
 */
export async function reservationsOverlapping(tenantId: string, from: ISODate, to: ISODate) {
  return db.select({
    propertyId: reservations.propertyId, channel: reservations.channel, checkIn: reservations.checkIn, checkOut: reservations.checkOut, nights: reservations.nights,
    grossRoomCents: reservations.grossRoomCents, commissionCents: reservations.commissionCents, paymentFeeCents: reservations.paymentFeeCents, bookedAt: reservations.bookedAt,
    status: reservations.status, refundCents: reservations.refundCents,
  }).from(reservations).where(and(eq(reservations.tenantId, tenantId), gt(reservations.checkOut, from), lt(reservations.checkIn, to)));
}

/** Logements de l'espace qui ont au moins une réservation lue (quelle que soit sa date) : un logement sans aucune réservation n'a pas d'historique, il n'entre pas dans les moyennes. */
export async function propertiesWithReservations(tenantId: string): Promise<Set<string>> {
  // un `exists` par logement (index reservations_prop) : s'arrête à la première réservation trouvée, sans parcourir ni dédoublonner l'historique entier de l'espace
  const rows = await db.select({ id: properties.id }).from(properties).where(and(eq(properties.tenantId, tenantId), exists(db.select({ one: sql`1` }).from(reservations).where(and(eq(reservations.propertyId, properties.id), eq(reservations.tenantId, tenantId))))));
  return new Set(rows.map((r) => r.id));
}
