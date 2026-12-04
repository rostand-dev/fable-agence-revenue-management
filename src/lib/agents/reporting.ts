/**
 * Théo, chargé du reporting propriétaire : deux tâches confiées à un modèle. Module pur (ni base, ni réseau).
 *
 *  1. Brouillon du bilan mensuel : le modèle reçoit les faits de l'instantané figé (jamais de centimes bruts) et rédige des paragraphes.
 *     Le texte passe EXACTEMENT les mêmes contrôles que celui qu'une personne retouche (`checkNarrative` : aucun nombre hors de l'instantané,
 *     mentions d'inconnues conservées, aucun vocabulaire causal) ; la certification les rejoue. Repli : `draftNarrative` (règles).
 *  2. Lecture d'une mesure d'action : une ou deux phrases qui disent le résultat classé par le moteur, sans le requalifier et sans attribuer d'effet.
 *     Elle s'AJOUTE à l'interprétation par règles, qui reste la référence. Repli : aucune lecture ajoutée.
 *
 * Le modèle ne calcule rien : résultats, tendances et montants viennent du moteur et des métriques certifiées.
 */
import { z } from "zod";
import { fmtMonth } from "../dates";
import { OUTCOME_LABEL, OUTCOME_REASON_LABEL, OUTCOMES, type Outcome, type OutcomeReason } from "../experiments/outcome";
import { euro, pct } from "../format";
import { CAUSAL, checkNarrative, requiredPhrases, TREND_LABEL, type ReportSnapshot, type Trend } from "../reports/monthly";
import { CHANNEL_LABEL } from "../engine/types";
import { FREE_TEXT_FORBIDDEN, numbersOf, PRESCRIPTIVE } from "./market-analysis";

// ───────────────────────── 1. Bilan mensuel ─────────────────────────

export const REPORT_MENTION_PREFIX = "MENTION À CONSERVER : ";
const TREND_WORD = /(?<![\p{L}])(croissante|décroissante|stable)(?![\p{L}])/giu;

const val = (v: string | null, unit = "") => (v === null ? "inconnu" : v + unit);

/** Faits du rapport tels que le modèle les reçoit : montants et pourcentages déjà formatés, tendances nommées, mentions à reprendre telles quelles. */
export function reportFacts(s: ReportSnapshot): string {
  const k = s.kpis, trend = (t: Trend) => TREND_LABEL[t];
  const lines: string[] = [
    `Logement : ${oneLine(s.property.name)}`,
    `Mois : ${fmtMonth(s.month)}${s.previous ? ` (comparé à ${fmtMonth(s.previous.month)})` : " (aucun mois précédent exploitable)"}`,
  ];
  if (k.nights === 0) lines.push("Aucune nuit vendue ce mois-ci : performance non établie.");
  else {
    lines.push(`Nuits vendues : ${k.nights} sur ${k.available} disponibles ; occupation : ${val(k.occupancy === null ? null : pct(k.occupancy))} ; tendance de l'occupation : ${trend(s.trends.occupancy)}`);
    lines.push(`Revenu net : ${k.netCents === null ? "inconnu (aucune commission connue)" : euro(k.netCents)}${k.netIncomplete ? " — PARTIEL (commission inconnue sur certaines nuits, non comptées)" : ""} ; tendance : ${trend(s.trends.net)}`);
    lines.push(`Revenu net par nuit disponible : ${k.netRevpanCents === null ? "inconnu" : euro(k.netRevpanCents)} ; tendance : ${trend(s.trends.netRevpan)}`);
    lines.push(`Prix moyen net : ${k.netAdrCents === null ? "inconnu" : euro(k.netAdrCents)} ; tendance : ${trend(s.trends.netAdr)}`);
    if (s.channels.length) lines.push("Canaux (part du revenu net connu) : " + s.channels.slice(0, 3).map((c) => `${CHANNEL_LABEL[c.channel] ?? c.label}${c.share === null ? "" : " " + pct(c.share)}`).join(", "));
  }
  lines.push(s.market.gapPts === null || s.market.occupancy === null
    ? "Marché : écart au marché inconnu (occupation du marché non relevée sur assez de jours)."
    : `Marché : occupation du marché ${pct(s.market.occupancy)} ; écart du logement : ${s.market.gapPts} points.`);
  if (s.actions.length === 0) lines.push("Actions mesurées ce mois-ci : aucune.");
  else {
    lines.push(`Actions mesurées ce mois-ci : ${s.actions.length} (${OUTCOMES.filter((o) => s.outcomes[o] > 0).map((o) => `${s.outcomes[o]} ${OUTCOME_LABEL[o].toLowerCase()}`).join(", ")}).`);
    for (const a of s.actions.slice(0, 6)) lines.push(`- Résultat ${OUTCOME_LABEL[a.outcome].toLowerCase()} : ${a.summary}`);
  }
  const d = s.decisions;
  lines.push(`Décisions du mois : ${d.total} (dont ${d.noAction} inaction retenue) ; situations ouvertes : ${s.open.length}${s.open.some((o) => o.veto) ? ", dont certaines sous veto" : ""}.`);
  lines.push(...requiredPhrases(s).map((r) => REPORT_MENTION_PREFIX + r.phrase));
  lines.push(`Texte d'inconnue à reprendre : ${s.unknowns.contribution} ${s.unknowns.objective}`);
  return lines.join("\n");
}

const Paragraphs = z.object({ paragraphs: z.array(z.string().min(20).max(900)).min(3).max(8) });
export type ReportOut = z.infer<typeof Paragraphs>;
export const reportText = (o: ReportOut): string => o.paragraphs.map((p) => p.trim()).join("\n\n");

/** Schéma complet : forme + contrôles du rapport (les mêmes qu'à l'enregistrement et à la certification) + tendances nommées fidèles + aucun lien. Les messages sont renvoyés au modèle lors de la correction. */
export function reportSchema(s: ReportSnapshot) {
  const known = new Set<string>(Object.values(s.trends).filter((t) => t !== "inconnue").map((t) => TREND_LABEL[t]));
  return Paragraphs.superRefine((o, c) => {
    const bad = (message: string) => c.addIssue({ code: "custom", path: ["paragraphs"], message });
    const text = reportText(o);
    if (FREE_TEXT_FORBIDDEN.test(text)) bad("Pas de lien, d'adresse ni de balisage dans le texte.");
    const r = checkNarrative(text, s);
    if (!r.ok) bad(r.error);
    const used = [...text.matchAll(TREND_WORD)].map((m) => m[1].toLowerCase());
    for (const w of used) if (!known.has(w)) bad(`La tendance « ${w} » ne figure pas dans les faits.`);
    // la tendance du revenu est le fait marquant du mois : elle est nommée quand elle est connue (jamais exigée quand le net est inconnu ou partiel)
    if ((s.trends.net !== "inconnue" || s.trends.netRevpan !== "inconnue") && used.length === 0) bad("Nomme au moins une tendance (croissante, stable ou décroissante) telle qu'elle figure dans les faits.");
  });
}

// ───────────────────────── 2. Lecture d'une mesure ─────────────────────────

export type MeasureFacts = { outcome: Outcome; reasons: string[]; observed: string; interpretation: string; confidence: string };

export function measureFacts(m: MeasureFacts): string {
  const reasons = m.reasons.map((r) => OUTCOME_REASON_LABEL[r as OutcomeReason]).filter(Boolean);
  return [
    `Résultat classé par le moteur : ${OUTCOME_LABEL[m.outcome]}`,
    ...(reasons.length ? ["Limites relevées :", ...reasons.map((r) => `- ${r}`)] : []),
    `Observation : ${m.observed}`,
    `Interprétation par règles : ${m.interpretation}`,
    `Confiance : ${m.confidence}`,
    "Effet incrémental : inconnu (aucune période témoin comparable).",
  ].join("\n");
}

/** Une donnée saisie par la personne reste sur une seule ligne : elle ne peut pas imiter une ligne de consigne. */
const oneLine = (x: string): string => x.replace(/\s+/g, " ").trim();

const Reading = z.object({ reading: z.string().min(40).max(520) });
export type ReadingOut = z.infer<typeof Reading>;
const NO_WITNESS = /(période témoin|sans témoin|aucun témoin|pas de témoin)/i;
const NOT_PROVEN = /(ne prouve pas|n'est pas démontr|pas démontré|aucun effet n'est attribu|non démontr)/i;

export function measureReadingSchema(m: MeasureFacts) {
  const allowed = new Set(numbersOf(measureFacts(m)));
  const others = OUTCOMES.filter((o) => o !== m.outcome).map((o) => OUTCOME_LABEL[o].toLowerCase());
  return Reading.superRefine((o, c) => {
    const bad = (message: string) => c.addIssue({ code: "custom", path: ["reading"], message });
    const t = o.reading.trim(), low = t.toLowerCase();
    if (FREE_TEXT_FORBIDDEN.test(t)) bad("Pas de lien, d'adresse ni de balisage dans le texte.");
    if (CAUSAL.test(t)) bad("Aucun effet n'est attribué à l'action : sans période témoin, tu décris ce qui s'est passé après elle.");
    if (PRESCRIPTIVE.test(t)) bad("Tu lis la mesure, tu ne proposes aucune action.");
    if (!low.includes(OUTCOME_LABEL[m.outcome].toLowerCase())) bad(`Le texte doit nommer le résultat classé par le moteur : « ${OUTCOME_LABEL[m.outcome].toLowerCase()} ».`);
    for (const x of others) if (new RegExp(`(?<![\\p{L}])${x}(?![\\p{L}])`, "iu").test(t)) bad(`Le texte nomme « ${x} » alors que le résultat est « ${OUTCOME_LABEL[m.outcome].toLowerCase()} » : ne le requalifie pas.`);
    if (!NO_WITNESS.test(t) || !NOT_PROVEN.test(t)) bad("Rappelle qu'aucune période témoin n'existe (« sans période témoin ») et que l'action n'est pas démontrée comme la cause (« ne prouve pas »).");
    if (/[€$£]/.test(t)) bad("Aucun montant ne figure dans les faits de cette mesure : n'en cite pas.");
    if (numbersOf(t).some((n) => !allowed.has(n))) bad("Un chiffre ne figure pas dans les faits fournis.");
  });
}
