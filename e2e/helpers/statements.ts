import { Client } from "pg";
import type { EconomicModel } from "../../src/lib/engine/types";
import { mapReservation, type ShReservation } from "../../src/lib/integrations/superhote-map";
import { shReservations } from "../../src/lib/integrations/superhote-reservations";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded, superhoteRaw } from "../../src/test/statements-sample";

/** Relevés synthétiques, tels qu'un fichier déposé. */
export const csvFile = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });
export const airbnbFile = (text: string = AIRBNB_CSV) => csvFile("airbnb.csv", text);
export const bookingFile = () => csvFile("booking.csv", doubleEncoded(BOOKING_CSV));
/** Le même relevé avec une retenue de 129,00 € sur la première réservation, et trois réservations d'une autre annonce. */
export const AIRBNB_TWO_LISTINGS_REFUND = AIRBNB_CSV.replace(/(HMTEST001[0-2],.*?)"Studio fictif, balcon"/g, '$1"Autre logement fictif au nom particulièrement long pour un petit écran"')
  + `04/05/2026,,Régularisation de la résolution,HMTEST0001,Ancien voyageur,,03/02/2026,03/05/2026,3,"Studio fictif, balcon",,EUR,-129.00,,,,,\n`;

const MODEL = { channels: { AIRBNB: { commissionPct: 18.6, paymentFeePct: 0 }, BOOKING: { commissionPct: 17, paymentFeePct: 1.4 } } } as unknown as EconomicModel;

/** Enregistre en base les réservations que SuperHote aurait données pour ces relevés (le test n'a pas de compte SuperHote). */
export async function insertSourceReservations(c: Client, propertyId: string, source: ReturnType<typeof superhoteRaw> = superhoteRaw()): Promise<void> {
  const cancelled = { ...superhoteRaw()[0], id: "1099", external_id: "HMTESTCANC", status_label: "CANCELLED", checkin: "2026-04-27", checkout: "2026-04-29" };
  const rows = shReservations([...source, cancelled].map((r) => mapReservation(r) as ShReservation), MODEL);
  const { rows: [p] } = await c.query("select tenant_id from properties where id = $1", [propertyId]);
  for (const r of rows) {
    await c.query(`insert into reservations (id, tenant_id, property_id, external_id, channel, check_in, check_out, nights, gross_room_cents, cleaning_cents, commission_cents, payment_fee_cents, status, platform_ref, city_tax_cents, commission_estimated, payment_fee_estimated, booked_at, source)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, 'SUPERHOTE')`,
    [`res-e2e-${propertyId}-${r.externalId}`, p.tenant_id, propertyId, r.externalId, r.channel, r.checkIn, r.checkOut, r.nights, r.grossRoomCents, r.cleaningCents, r.commissionCents, r.paymentFeeCents, r.status, r.platformRef, r.cityTaxCents, r.commissionEstimated, r.paymentFeeEstimated ?? null, r.bookedAt]);
  }
}
