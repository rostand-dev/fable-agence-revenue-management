/**
 * Ce que le navigateur et le serveur partagent sur les relevés (US-054). Aucune dépendance autre que des types :
 * importer ici n'embarque rien du serveur dans la page.
 */
import type { StatementChannel, StatementLine } from "./types";

export const STATEMENT_CHANNEL_LABEL: Record<StatementChannel, string> = { AIRBNB: "Airbnb", BOOKING: "Booking.com" };

/** Taille maximale d'un relevé déposé (la requête d'une action serveur est limitée à 1 Mo). */
export const MAX_STATEMENT_BYTES = 900_000;
export const STATEMENT_TOO_LARGE = "Fichier trop volumineux (900 Ko au maximum) : exportez une période plus courte.";

/** Annonces nommées par un relevé, avec leur nombre de réservations. */
export function listingsOf(lines: StatementLine[]): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const l of lines) if (l.listing) m.set(l.listing, (m.get(l.listing) ?? 0) + 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, "fr"));
}
