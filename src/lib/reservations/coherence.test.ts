import { describe, expect, it } from "vitest";
import { computeKpi, nightFactsFromResas } from "../metrics/kpi";
import { COHERENCE_MAX_LINES, coherenceCheck, DIRECT_BULK_THRESHOLD, doubleCountedNights, NO_COHERENCE_ALERT, staysOverlap, type CoherenceResa } from "./coherence";

let n = 0;
const r = (o: Partial<CoherenceResa> = {}): CoherenceResa => ({ externalId: `r${++n}`, channel: "BOOKING", status: "CONFIRMED", checkIn: "2026-06-10", checkOut: "2026-06-13", grossRoomCents: 30000, bookedAt: "2026-05-01", source: "SUPERHOTE", amountsFromStatement: false, ...o });
const direct = (o: Partial<CoherenceResa> = {}) => r({ channel: "DIRECT", ...o });

describe("fiche « Direct » qui recouvre un séjour d'une plateforme", () => {
  it("mêmes dates : alerte, avec les deux réservations en cause", () => {
    const d = direct({ externalId: "d1" }), b = r({ externalId: "b1" });
    const f = coherenceCheck([d, b]).DIRECT_OVERLAP;
    expect(f.count).toBe(1);
    expect(f.lines.map((l) => l.externalId).sort()).toEqual(["b1", "d1"]);
  });
  it("chevauchement partiel, d'un côté comme de l'autre : alerte", () => {
    expect(coherenceCheck([direct({ checkIn: "2026-06-12", checkOut: "2026-06-15" }), r()]).DIRECT_OVERLAP.count).toBe(1);
    expect(coherenceCheck([direct({ checkIn: "2026-06-08", checkOut: "2026-06-11" }), r({ channel: "AIRBNB" })]).DIRECT_OVERLAP.count).toBe(1);
    expect(coherenceCheck([direct({ checkIn: "2026-06-11", checkOut: "2026-06-12" }), r()]).DIRECT_OVERLAP.count).toBe(1); // inclus dans l'autre
  });
  it("départ le jour de l'arrivée suivante : ce n'est PAS un chevauchement, dans les deux sens", () => {
    expect(coherenceCheck([direct({ checkIn: "2026-06-13", checkOut: "2026-06-15" }), r()]).DIRECT_OVERLAP.count).toBe(0);
    expect(coherenceCheck([direct({ checkIn: "2026-06-08", checkOut: "2026-06-10" }), r()]).DIRECT_OVERLAP.count).toBe(0);
    expect(staysOverlap({ checkIn: "2026-06-10", checkOut: "2026-06-13" }, { checkIn: "2026-06-13", checkOut: "2026-06-14" })).toBe(false);
    expect(staysOverlap({ checkIn: "2026-06-10", checkOut: "2026-06-13" }, { checkIn: "2026-06-12", checkOut: "2026-06-14" })).toBe(true);
  });
  it("bornes : une nuit commune suffit, aucune nuit commune ne suffit pas", () => {
    expect(coherenceCheck([direct({ checkIn: "2026-06-12", checkOut: "2026-06-14" }), r()]).DIRECT_OVERLAP.count).toBe(1); // nuit du 12
    expect(coherenceCheck([direct({ checkIn: "2026-06-14", checkOut: "2026-06-16" }), r()]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("deux séjours « Direct » entre eux, ou deux plateformes entre elles : aucune alerte de ce contrôle", () => {
    expect(coherenceCheck([direct(), direct()]).DIRECT_OVERLAP.count).toBe(0);
    expect(coherenceCheck([r(), r({ channel: "AIRBNB" })]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("canal inconnu : on ne sait pas que c'est un autre canal, aucune alerte", () => {
    expect(coherenceCheck([direct(), r({ channel: "INCONNU" })]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("réservation annulée d'un côté ou de l'autre : aucune alerte", () => {
    expect(coherenceCheck([direct({ status: "CANCELLED" }), r()]).DIRECT_OVERLAP.count).toBe(0);
    expect(coherenceCheck([direct(), r({ status: "CANCELLED" })]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("blocage du propriétaire : aucune alerte", () => {
    expect(coherenceCheck([direct({ status: "BLOCKED", grossRoomCents: 0 }), r()]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("fiche « Direct » écartée par le propriétaire : aucune alerte ; le séjour de la plateforme écarté non plus", () => {
    const d = direct({ externalId: "d1", status: "DUPLICATE" }), b = r({ externalId: "b1" });
    expect(coherenceCheck([d, b]).DIRECT_OVERLAP.count).toBe(1); // doublon écarté seulement par le calcul : à vérifier
    expect(coherenceCheck([d, b], new Set(["d1"])).DIRECT_OVERLAP.count).toBe(0);
    expect(coherenceCheck([direct({ externalId: "d2" }), b], new Set(["b1"])).DIRECT_OVERLAP.count).toBe(0);
  });
  it("deux doublons déjà sortis des calculs ne déclenchent rien", () => {
    expect(coherenceCheck([direct({ status: "DUPLICATE" }), r({ status: "DUPLICATE" })]).DIRECT_OVERLAP.count).toBe(0);
  });
  it("une fiche « Direct » en face de plusieurs séjours compte pour une", () => {
    const f = coherenceCheck([direct({ checkIn: "2026-06-10", checkOut: "2026-06-20" }), r({ checkOut: "2026-06-12" }), r({ checkIn: "2026-06-14", checkOut: "2026-06-16", channel: "AIRBNB" })]).DIRECT_OVERLAP;
    expect(f.count).toBe(1);
    expect(f.lines).toHaveLength(3);
  });
});

describe("nuits comptées deux fois (seuil 0)", () => {
  it("deux réservations confirmées sur les mêmes nuits : nuits en trop comptées", () => {
    const f = coherenceCheck([r(), r({ channel: "AIRBNB", checkIn: "2026-06-12", checkOut: "2026-06-14" })]).DOUBLE_NIGHTS;
    expect(f.count).toBe(1); // nuit du 12
    expect(f.lines).toHaveLength(2);
  });
  it("départ = arrivée suivante : rien", () => {
    expect(coherenceCheck([r(), r({ channel: "AIRBNB", checkIn: "2026-06-13", checkOut: "2026-06-15" })]).DOUBLE_NIGHTS.count).toBe(0);
  });
  it("trois réservations sur la même nuit : deux nuits en trop", () => {
    expect(coherenceCheck([r(), r(), r()]).DOUBLE_NIGHTS.count).toBe(6); // 3 nuits × 2
  });
  it("annulée, doublon déjà écarté, blocage du propriétaire et fiche écartée : aucune nuit vendue", () => {
    expect(coherenceCheck([r(), r({ status: "CANCELLED" })]).DOUBLE_NIGHTS.count).toBe(0);
    expect(coherenceCheck([r(), r({ status: "DUPLICATE" })]).DOUBLE_NIGHTS.count).toBe(0);
    expect(coherenceCheck([r(), r({ status: "BLOCKED", grossRoomCents: 0 })]).DOUBLE_NIGHTS.count).toBe(0);
    expect(coherenceCheck([r(), r({ externalId: "x" })], new Set(["x"])).DOUBLE_NIGHTS.count).toBe(0);
  });
  it("dates incohérentes (départ avant l'arrivée) : aucune nuit, aucune alerte", () => {
    expect(coherenceCheck([r(), r({ checkIn: "2026-06-13", checkOut: "2026-06-10" })]).DOUBLE_NIGHTS.count).toBe(0);
  });
  it("même définition que `overlappingNights` des KPI", () => {
    const rows = [r({ checkIn: "2026-06-01", checkOut: "2026-06-06" }), r({ checkIn: "2026-06-04", checkOut: "2026-06-09" }), r({ checkIn: "2026-06-05", checkOut: "2026-06-07" }), r({ checkIn: "2026-06-20", checkOut: "2026-06-22" })];
    const { sold, blocked } = nightFactsFromResas(rows.map((x) => ({ ...x, commissionCents: null, paymentFeeCents: null })));
    const kpi = computeKpi({ from: "2026-05-30", to: "2026-06-30" }, sold, blocked);
    expect(kpi.overlappingNights).toBe(4); // nuit du 4 : 1 de trop ; du 5 : 2 ; du 6 : 1
    expect(doubleCountedNights(rows).count).toBe(kpi.overlappingNights);
  });
});

describe("réservation à 0 € d'hébergement", () => {
  it("plateforme ou « Direct » à 0 € : alerte (confirmée ou tenue pour un blocage)", () => {
    for (const channel of ["AIRBNB", "BOOKING", "DIRECT"]) {
      expect(coherenceCheck([r({ channel, grossRoomCents: 0 })]).ZERO_AMOUNT.count, channel).toBe(1);
      expect(coherenceCheck([r({ channel, grossRoomCents: 0, status: "BLOCKED" })]).ZERO_AMOUNT.count, channel).toBe(1);
    }
  });
  it("1 centime : pas à 0 €", () => {
    expect(coherenceCheck([r({ grossRoomCents: 1 })]).ZERO_AMOUNT.count).toBe(0);
  });
  it("annulée, doublon, fiche écartée : aucune alerte", () => {
    expect(coherenceCheck([r({ grossRoomCents: 0, status: "CANCELLED" })]).ZERO_AMOUNT.count).toBe(0);
    expect(coherenceCheck([r({ grossRoomCents: 0, status: "DUPLICATE" })]).ZERO_AMOUNT.count).toBe(0);
    expect(coherenceCheck([r({ externalId: "z", grossRoomCents: 0 })], new Set(["z"])).ZERO_AMOUNT.count).toBe(0);
  });
  it("blocage du propriétaire (sans canal de plateforme), séjour repris d'un relevé ou ajouté d'après un relevé : aucune alerte", () => {
    expect(coherenceCheck([r({ channel: "INCONNU", grossRoomCents: 0, status: "BLOCKED" })]).ZERO_AMOUNT.count).toBe(0);
    expect(coherenceCheck([r({ grossRoomCents: 0, amountsFromStatement: true })]).ZERO_AMOUNT.count).toBe(0);
    expect(coherenceCheck([r({ grossRoomCents: 0, source: "STATEMENT" })]).ZERO_AMOUNT.count).toBe(0);
  });
  it("sans nuit : aucune alerte", () => {
    expect(coherenceCheck([r({ grossRoomCents: 0, checkOut: "2026-06-10" })]).ZERO_AMOUNT.count).toBe(0);
  });
});

describe("fiches « Direct » créées en masse le même jour", () => {
  const day = (date: string, count: number, o: Partial<CoherenceResa> = {}) => Array.from({ length: count }, (_, i) => direct({ bookedAt: date, checkIn: `2026-0${1 + (i % 9)}-05`, checkOut: `2026-0${1 + (i % 9)}-07`, ...o }));
  it(`seuil : ${DIRECT_BULK_THRESHOLD - 1} fiches le même jour, rien ; ${DIRECT_BULK_THRESHOLD}, alerte`, () => {
    expect(coherenceCheck(day("2025-12-03", DIRECT_BULK_THRESHOLD - 1)).DIRECT_BULK.count).toBe(0);
    const f = coherenceCheck(day("2025-12-03", DIRECT_BULK_THRESHOLD)).DIRECT_BULK;
    expect(f.count).toBe(DIRECT_BULK_THRESHOLD);
    expect(f.days).toEqual([{ date: "2025-12-03", count: DIRECT_BULK_THRESHOLD }]);
  });
  it("le cas réel : 49 fiches le même jour, détail limité, le reste est compté", () => {
    const f = coherenceCheck(day("2025-12-03", 49)).DIRECT_BULK;
    expect(f.count).toBe(49);
    expect(f.lines).toHaveLength(COHERENCE_MAX_LINES);
    expect(f.more).toBe(49 - COHERENCE_MAX_LINES);
  });
  it("le détail limité garde les séjours les plus récents, du plus récent au plus ancien ; le décompte reste exact", () => {
    const rows = Array.from({ length: 12 }, (_, i) => direct({ externalId: `s${i}`, bookedAt: "2025-12-03", checkIn: `2026-${String(i + 1).padStart(2, "0")}-05`, checkOut: `2026-${String(i + 1).padStart(2, "0")}-07` }));
    const f = coherenceCheck(rows).DIRECT_BULK;
    expect(f.count).toBe(12);
    expect(f.lines.map((l) => l.externalId)).toEqual(["s11", "s10", "s9", "s8", "s7", "s6", "s5", "s4", "s3", "s2"]);
    expect(f.more).toBe(2);
  });
  it("des fiches réparties sur plusieurs jours ne déclenchent rien ; deux jours en masse sont tous deux signalés", () => {
    const spread = Array.from({ length: 30 }, (_, i) => direct({ bookedAt: `2025-12-${String(i + 1).padStart(2, "0")}` }));
    expect(coherenceCheck(spread).DIRECT_BULK.count).toBe(0);
    const f = coherenceCheck([...day("2025-12-03", 10), ...day("2025-11-20", 12)]).DIRECT_BULK;
    expect(f.count).toBe(22);
    expect(f.days).toEqual([{ date: "2025-11-20", count: 12 }, { date: "2025-12-03", count: 10 }]);
  });
  it("seul le canal « Direct » compte, jamais une plateforme", () => {
    expect(coherenceCheck(day("2025-12-03", 20, { channel: "AIRBNB" })).DIRECT_BULK.count).toBe(0);
  });
  it("annulées et fiches écartées ne comptent pas : 10 fiches dont une annulée = 9", () => {
    const rows = day("2025-12-03", DIRECT_BULK_THRESHOLD);
    expect(coherenceCheck([...rows.slice(1), { ...rows[0], status: "CANCELLED" }]).DIRECT_BULK.count).toBe(0);
    expect(coherenceCheck(rows, new Set([rows[0].externalId])).DIRECT_BULK.count).toBe(0);
    expect(coherenceCheck([...rows, direct({ bookedAt: "2025-12-03" })], new Set([rows[0].externalId])).DIRECT_BULK.count).toBe(DIRECT_BULK_THRESHOLD);
  });
  it("séjours ajoutés d'après un relevé : jamais comptés", () => {
    expect(coherenceCheck(day("2025-12-03", 20, { source: "STATEMENT" })).DIRECT_BULK.count).toBe(0);
  });
});

describe("rapport", () => {
  it("aucune réservation : aucune alerte, structure complète", () => {
    expect(coherenceCheck([])).toEqual(NO_COHERENCE_ALERT);
  });
  it("aucune donnée de voyageur dans le détail : seulement dates, canal, statut, montant et références", () => {
    const f = coherenceCheck([direct({ externalId: "d1" }), r({ externalId: "b1" })] as CoherenceResa[]).DIRECT_OVERLAP;
    expect(Object.keys(f.lines[0]).sort()).toEqual(["amountCents", "bookedAt", "channel", "checkIn", "checkOut", "externalId", "status"]);
  });
});
