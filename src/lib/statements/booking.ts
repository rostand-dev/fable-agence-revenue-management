/**
 * Export CSV des relevés de versement Booking.com (français), format constaté le 29/11/2026.
 * Particularités : texte parfois encodé deux fois ; certaines lignes ont UN champ de plus que l'en-tête, juste après « Devise » :
 * la taxe de séjour retenue par Booking.com (négative). Cette lecture n'est acceptée que si la ligne se recompose au centime :
 * Net = Montant + taxe + Commission + Frais de service de paiement.
 */
import { amountCents, columns, fixDoubleUtf8, isoOf, parseCsv } from "./csv";
import { StatementError, type Statement, type StatementLine } from "./types";

const COLS = ["Type", "Numéro de réservation", "Arrivée", "Checkout", "Statut de la réservation", "Devise", "Montant", "Commission", "Frais de service de paiement", "Net"] as const;
const MONTHS: Record<string, number> = { janv: 1, janvier: 1, févr: 2, février: 2, mars: 3, avr: 4, avril: 4, mai: 5, juin: 6, juil: 7, juillet: 7, août: 8, sept: 9, septembre: 9, oct: 10, octobre: 10, nov: 11, novembre: 11, déc: 12, décembre: 12 };

/** « 30 déc. 2025 » (espaces insécables compris) ou AAAA-MM-JJ. */
export function frDate(raw: string): string | null {
  const s = raw.replace(/[  ]/g, " ").trim().toLowerCase();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return isoOf(+iso[1], +iso[2], +iso[3]);
  const m = /^(\d{1,2})(?:er)?\s+([a-zéû]+)\.?\s+(\d{4})$/.exec(s);
  const month = m ? MONTHS[m[2]] : undefined;
  return m && month ? isoOf(+m[3], month, +m[1]) : null;
}

export function parseBooking(text: string): Statement {
  const [header, ...rows] = parseCsv(fixDoubleUtf8(text));
  if (!header) throw new StatementError("Fichier vide.");
  const col = columns(header, COLS, "un relevé de versements Booking.com en français");
  const ignored: Record<string, number> = {};
  const byRef = new Map<string, StatementLine>();
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  for (const [i, r] of rows.entries()) {
    const extra = r.length === header.length + 1 ? 1 : 0;
    const get = (k: (typeof COLS)[number]) => (r[col[k] + (col[k] > col["Devise"] ? extra : 0)] ?? "").trim();
    const type = get("Type"), reference = get("Numéro de réservation");
    if ((!reference || reference === "-") && /^réservation$/i.test(type)) throw new StatementError(`Ligne ${i + 2} : réservation sans numéro. Le fichier est incomplet.`);
    if (!reference || reference === "-") { const why = `lignes sans réservation (${type.slice(0, 40) || "type vide"})`; ignored[why] = (ignored[why] ?? 0) + 1; continue; }
    const status = get("Statut de la réservation").toLowerCase();
    const checkIn = frDate(get("Arrivée")), checkOut = frDate(get("Checkout"));
    let line = byRef.get(reference);
    const first = !line;
    if (!line) {
      line = { channel: "BOOKING", reference, listing: null, checkIn, checkOut, cancelled: false, amountCents: 0, commissionCents: 0, paymentFeeCents: 0, taxWithheldCents: null, payoutCents: 0, adjustments: [], issues: [] };
      byRef.set(reference, line);
    }
    const issue = (m: string) => { if (!line!.issues.includes(m)) line!.issues.push(m); };
    if (r.length !== header.length && !extra) issue("ligne mal formée dans le fichier");
    if (checkIn !== line.checkIn || checkOut !== line.checkOut) issue("dates différentes d'une ligne à l'autre");
    if (get("Devise") !== "EUR") issue(`devise ${get("Devise") || "absente"} : seul l'euro est comparé`);
    if (!/^réservation$/i.test(type)) issue(`type de ligne non reconnu : ${type.slice(0, 40)}`);
    if (/cancel|annul/.test(status)) line.cancelled = true;
    else if (status !== "ok") issue(`statut non reconnu : ${status.slice(0, 40) || "vide"}`);
    const amount = amountCents(get("Montant")), commission = amountCents(get("Commission")), fee = amountCents(get("Frais de service de paiement")), net = amountCents(get("Net"));
    const tax = extra ? amountCents(r[col["Devise"] + 1]) : null;
    if (amount === null || commission === null || fee === null || net === null || (extra && tax === null)) issue("montant illisible");
    else if (Math.abs(amount + (tax ?? 0) + commission + fee - net) > 1) issue("le total de la ligne ne se recompose pas");
    line.amountCents = add(line.amountCents, amount);
    line.commissionCents = add(line.commissionCents, commission === null ? null : 0 - commission);
    line.paymentFeeCents = add(line.paymentFeeCents, fee === null ? null : 0 - fee);
    line.payoutCents = add(line.payoutCents, net);
    // une réservation sur plusieurs lignes doit porter la taxe de la même façon partout
    if (first) line.taxWithheldCents = tax === null ? null : 0 - tax;
    else if ((tax === null) !== (line.taxWithheldCents === null)) issue("taxe de séjour présente sur une partie des lignes seulement");
    else if (tax !== null) line.taxWithheldCents = line.taxWithheldCents! - tax;
  }
  const lines = [...byRef.values()];
  for (const l of lines) if (!l.checkIn || !l.checkOut) l.issues.push("dates illisibles");
  return { channel: "BOOKING", lines, ignored };
}
