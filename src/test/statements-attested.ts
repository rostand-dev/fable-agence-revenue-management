/** Aide de test (US-054) : un logement dont le rapprochement est attesté, comme dans la réalité (lecture SuperHote puis import des relevés synthétiques). */
import { withTenant } from "@/db/tenant";
import type { EconomicModel } from "@/lib/engine/types";
import { mapReservation, type ShReservation } from "@/lib/integrations/superhote-map";
import type { PortfolioActor } from "@/lib/services/portfolio";
import { reconcileReservations } from "@/lib/services/reservation-ingest";
import { importStatement } from "@/lib/services/statements";
import { setBookingCollection } from "@/lib/services/validations";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded, superhoteRaw } from "./statements-sample";

export const SOURCE_MODEL = { channels: { AIRBNB: { commissionPct: 18.6, paymentFeePct: 0 }, BOOKING: { commissionPct: 17, paymentFeePct: 1.4 } } } as unknown as EconomicModel;
export const sourceReservations = () => superhoteRaw().map((r) => mapReservation(r) as ShReservation);
/** La réservation annulée du relevé Airbnb, annulée aussi à la source : elle sort de l'échantillon. */
export const sourceCancelled = () => mapReservation({ ...superhoteRaw()[0], id: "1099", external_id: "HMTESTCANC", status_label: "CANCELLED", checkin: "2026-04-27", checkout: "2026-04-29" }) as ShReservation;
/** Relevé Airbnb avec une retenue de 129,00 € sur la première réservation (remboursement accordé au voyageur). */
export const REFUNDED_CSV = AIRBNB_CSV + `04/05/2026,,Régularisation de la résolution,HMTEST0001,Ancien voyageur,,03/02/2026,03/05/2026,3,"Studio fictif, balcon",,EUR,-129.00,,,,,\n`;
export const readSource = (tenantId: string, propertyId: string, reservations: ShReservation[], readAt = new Date()) =>
  withTenant(tenantId, (tx) => reconcileReservations(tx, { tenantId, propertyId, model: SOURCE_MODEL, reservations, readAt }));

export async function attestFromStatements(actor: PortfolioActor, propertyId: string): Promise<void> {
  await readSource(actor.tenantId, propertyId, [...sourceReservations(), sourceCancelled()]);
  await setBookingCollection(actor, propertyId, "PLATFORM");
  await importStatement(actor, propertyId, AIRBNB_CSV, []);
  await importStatement(actor, propertyId, doubleEncoded(BOOKING_CSV), []);
}
