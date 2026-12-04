import type { Channel, EconomicModel } from "./types";

/**
 * Parcours « Coûts et seuils » : le propriétaire répond à des questions concrètes,
 * le modèle économique en est déduit. Fonction pure, utilisée à l'écran (aperçu) et au serveur (enregistrement).
 */
export type CostAnswers = {
  airbnbPct?: string; bookingPct?: string; bookingFeePct?: string;
  /** `channels` : un taux par plateforme (mesuré par Inès, modifiable) ; `max` : un seul taux, le plus haut des deux. */
  taxMode?: "calc" | "direct" | "none" | "channels" | "max"; taxYear?: string; grossYear?: string; taxPct?: string; taxAirbnb?: string; taxBooking?: string;
  cleaningFee?: string; cleaningCost?: string;
  linenMode?: "included" | "self" | "service" | ""; linenCost?: string;
  /** « included » : l'énergie, l'eau et les consommables sont déjà dans les charges du mois ; le coût par nuit est alors un zéro déclaré. */
  nightMode?: "calc" | "direct" | "included"; energyYear?: string; waterYear?: string; consumablesStay?: string; nightsYear?: string; avgStay?: string; variableDirect?: string;
  /** « none » : pas de seuil de dérangement, couvrir les coûts de la nuit suffit ; le seuil vaut alors 0, un zéro déclaré. Absent ou « set » : seuil saisi dans `hard`. */
  hardMode?: "set" | "none";
  hard?: string;
  /** « no » : le loyer ou la mensualité de crédit n'est pas compté dans les charges à couvrir (absent ou « yes » = compté). */
  rentCounted?: "yes" | "no";
  rent?: string; coop?: string; insurance?: string; subs?: string; taxes?: string; other?: string;
  nightsMonth?: string; goalMonth?: string;
  /** clés de réponses données comme estimations provisoires */
  provisional?: string[];
};

/** Champ vide ou illisible = inconnu (null). Zéro n'est retenu que s'il est écrit. */
export function parseNum(v: string | undefined | null): number | null {
  if (v === undefined || v === null) return null;
  const t = String(v).trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const cents = (v: number | null) => (v === null ? null : Math.round(v * 100));
export const FIXED_KEYS = ["rent", "coop", "insurance", "subs", "taxes", "other"] as const;

/** Charges fixes du mois. Le loyer ou le crédit n'y entre que s'il est compté (par défaut oui). */
export function fixedMonthly(a: CostAnswers): number | null {
  const xs = FIXED_KEYS.filter((k) => k !== "rent" || a.rentCounted !== "no").map((k) => parseNum(a[k])).filter((x): x is number => x !== null);
  // loyer seul et décoché : c'est un choix déclaré, les charges à couvrir valent alors 0 (pas inconnues)
  if (!xs.length && a.rentCounted === "no" && parseNum(a.rent) !== null) return 0;
  return xs.length ? xs.reduce((s, x) => s + x, 0) : null;
}
/** Coût variable par nuit occupée : saisi directement, déjà compris dans les charges du mois (zéro déclaré), ou (énergie + eau) ÷ nuits occupées + consommables ÷ durée moyenne. */
export function variablePerNight(a: CostAnswers): number | null {
  if (a.nightMode === "included") return 0;
  if (a.nightMode === "direct") return parseNum(a.variableDirect);
  const e = parseNum(a.energyYear), w = parseNum(a.waterYear), n = parseNum(a.nightsYear), c = parseNum(a.consumablesStay), los = parseNum(a.avgStay);
  if ((e === null && w === null && c === null) || !n) return null;
  if (c !== null && !los) return null;
  return ((e ?? 0) + (w ?? 0)) / n + (c !== null ? c / los! : 0);
}

/** Part de taxe de séjour dans le montant payé par le voyageur, en %. « Aucune » est un zéro déclaré. */
export function touristTaxPct(a: CostAnswers): number | null {
  if (a.taxMode === "none") return 0;
  if (a.taxMode === "channels" || a.taxMode === "max") {
    const xs = Object.values(touristTaxPctByChannel({ ...a, taxMode: "channels" }) ?? {});
    return xs.length ? Math.max(...xs) : null;
  }
  if (a.taxMode === "direct") return parseNum(a.taxPct);
  const t = parseNum(a.taxYear), g = parseNum(a.grossYear);
  return t !== null && g ? Math.round((t / g) * 1000) / 10 : null;
}

/** Taux par canal saisis (choix « un taux par plateforme » seulement) ; null hors de ce choix. Un canal vide est absent. */
export function touristTaxPctByChannel(a: CostAnswers): Partial<Record<"AIRBNB" | "BOOKING", number>> | null {
  if (a.taxMode !== "channels") return null;
  const out: Partial<Record<"AIRBNB" | "BOOKING", number>> = {};
  const ab = parseNum(a.taxAirbnb), bk = parseNum(a.taxBooking);
  if (ab !== null && ab >= 0) out.AIRBNB = ab;
  if (bk !== null && bk >= 0) out.BOOKING = bk;
  return out;
}

/** Part de taxe de séjour applicable à un canal : son taux propre s'il en a un, sinon le taux commun. */
export function taxPctFor(model: Pick<EconomicModel, "touristTaxPct" | "touristTaxPctByChannel"> | null | undefined, channel: string): number | null {
  const own = model?.touristTaxPctByChannel?.[channel as "AIRBNB" | "BOOKING"];
  return own ?? model?.touristTaxPct ?? null;
}

/**
 * Ce que chaque nuit vendue doit laisser, net : le plus haut des charges fixes par nuit vendue et du seuil de dérangement (voir `modelFromAnswers`).
 * `binding` dit lequel des deux fixe les planchers : « hard » (seuil de dérangement, il couvre alors aussi les charges), « fixed » (charges fixes),
 * « equal » (à l'euro près). null tant que l'un des deux est inconnu. Montants en centimes.
 */
export type ContributionBasis = { fixedPerNightCents: number | null; hardCents: number | null; binding: "hard" | "fixed" | "equal" | null; /** marge du plus haut sur l'autre */ marginCents: number | null };
export function contributionBasis(a: CostAnswers): ContributionBasis {
  const fixed = fixedMonthly(a), nights = parseNum(a.nightsMonth);
  const fixedPerNight = fixed !== null && nights ? fixed / nights : null;
  // sans seuil de dérangement déclaré, le plancher absolu reprend les charges fixes par nuit vendue (voir modelFromAnswers)
  const hard = a.hardMode === "none" ? fixedPerNight : parseNum(a.hard);
  const hardCents = cents(hard), fixedCents = fixedPerNight === null ? null : Math.round(fixedPerNight * 100);
  if (hardCents === null || fixedCents === null) return { fixedPerNightCents: fixedCents, hardCents, binding: null, marginCents: null };
  return { fixedPerNightCents: fixedCents, hardCents, binding: hardCents === fixedCents ? "equal" : hardCents > fixedCents ? "hard" : "fixed", marginCents: Math.abs(hardCents - fixedCents) };
}

const LABELS: Record<string, string> = {
  airbnbPct: "commission Airbnb", bookingPct: "commission Booking.com", bookingFeePct: "frais de paiement Booking.com", cleaningFee: "frais de ménage facturés", cleaningCost: "coût du ménage",
  linenCost: "coût du linge", variable: "coûts par nuit occupée", hard: "seuil de dérangement", fixed: "charges fixes mensuelles", nightsMonth: "nuits vendues par mois", goalMonth: "revenu mensuel visé",
};

export function modelFromAnswers(a: CostAnswers): EconomicModel {
  const channels: EconomicModel["channels"] = {};
  const ab = parseNum(a.airbnbPct), bk = parseNum(a.bookingPct);
  if (ab !== null) channels.AIRBNB = { commissionPct: ab, paymentFeePct: 0 };
  if (bk !== null) channels.BOOKING = { commissionPct: bk, paymentFeePct: parseNum(a.bookingFeePct) ?? 0 };
  const fixed = fixedMonthly(a), nights = parseNum(a.nightsMonth), goal = parseNum(a.goalMonth);
  const perNightFixed = fixed !== null && nights ? fixed / nights : null;
  // « couvrir les coûts de la nuit me suffit » : sans seuil de dérangement, le plancher absolu reprend les charges fixes par nuit vendue.
  // Un plancher qui ne couvrirait que les coûts de la nuit tomberait à quelques euros dès que le ménage facturé dépasse son coût : un veto sans effet.
  const hard = a.hardMode === "none" ? perNightFixed : parseNum(a.hard);
  // le plancher stratégique couvre les charges fixes ; il ne descend jamais sous le seuil de dérangement
  const strategy = perNightFixed === null ? null : Math.max(perNightFixed, hard ?? 0);
  const target = perNightFixed !== null && goal !== null && nights ? Math.max((fixed! + goal) / nights, strategy ?? 0) : null;
  const v = variablePerNight(a);
  return {
    channels, cleaningFeeChargedCents: cents(parseNum(a.cleaningFee)), cleaningCostCents: cents(parseNum(a.cleaningCost)),
    linenCostCents: a.linenMode === "included" ? 0 : cents(parseNum(a.linenCost)),
    nightlyVariableCostCents: v === null ? null : Math.round(v * 100),
    hardContributionPerNightCents: cents(hard), strategyContributionPerNightCents: strategy === null ? null : Math.round(strategy * 100), targetContributionPerNightCents: target === null ? null : Math.round(target * 100),
    origin: "DECLARED", touristTaxPct: touristTaxPct(a), ...(() => { const byCh = touristTaxPctByChannel(a); return byCh && Object.keys(byCh).length ? { touristTaxPctByChannel: byCh } : {}; })(), provisional: (a.provisional ?? []).filter((k) => LABELS[k] && !(k === "variable" && a.nightMode === "included") && !(k === "hard" && a.hardMode === "none")).map((k) => LABELS[k]), answers: a,
  };
}

/** Reprise d'un dossier saisi avec l'ancien formulaire : on repart de ses valeurs, en saisie directe. */
export function answersFromModel(m: EconomicModel | null | undefined): CostAnswers {
  if (m?.answers && Object.keys(m.answers).length) return m.answers as CostAnswers;
  const e = (c: number | null | undefined) => (c === null || c === undefined ? "" : String(c / 100).replace(".", ","));
  const n = (x: number | null | undefined) => (x === null || x === undefined ? "" : String(x).replace(".", ","));
  const ch = (c: Channel) => m?.channels?.[c];
  return {
    airbnbPct: n(ch("AIRBNB")?.commissionPct), bookingPct: n(ch("BOOKING")?.commissionPct), bookingFeePct: ch("BOOKING") ? n(ch("BOOKING")!.paymentFeePct) : "",
    cleaningFee: e(m?.cleaningFeeChargedCents), cleaningCost: e(m?.cleaningCostCents), linenMode: m?.linenCostCents === 0 ? "included" : m?.linenCostCents ? "service" : "", linenCost: m?.linenCostCents ? e(m.linenCostCents) : "",
    nightMode: m?.nightlyVariableCostCents !== null && m?.nightlyVariableCostCents !== undefined ? "direct" : "calc", variableDirect: e(m?.nightlyVariableCostCents), hard: e(m?.hardContributionPerNightCents), provisional: [],
    ...(m?.touristTaxPctByChannel && Object.keys(m.touristTaxPctByChannel).length
      ? { taxMode: "channels" as const, taxAirbnb: n(m.touristTaxPctByChannel.AIRBNB), taxBooking: n(m.touristTaxPctByChannel.BOOKING) }
      : { taxMode: m?.touristTaxPct === 0 ? "none" as const : m?.touristTaxPct ? "direct" as const : "calc" as const, taxPct: m?.touristTaxPct ? n(m.touristTaxPct) : "" }),
  };
}

/** Part mesurée par Inès pour un canal (sous-ensemble de `ObservedTouristTax`). */
type TaxMeasure = { pct: number };
/**
 * Mesure d'Inès proposée à l'affichage de l'étape 2 du parcours (jamais avant : une sauvegarde depuis une autre étape n'enregistre rien que le propriétaire n'ait vu).
 * Seulement si rien n'a encore été choisi (choix par défaut « statistiques » laissé vide) : « un taux par plateforme » est présélectionné, valeurs
 * mesurées reprises et modifiables. Un choix déjà fait, ou un champ vidé exprès, n'est jamais repris ; la mesure reste proposée par « Reprendre ».
 * Une part nulle sur un canal alors que l'autre est taxé n'est pas reprise (taxe absente de l'API plutôt que vraiment nulle) : le canal prend le taux commun.
 */
export function withTaxMeasure(a: CostAnswers, observed: Partial<Record<string, TaxMeasure>> | undefined): CostAnswers {
  const ab = observed?.AIRBNB, bk = observed?.BOOKING;
  if (!ab && !bk) return a;
  const untouched = (a.taxMode ?? "calc") === "calc" && !a.taxYear && !a.grossYear;
  if (!untouched) return a;
  const taxed = (ab?.pct ?? 0) > 0 || (bk?.pct ?? 0) > 0;
  const keep = (o: TaxMeasure | undefined) => (o && (o.pct > 0 || !taxed) ? String(Math.round(o.pct * 10) / 10).replace(".", ",") : "");
  return { ...a, taxMode: "channels", taxAirbnb: keep(ab), taxBooking: keep(bk) };
}
