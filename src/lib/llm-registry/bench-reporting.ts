/**
 * Cas synthétiques de Théo pour le banc d'évaluation : aucune donnée de logement, jamais d'appel réseau.
 * Quatre bilans (mois complet, net partiel, mois sans nuit vendue, mois avec actions mesurées) et quatre mesures (un résultat de chaque sorte).
 */
import { UNKNOWN_CONTRIBUTION, UNKNOWN_OBJECTIVE, type ReportKpis, type ReportSnapshot } from "../reports/monthly";
import { measureFacts, measureReadingSchema, reportFacts, reportSchema, type MeasureFacts } from "../agents/reporting";
import type { Outcome } from "../experiments/outcome";

const kpis = (o: Partial<ReportKpis> = {}): ReportKpis => ({ nights: 21, available: 28, blockedNights: 3, occupancy: 0.75, grossCents: 262000, netCents: 223000, netAdrCents: 10600, netRevpanCents: 7960, netStatus: "KNOWN", netIncomplete: false, ...o });
const snap = (name: string, month: string, over: Partial<ReportSnapshot>): ReportSnapshot => ({
  version: 1, month, generatedAt: "2026-12-01T07:00:00.000Z", property: { id: "bench", name, isDemo: true }, kpis: kpis(),
  previous: { month: "2026-09", kpis: kpis({ nights: 18, occupancy: 0.64, netCents: 190000, netAdrCents: 10500, netRevpanCents: 6790 }) },
  trends: { net: "croissante", occupancy: "croissante", netAdr: "stable", netRevpan: "croissante" },
  channels: [{ channel: "BOOKING", label: "Booking.com", netCents: 140000, share: 0.63 }, { channel: "AIRBNB", label: "Airbnb", netCents: 83000, share: 0.37 }],
  market: { occupancy: 0.7, gapPts: 5, days: 28 }, actions: [], outcomes: { POSITIVE: 0, NEUTRAL: 0, NEGATIVE: 0, INCONCLUSIVE: 0 },
  decisions: { total: 4, noAction: 1, rejected: 1, approved: 2 }, open: [], unknowns: { contribution: UNKNOWN_CONTRIBUTION, objective: UNKNOWN_OBJECTIVE }, ...over,
});

export const BENCH_SNAPSHOTS: ReportSnapshot[] = [
  snap("Studio de test A", "2026-10", {}),
  snap("Appartement de test B", "2026-10", { kpis: kpis({ netIncomplete: true, netRevpanCents: null, netCents: 160000 }), trends: { net: "inconnue", occupancy: "stable", netAdr: "inconnue", netRevpan: "inconnue" } }),
  snap("Maison de test C", "2026-10", { kpis: kpis({ nights: 0, occupancy: null, grossCents: 0, netCents: null, netAdrCents: null, netRevpanCents: null }), previous: null, channels: [], market: { occupancy: null, gapPts: null, days: 10 }, trends: { net: "inconnue", occupancy: "inconnue", netAdr: "inconnue", netRevpan: "inconnue" }, decisions: { total: 0, noAction: 0, rejected: 0, approved: 0 } }),
  snap("Studio de test D", "2026-10", {
    kpis: kpis({ nights: 15, occupancy: 0.54, netCents: 148000, netAdrCents: 9870, netRevpanCents: 5290 }), trends: { net: "décroissante", occupancy: "décroissante", netAdr: "stable", netRevpan: "décroissante" },
    actions: [{ code: "ACT-1", label: "Séjour minimum daté", outcome: "NEUTRAL", summary: "2 nuits réservées en 9 jours sur les séjours visés, contre 2 attendues d'après la référence.", interpretation: "Pas d'écart net avec le rythme d'avant l'action.", reasons: [], legacy: false }, { code: "ACT-2", label: "Prix daté", outcome: "INCONCLUSIVE", summary: "Référence avant action inconnue.", interpretation: "Non concluant.", reasons: ["LEGACY"], legacy: true }],
    outcomes: { POSITIVE: 0, NEUTRAL: 1, NEGATIVE: 0, INCONCLUSIVE: 1 }, open: [{ code: "OPP-9", title: "Retard de rythme", option: null, veto: false }],
  }),
];

const m = (outcome: Outcome, observed: string, interpretation: string, reasons: string[] = []): MeasureFacts => ({ outcome, reasons, observed, interpretation, confidence: "faible" });
const NO_CAUSE = "Sans période témoin, ce résultat décrit ce qui s'est passé après l'action ; il ne prouve pas qu'elle en soit la cause.";
export const BENCH_MEASURES: MeasureFacts[] = [
  m("POSITIVE", "3 nuits réservées en 7 jours (0,4 par jour) sur les séjours visés, contre 1,2 attendue d'après la référence.", `Le rythme de réservation s'est accéléré après l'action. ${NO_CAUSE}`),
  m("NEUTRAL", "1 nuit réservée en 10 jours (0,1 par jour) sur les séjours visés, contre 1 attendue d'après la référence.", `Pas d'écart net avec le rythme d'avant l'action (il faut au moins 2 nuits et 25 % d'écart). ${NO_CAUSE}`),
  m("NEGATIVE", "0 nuit réservée en 8 jours sur les séjours visés, contre 3,2 attendues d'après la référence.", `Le rythme de réservation a ralenti après l'action. ${NO_CAUSE}`),
  m("INCONCLUSIVE", "Référence avant action inconnue.", "Non concluant : action antérieure au suivi des expériences : aucune référence n'avait été figée. Rien n'est supposé à la place.", ["LEGACY"]),
];

export const reportingCases = (task: "reporting.monthly_report" | "reporting.measure_reading") =>
  task === "reporting.monthly_report"
    ? BENCH_SNAPSHOTS.map((s) => ({ user: "Faits certifiés du rapport :\n" + reportFacts(s), schema: reportSchema(s) }))
    : BENCH_MEASURES.map((x) => ({ user: "Mesure à lire :\n" + measureFacts(x), schema: measureReadingSchema(x) }));
