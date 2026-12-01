/**
 * Échantillon SYNTHÉTIQUE de relevés (US-054) : références, dates, voyageurs et montants inventés. Il reproduit les particularités de format
 * constatées sur les exports réels (versement en deux fois, régularisations, dédommagement, annulation ; colonne de taxe de séjour sans en-tête).
 * Aucune donnée réelle : le dépôt est public, un relevé réel n'y entre jamais.
 */
export const AIRBNB_CSV = `Date,Arrivée au plus tard le,Type,Code de confirmation,Statut de la réservation,Date de réservation,Date de début,Date de fin,Nuits,Logement,Détails,Devise,Montant,Versé,Frais de service,Frais de Versement sur carte bancaire,Frais de ménage,Revenus bruts
03/02/2026,03/09/2026,Payout,,,,,,,,Virement fictif,EUR,,254.78,,,,
03/02/2026,,Réservation,HMTEST0001,Ancien voyageur,,03/02/2026,03/05/2026,3,"Studio fictif, balcon",,EUR,254.78,,"58,22",,55.00,313.00
03/07/2026,03/14/2026,Payout,,,,,,,,Virement fictif,EUR,,370.37,,,,
03/07/2026,,Réservation,HMTEST0002,Ancien voyageur,,03/07/2026,03/09/2026,2,"Studio fictif, balcon",,EUR,370.37,,"84,63",,55.00,455.00
03/12/2026,03/19/2026,Payout,,,,,,,,Virement fictif,EUR,,213.27,,,,
03/12/2026,,Réservation,HMTEST0003,Ancien voyageur,,03/12/2026,03/14/2026,2,"Studio fictif, balcon",,EUR,106.63,,"24,36",,55.00,130.99
03/12/2026,,Réservation,HMTEST0003,Ancien voyageur,,03/12/2026,03/14/2026,2,"Studio fictif, balcon",,EUR,106.64,,"24,37",,55.00,131.01
03/16/2026,03/23/2026,Payout,,,,,,,,Virement fictif,EUR,,439.56,,,,
03/16/2026,,Réservation,HMTEST0004,Ancien voyageur,,03/16/2026,03/19/2026,3,"Studio fictif, balcon",,EUR,439.56,,"100,44",,55.00,540.00
03/21/2026,03/28/2026,Payout,,,,,,,,Virement fictif,EUR,,258.85,,,,
03/21/2026,,Réservation,HMTEST0005,Ancien voyageur,,03/21/2026,03/23/2026,2,"Studio fictif, balcon",,EUR,258.85,,"59,15",,55.00,318.00
03/21/2026,,Régularisation,HMTEST0005,Ancien voyageur,,03/21/2026,03/23/2026,2,"Studio fictif, balcon",,EUR,15.00,,,,,
03/21/2026,,Régularisation,HMTEST0005,Ancien voyageur,,03/21/2026,03/23/2026,2,"Studio fictif, balcon",,EUR,-15.00,,,,,
03/26/2026,04/02/2026,Payout,,,,,,,,Virement fictif,EUR,,327.23,,,,
03/26/2026,,Réservation,HMTEST0006,Ancien voyageur,,03/26/2026,03/28/2026,2,"Studio fictif, balcon",,EUR,327.23,,"74,77",,55.00,402.00
03/30/2026,04/06/2026,Payout,,,,,,,,Virement fictif,EUR,,297.11,,,,
03/30/2026,,Réservation,HMTEST0007,Ancien voyageur,,03/30/2026,04/02/2026,3,"Studio fictif, balcon",,EUR,297.11,,"67,89",,55.00,365.00
03/30/2026,,Versement de résolution,HMTEST0007,Ancien voyageur,,03/30/2026,04/02/2026,3,"Studio fictif, balcon",Dédommagement fictif,EUR,25.00,,,,,25.00
04/05/2026,04/12/2026,Payout,,,,,,,,Virement fictif,EUR,,397.23,,,,
04/05/2026,,Réservation,HMTEST0008,Ancien voyageur,,04/05/2026,04/07/2026,2,"Studio fictif, balcon",,EUR,397.23,,"90,77",,55.00,488.00
04/10/2026,04/17/2026,Payout,,,,,,,,Virement fictif,EUR,,223.85,,,,
04/10/2026,,Réservation,HMTEST0009,Ancien voyageur,,04/10/2026,04/12/2026,2,"Studio fictif, balcon",,EUR,223.85,,"51,15",,55.00,275.00
04/14/2026,04/21/2026,Payout,,,,,,,,Virement fictif,EUR,,354.90,,,,
04/14/2026,,Réservation,HMTEST0010,Ancien voyageur,,04/14/2026,04/17/2026,3,"Studio fictif, balcon",,EUR,354.90,,"81,10",,55.00,436.00
04/19/2026,04/26/2026,Payout,,,,,,,,Virement fictif,EUR,,241.76,,,,
04/19/2026,,Réservation,HMTEST0011,Ancien voyageur,,04/19/2026,04/21/2026,2,"Studio fictif, balcon",,EUR,241.76,,"55,24",,55.00,297.00
04/24/2026,05/01/2026,Payout,,,,,,,,Virement fictif,EUR,,285.71,,,,
04/24/2026,,Réservation,HMTEST0012,Ancien voyageur,,04/24/2026,04/26/2026,2,"Studio fictif, balcon",,EUR,285.71,,"65,29",,55.00,351.00
04/27/2026,,Réservation,HMTESTCANC,Annulée par le voyageur,,04/27/2026,04/29/2026,2,"Studio fictif, balcon",,EUR,31.00,,"1,20",,55.00,32.20
`;

/** Les lignes sans « by_booking » précédé d'un montant n'ont pas la colonne de taxe : la taxe est alors versée avec le net. */
export const BOOKING_CSV = `Type,"Numéro de réservation",Arrivée,Checkout,"Nom du client","Prestataire de paiement","Statut de la réservation",Devise,"Statut du paiement",Montant,Commission,"Frais de service de paiement",Net,"Date du paiement","Identifiant du paiement"
Réservation,9000000001,4\u00a0mai\u00a02026,6\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-30.60,by_booking,370.60,-57.80,-4.76,277.44,7\u00a0mai\u00a02026,TEST
Réservation,9000000002,8\u00a0mai\u00a02026,11\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-45.45,by_booking,550.45,-85.85,-7.07,412.08,12\u00a0mai\u00a02026,TEST
Réservation,9000000003,13\u00a0mai\u00a02026,15\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-23.58,by_booking,285.58,-44.54,-3.67,213.79,16\u00a0mai\u00a02026,TEST
Réservation,9000000004,18\u00a0mai\u00a02026,20\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,by_booking,643.10,-100.30,-8.26,534.54,21\u00a0mai\u00a02026,TEST
Réservation,9000000005,22\u00a0mai\u00a02026,25\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-28.62,by_booking,346.62,-54.06,-4.45,259.49,26\u00a0mai\u00a02026,TEST
Réservation,9000000006,27\u00a0mai\u00a02026,29\u00a0mai\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-37.53,by_booking,454.53,-70.89,-5.84,340.27,30\u00a0mai\u00a02026,TEST
Réservation,9000000007,2\u00a0juin\u00a02026,4\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-32.04,by_booking,388.04,-60.52,-4.98,290.50,5\u00a0juin\u00a02026,TEST
Réservation,9000000008,6\u00a0juin\u00a02026,9\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,by_booking,601.68,-93.84,-7.73,500.11,10\u00a0juin\u00a02026,TEST
Réservation,9000000009,11\u00a0juin\u00a02026,13\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-24.66,by_booking,298.66,-46.58,-3.84,223.58,14\u00a0juin\u00a02026,TEST
Réservation,9000000010,16\u00a0juin\u00a02026,18\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-40.59,by_booking,491.59,-76.67,-6.31,368.02,19\u00a0juin\u00a02026,TEST
Réservation,9000000011,20\u00a0juin\u00a02026,23\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,-29.97,by_booking,362.97,-56.61,-4.66,271.73,24\u00a0juin\u00a02026,TEST
Réservation,9000000012,25\u00a0juin\u00a02026,27\u00a0juin\u00a02026,Voyageur Fictif,Prestataire fictif,ok,EUR,by_booking,433.82,-67.66,-5.57,360.59,28\u00a0juin\u00a02026,TEST
`;

/** Le même relevé encodé deux fois, comme l'export réel. */
export const doubleEncoded = (text: string): string => Buffer.from(text, "utf8").toString("latin1");

/** `airbnbDiscount` : réduction payée par Airbnb, retirée du total du voyageur et pas du versement (absente du relevé). */
type Src = { airbnbDiscount?: number; id: string; external_id: string; platform_name: string; checkin: string; checkout: string; total: number; payout: number; cleaning: number; tax: number; taxType: string; fees: number };
const SOURCE: Src[] = [
  { id: "1001", external_id: "HMTEST0001", platform_name: "Airbnb", checkin: "2026-03-02", checkout: "2026-03-05", total: 325.40, payout: 254.78, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 58.22 },
  { id: "1002", external_id: "HMTEST0002", platform_name: "Airbnb", checkin: "2026-03-07", checkout: "2026-03-09", airbnbDiscount: 6.40, total: 461.00, payout: 370.37, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 84.63 },
  { id: "1003", external_id: "HMTEST0003", platform_name: "Airbnb", checkin: "2026-03-12", checkout: "2026-03-14", total: 274.40, payout: 213.27, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 48.73 },
  { id: "1004", external_id: "HMTEST0004", platform_name: "Airbnb", checkin: "2026-03-16", checkout: "2026-03-19", total: 552.40, payout: 439.56, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 100.44 },
  { id: "1005", external_id: "HMTEST0005", platform_name: "Airbnb", checkin: "2026-03-21", checkout: "2026-03-23", total: 330.40, payout: 258.85, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 59.15 },
  { id: "1006", external_id: "HMTEST0006", platform_name: "Airbnb", checkin: "2026-03-26", checkout: "2026-03-28", total: 414.40, payout: 327.23, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 74.77 },
  { id: "1007", external_id: "HMTEST0007", platform_name: "Airbnb", checkin: "2026-03-30", checkout: "2026-04-02", total: 377.40, payout: 297.11, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 67.89 },
  { id: "1008", external_id: "HMTEST0008", platform_name: "Airbnb", checkin: "2026-04-05", checkout: "2026-04-07", total: 500.40, payout: 397.23, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 90.77 },
  { id: "1009", external_id: "HMTEST0009", platform_name: "Airbnb", checkin: "2026-04-10", checkout: "2026-04-12", total: 287.40, payout: 223.85, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 51.15 },
  { id: "1010", external_id: "HMTEST0010", platform_name: "Airbnb", checkin: "2026-04-14", checkout: "2026-04-17", total: 448.40, payout: 354.90, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 81.10 },
  { id: "1011", external_id: "HMTEST0011", platform_name: "Airbnb", checkin: "2026-04-19", checkout: "2026-04-21", total: 309.40, payout: 241.76, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 55.24 },
  { id: "1012", external_id: "HMTEST0012", platform_name: "Airbnb", checkin: "2026-04-24", checkout: "2026-04-26", total: 363.40, payout: 285.71, cleaning: 55.00, tax: 12.40, taxType: "guest_exclusive_tax_remitted_by_airbnb", fees: 65.29 },
  { id: "2001", external_id: "9000000001", platform_name: "Booking.com", checkin: "2026-05-04", checkout: "2026-05-06", total: 370.60, payout: 277.44, cleaning: 45.00, tax: 30.60, taxType: "city_tax", fees: 57.80 },
  { id: "2002", external_id: "9000000002", platform_name: "Booking.com", checkin: "2026-05-08", checkout: "2026-05-11", total: 550.45, payout: 412.08, cleaning: 45.00, tax: 45.45, taxType: "city_tax", fees: 85.85 },
  { id: "2003", external_id: "9000000003", platform_name: "Booking.com", checkin: "2026-05-13", checkout: "2026-05-15", total: 285.58, payout: 213.79, cleaning: 45.00, tax: 23.58, taxType: "city_tax", fees: 44.54 },
  { id: "2004", external_id: "9000000004", platform_name: "Booking.com", checkin: "2026-05-18", checkout: "2026-05-20", total: 643.10, payout: 534.54, cleaning: 45.00, tax: 53.10, taxType: "city_tax", fees: 100.30 },
  { id: "2005", external_id: "9000000005", platform_name: "Booking.com", checkin: "2026-05-22", checkout: "2026-05-25", total: 346.62, payout: 259.49, cleaning: 45.00, tax: 28.62, taxType: "city_tax", fees: 54.06 },
  { id: "2006", external_id: "9000000006", platform_name: "Booking.com", checkin: "2026-05-27", checkout: "2026-05-29", total: 454.53, payout: 340.27, cleaning: 45.00, tax: 37.53, taxType: "city_tax", fees: 70.89 },
  { id: "2007", external_id: "9000000007", platform_name: "Booking.com", checkin: "2026-06-02", checkout: "2026-06-04", total: 388.04, payout: 290.50, cleaning: 45.00, tax: 32.04, taxType: "city_tax", fees: 60.52 },
  { id: "2008", external_id: "9000000008", platform_name: "Booking.com", checkin: "2026-06-06", checkout: "2026-06-09", total: 601.68, payout: 500.11, cleaning: 45.00, tax: 49.68, taxType: "city_tax", fees: 93.84 },
  { id: "2009", external_id: "9000000009", platform_name: "Booking.com", checkin: "2026-06-11", checkout: "2026-06-13", total: 298.66, payout: 223.58, cleaning: 45.00, tax: 24.66, taxType: "city_tax", fees: 46.58 },
  { id: "2010", external_id: "9000000010", platform_name: "Booking.com", checkin: "2026-06-16", checkout: "2026-06-18", total: 491.59, payout: 368.02, cleaning: 45.00, tax: 40.59, taxType: "city_tax", fees: 76.67 },
  { id: "2011", external_id: "9000000011", platform_name: "Booking.com", checkin: "2026-06-20", checkout: "2026-06-23", total: 362.97, payout: 271.73, cleaning: 45.00, tax: 29.97, taxType: "city_tax", fees: 56.61 },
  { id: "2012", external_id: "9000000012", platform_name: "Booking.com", checkin: "2026-06-25", checkout: "2026-06-27", total: 433.82, payout: 360.59, cleaning: 45.00, tax: 35.82, taxType: "city_tax", fees: 67.66 },
];

/** Les mêmes 24 réservations telles que l'API SuperHote les renvoie. */
export const superhoteRaw = () => SOURCE.map((r) => ({
  id: r.id, rental_id: "r1", external_id: r.external_id, platform_name: r.platform_name, status_label: "CONFIRMED", checkin: r.checkin, checkout: r.checkout,
  total_price: r.total, host_payout: r.payout, booked_at: "2026-01-15", updated_at: "2026-11-01T10:00:00Z",
  price_details: [{ type: "cleaning_fee", total: r.cleaning }, { type: r.taxType, total: r.tax }, ...(r.airbnbDiscount ? [{ type: "other", label: "Réduction financée par Airbnb", total: -r.airbnbDiscount }] : [])],
  host_fees: [{ type: "host_platform_commission", total: r.fees }],
}));

/**
 * La source telle qu'elle arrive quand elle ne transmet pas certaines lignes : taxe de séjour absente de deux réservations dont le relevé
 * l'inclut dans le montant sans la détailler (9000000004 et 9000000008), et une réservation reçue à 0 € (par défaut 9000000012).
 */
export const superhoteGappedRaw = (empty: string = "9000000012") => superhoteRaw().map((r) => {
  const untaxed: Record<string, { total_price: number; host_payout: number }> = { "9000000004": { total_price: 590.00, host_payout: 481.44 }, "9000000008": { total_price: 552.00, host_payout: 450.43 } };
  if (r.external_id === empty) return { ...r, total_price: 0, host_payout: 0, price_details: [], host_fees: [] };
  const u = untaxed[r.external_id];
  return u ? { ...r, ...u, price_details: r.price_details.filter((d) => d.type === "cleaning_fee") } : r;
});
