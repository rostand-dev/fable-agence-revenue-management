import { describe, expect, it } from "vitest";
import { AIRBNB_CSV, BOOKING_CSV, doubleEncoded } from "@/test/statements-sample";
import { amountCents, fixDoubleUtf8, parseCsv } from "./csv";
import { frDate } from "./booking";
import { parseStatement } from "./parse";
import { StatementError } from "./types";

const AIR_HEAD = AIRBNB_CSV.split("\n")[0], BOOK_HEAD = BOOKING_CSV.split("\n")[0];
const airRow = (o: Partial<Record<"type" | "ref" | "status" | "in" | "out" | "currency" | "paid" | "fee" | "gross", string>> = {}) => {
  const v = { type: "Réservation", ref: "HMX", status: "Ancien voyageur", in: "10/01/2026", out: "10/03/2026", currency: "EUR", paid: "100.00", fee: "20.00", gross: "120.00", ...o };
  return `10/01/2026,,${v.type},${v.ref},${v.status},,${v.in},${v.out},2,Annonce,,${v.currency},${v.paid},,${v.fee},,,${v.gross}`;
};
const air = (...rows: string[]) => parseStatement([AIR_HEAD, ...rows].join("\n"));
const bookRow = (o: Partial<Record<"type" | "ref" | "status" | "tax" | "amount" | "commission" | "fee" | "net", string>> = {}) => {
  const v = { type: "Réservation", ref: "9100", status: "ok", tax: "", amount: "360.00", commission: "-54.00", fee: "-4.50", net: "301.50", ...o };
  return [v.type, v.ref, "9 avr. 2026", "11 avr. 2026", "X", "Y", v.status, "EUR", ...(v.tax ? [v.tax] : []), "by_booking", v.amount, v.commission, v.fee, v.net, "14 avr. 2026", "Z"].join(",");
};
const book = (...rows: string[]) => parseStatement([BOOK_HEAD, ...rows].join("\n"));

describe("CSV", () => {
  it("lit guillemets, virgules, retours à la ligne, BOM et CRLF", () => {
    expect(parseCsv('﻿a,b\r\n"x,1","il dit ""oui""\nencore"\r\n\r\n')).toEqual([["a", "b"], ["x,1", 'il dit "oui"\nencore']]);
    expect(() => parseCsv('a\n"ouvert')).toThrow(StatementError);
  });
  it("montants à virgule ou à point ; tout le reste est illisible, jamais zéro", () => {
    expect([amountCents("123,45"), amountCents("654.32"), amountCents("-98.70"), amountCents("42"), amountCents("0.5"), amountCents("-0.00")]).toEqual([12345, 65432, -9870, 4200, 50, 0]);
    for (const bad of ["", " ", "1 234,50", "1,234.50", "12.345", "€12", "abc", undefined]) expect(amountCents(bad as string), String(bad)).toBeNull();
  });
  it("répare un texte encodé deux fois, et laisse intact un texte sain", () => {
    const t = "Numéro de réservation, 9 févr., Дом";
    expect(fixDoubleUtf8(doubleEncoded(t))).toBe(t);
    expect(fixDoubleUtf8(t)).toBe(t);
    expect(fixDoubleUtf8("Évry à côté")).toBe("Évry à côté");
  });
  it("dates françaises (espaces insécables, abréviations) ; date impossible refusée", () => {
    expect([frDate("30 déc. 2025"), frDate("1 mars 2026"), frDate("1er août 2026"), frDate("2026-02-28")]).toEqual(["2025-12-30", "2026-03-01", "2026-08-01", "2026-02-28"]);
    expect([frDate("31 févr. 2026"), frDate("12 xyz 2026"), frDate("")]).toEqual([null, null, null]);
  });
});

describe("relevé Airbnb", () => {
  const s = parseStatement(AIRBNB_CSV);
  const line = (ref: string) => s.lines.find((l) => l.reference === ref)!;
  it("une ligne par réservation ; virements et dédommagements écartés et comptés", () => {
    expect(s.channel).toBe("AIRBNB");
    expect(s.lines).toHaveLength(13); // 12 + 1 annulée
    expect(s.ignored).toEqual({ virements: 12, "dédommagements (versement de résolution)": 1 });
    expect(s.lines.flatMap((l) => l.issues)).toEqual([]);
    expect(line("HMTEST0001")).toMatchObject({ checkIn: "2026-03-02", checkOut: "2026-03-05", payoutCents: 25478, commissionCents: 5822, amountCents: 31300, cancelled: false, listing: "Studio fictif, balcon" });
    expect(line("HMTESTCANC")).toMatchObject({ cancelled: true });
  });
  it("versements en deux fois additionnés ; régularisations incluses et signalées ; dédommagement exclu", () => {
    expect(line("HMTEST0003")).toMatchObject({ payoutCents: 21327, amountCents: 26200, commissionCents: 4873 });
    expect(line("HMTEST0005")).toMatchObject({ payoutCents: 25885, adjustments: [{ cents: 1500 }, { cents: -1500 }] });
    expect(line("HMTEST0008").adjustments).toEqual([]);
    expect(line("HMTEST0008").payoutCents! + line("HMTEST0008").commissionCents!).toBe(line("HMTEST0008").amountCents);
  });
  it("aucune donnée de voyageur ni bancaire n'est retenue", () => {
    expect(JSON.stringify(s)).not.toContain("Virement fictif");
  });
  it("ce qui ne se lit pas rend la ligne non comparable, avec le motif", () => {
    expect(air(airRow({ currency: "USD" })).lines[0].issues[0]).toContain("USD");
    expect(air(airRow({ paid: "" })).lines[0]).toMatchObject({ payoutCents: null, issues: ["montant illisible"] });
    expect(air(airRow(), airRow({ type: "Co-versement", paid: "5.00" })).lines[0].issues[0]).toContain("non reconnu");
    expect(air(airRow({ type: "Régularisation", paid: "-5.00" })).lines[0].issues[0]).toContain("sans la ligne de réservation");
    expect(air(airRow({ in: "13/45/2026" })).lines[0].issues).toContain("dates illisibles");
    expect(air(airRow(), airRow({ out: "10/04/2026" })).lines[0].issues[0]).toContain("dates différentes");
  });
});

describe("relevé Booking.com", () => {
  const s = parseStatement(doubleEncoded(BOOKING_CSV));
  it("lit l'export encodé deux fois ; la colonne de taxe sans en-tête est reconnue ligne par ligne", () => {
    expect(s.channel).toBe("BOOKING");
    expect(s.lines).toHaveLength(12);
    expect(s.lines.flatMap((l) => l.issues)).toEqual([]);
    expect(s.lines.filter((l) => l.taxWithheldCents === null)).toHaveLength(3);
    expect(s.lines[0]).toMatchObject({ reference: "9000000001", checkIn: "2026-05-04", checkOut: "2026-05-06", amountCents: 37060, commissionCents: 5780, taxWithheldCents: 3060, payoutCents: 27744 });
    expect(parseStatement(BOOKING_CSV)).toEqual(s);
    expect(JSON.stringify(s)).not.toContain("Voyageur");
  });
  it("une ligne qui ne se recompose pas au centime n'est pas comparée", () => {
    expect(book(bookRow()).lines[0].issues).toEqual([]);
    expect(book(bookRow({ tax: "-30.00", net: "271.50" })).lines[0].issues).toEqual([]);
    expect(book(bookRow({ tax: "-30.00" })).lines[0].issues).toEqual(["le total de la ligne ne se recompose pas"]);
    expect(book(bookRow({ net: "" })).lines[0].issues).toEqual(["montant illisible"]);
    expect(book(bookRow({ status: "no_show" })).lines[0].issues[0]).toContain("statut non reconnu");
    expect(book(bookRow({ type: "Ajustement" })).lines[0].issues[0]).toContain("non reconnu");
    expect(book(bookRow({ status: "cancelled_by_guest" })).lines[0].cancelled).toBe(true);
  });
  it("plusieurs lignes d'une réservation s'additionnent ; une taxe présente sur une partie seulement bloque", () => {
    expect(book(bookRow(), bookRow()).lines[0]).toMatchObject({ payoutCents: 60300, paymentFeeCents: 900 });
    expect(book(bookRow({ tax: "-30.00", net: "271.50" }), bookRow({ tax: "-30.00", net: "271.50" })).lines[0].taxWithheldCents).toBe(6000);
    expect(book(bookRow(), bookRow({ tax: "-30.00", net: "271.50" })).lines[0].issues[0]).toContain("une partie des lignes");
  });
});

describe("fichiers refusés", () => {
  it("une réservation sans référence refuse le fichier au lieu de disparaître", () => {
    expect(() => air(airRow({ ref: "" }))).toThrow("Ligne 2");
    for (const ref of ["", "-"]) expect(() => book(bookRow({ ref })), ref).toThrow("sans numéro");
  });
  it("inconnu, vide, ou colonnes absentes : message lisible", () => {
    for (const bad of ["", "a,b\n1,2", "Code de confirmation,Montant\nHM,1", "Numéro de réservation\n1"]) expect(() => parseStatement(bad), bad).toThrow(StatementError);
  });
});
