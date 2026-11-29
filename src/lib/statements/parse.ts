/** Reconnaît le canal d'un relevé à son en-tête et le lit (US-054). */
import { parseAirbnb } from "./airbnb";
import { parseBooking } from "./booking";
import { fixDoubleUtf8 } from "./csv";
import { StatementError, type Statement } from "./types";

export function parseStatement(text: string): Statement {
  const head = fixDoubleUtf8(text.slice(0, 4000).split("\n", 1)[0] ?? "");
  if (head.includes("Code de confirmation")) return parseAirbnb(text);
  if (head.includes("Numéro de réservation")) return parseBooking(text);
  throw new StatementError("Relevé non reconnu : déposez l'export CSV des transactions Airbnb ou le relevé de versements Booking.com, en français.");
}
