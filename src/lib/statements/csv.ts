/** Lecture d'un CSV à virgules (RFC 4180) : guillemets, virgules et retours à la ligne entre guillemets, fins de ligne CRLF. */
import { StatementError } from "./types";

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const s = text.replace(/^﻿/, "");
  const endRow = () => { row.push(cell); cell = ""; if (row.length > 1 || row[0].trim() !== "") rows.push(row); row = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (quoted) throw new StatementError("Fichier CSV incomplet : un guillemet n'est pas refermé.");
  if (cell !== "" || row.length) endRow();
  return rows;
}

/**
 * Répare un texte UTF-8 encodé deux fois (constaté sur l'export Booking.com : « RÃ©servation »). Sans effet sur un texte sain :
 * la réparation n'est retenue que si tous les caractères tiennent sur un octet et que le résultat est de l'UTF-8 valide.
 */
export function fixDoubleUtf8(text: string): string {
  if (!/[Â-ô][\u0080-¿]/.test(text) || /[^\u0000-ÿ]/.test(text)) return text;
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return text; }
}

/** « 123,45 », « 654.32 », « -98.70 » → centimes ; null si vide ou illisible (jamais deviné). */
export function amountCents(raw: string | undefined): number | null {
  const m = /^(-?)(\d{1,9})(?:[.,](\d{1,2}))?$/.exec((raw ?? "").trim());
  if (!m) return null;
  const v = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] && v !== 0 ? -v : v;
}

/** Date valide au format AAAA-MM-JJ, sinon null. */
export function isoOf(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

/** Index des colonnes par nom ; erreur lisible si une colonne attendue manque. */
export function columns<K extends string>(header: string[], names: readonly K[], what: string): Record<K, number> {
  const norm = header.map((h) => h.trim());
  const out = {} as Record<K, number>, missing: string[] = [];
  for (const n of names) { const i = norm.indexOf(n); if (i < 0) missing.push(n); else out[n] = i; }
  if (missing.length) throw new StatementError(`Ce fichier n'est pas ${what} : colonne${missing.length > 1 ? "s" : ""} absente${missing.length > 1 ? "s" : ""} (${missing.join(", ")}).`);
  return out;
}
