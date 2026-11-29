/**
 * Export CSV des transactions Airbnb (« Montant payé », langue française), format constaté le 29/11/2026.
 * Une réservation peut s'étaler sur plusieurs lignes (versements échelonnés, régularisations) : elles sont regroupées par code de confirmation.
 * « Montant » d'une ligne « Réservation » est la somme versée à l'hôte (ménage compris, taxes reversées par Airbnb exclues).
 * Les lignes « Payout » (virements) sont ignorées sans lire leur détail, qui contient des coordonnées bancaires.
 */
import { amountCents, columns, isoOf, parseCsv } from "./csv";
import { StatementError, type Statement, type StatementLine } from "./types";

const COLS = ["Type", "Code de confirmation", "Statut de la réservation", "Date de début", "Date de fin", "Logement", "Devise", "Montant", "Frais de service", "Frais de Versement sur carte bancaire", "Revenus bruts"] as const;
const ADJUSTMENTS = new Set(["Régularisation", "Régularisation de la résolution"]);
/** Dédommagement versé à l'hôte (dégâts, litige) : ce n'est pas un revenu d'hébergement. */
const DAMAGE = "Versement de résolution";

const usDate = (raw: string): string | null => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim()); return m ? isoOf(+m[3], +m[1], +m[2]) : null; };
const euroText = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " €";

export function parseAirbnb(text: string): Statement {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new StatementError("Fichier vide.");
  const col = columns(header, COLS, "un export de transactions Airbnb en français");
  const ignored: Record<string, number> = {};
  const skip = (why: string) => { ignored[why] = (ignored[why] ?? 0) + 1; };
  type Acc = StatementLine & { bookings: number };
  const byRef = new Map<string, Acc>();
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  for (const [i, r] of rows.entries()) {
    const get = (k: (typeof COLS)[number]) => (r[col[k]] ?? "").trim();
    const type = get("Type"), reference = get("Code de confirmation");
    if (type === "Payout") { skip("virements"); continue; }
    if (type === DAMAGE) { skip("dédommagements (versement de résolution)"); continue; }
    if (!reference && type === "Réservation") throw new StatementError(`Ligne ${i + 2} : réservation sans code de confirmation. Le fichier est incomplet.`);
    if (!reference) { skip(`lignes sans réservation (${type.slice(0, 40) || "type vide"})`); continue; }
    let line = byRef.get(reference);
    if (!line) {
      line = { channel: "AIRBNB", reference, listing: get("Logement") || null, checkIn: usDate(get("Date de début")), checkOut: usDate(get("Date de fin")), cancelled: false, amountCents: 0, commissionCents: 0, paymentFeeCents: 0, taxWithheldCents: null, payoutCents: 0, adjustments: [], issues: [], bookings: 0 };
      byRef.set(reference, line);
    }
    line.listing ||= get("Logement") || null;
    const issue = (m: string) => { if (!line!.issues.includes(m)) line!.issues.push(m); };
    if (r.length !== header.length) issue("ligne mal formée dans le fichier");
    if (usDate(get("Date de début")) !== line.checkIn || usDate(get("Date de fin")) !== line.checkOut) issue("dates différentes d'une ligne à l'autre");
    if (get("Devise") !== "EUR") issue(`devise ${get("Devise") || "absente"} : seul l'euro est comparé`);
    const paid = amountCents(get("Montant"));
    if (paid === null) issue("montant illisible");
    line.payoutCents = add(line.payoutCents, paid);
    if (type === "Réservation") {
      line.bookings++;
      if (get("Statut de la réservation").startsWith("Annulée")) line.cancelled = true;
      line.amountCents = add(line.amountCents, amountCents(get("Revenus bruts")));
      line.commissionCents = add(line.commissionCents, amountCents(get("Frais de service")));
      const card = get("Frais de Versement sur carte bancaire");
      line.paymentFeeCents = add(line.paymentFeeCents, card === "" ? 0 : amountCents(card));
    } else if (ADJUSTMENTS.has(type)) {
      if (paid !== null) line.adjustments.push({ label: `${type} (${euroText(paid)})`, cents: paid });
    } else issue(`type de ligne non reconnu : ${type.slice(0, 40)}`);
  }
  const lines: StatementLine[] = [...byRef.values()].map(({ bookings, ...l }) => {
    if (!l.checkIn || !l.checkOut) l.issues.push("dates illisibles");
    if (bookings === 0) l.issues.push("régularisation sans la ligne de réservation (versement hors du fichier)");
    return l;
  });
  return { channel: "AIRBNB", lines, ignored };
}
