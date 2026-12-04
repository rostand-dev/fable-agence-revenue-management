import type { Channel, EconomicModel, StackResult, WaterfallStep } from "./types";
import { CHANNEL_LABEL } from "./types";

export class UnknownEconomics extends Error {
  constructor(public fields: string[]) { super("Données économiques inconnues : " + fields.join(", ")); }
}

/** Champs bloquants : sans eux, aucun plancher n'est calculable. */
export function missingEconomics(m: EconomicModel, channel?: Channel): string[] {
  const miss: string[] = [];
  const need: [keyof EconomicModel, string][] = [
    ["cleaningFeeChargedCents", "frais de ménage facturés"], ["cleaningCostCents", "coût du ménage"],
    ["linenCostCents", "coût du linge"], ["nightlyVariableCostCents", "coûts variables par nuit"],
    ["hardContributionPerNightCents", "seuil de dérangement"],
    ["strategyContributionPerNightCents", "couverture des charges fixes"],
  ];
  // sans seuil déclaré, le plancher absolu vient des charges fixes : on ne réclame pas un seuil que le propriétaire a décliné
  for (const [k, label] of need) if (!(k === "hardContributionPerNightCents" && m.answers?.hardMode === "none") && (m[k] === null || m[k] === undefined)) miss.push(label);
  const chans = channel ? [channel] : (Object.keys(m.channels ?? {}) as Channel[]);
  if (chans.length === 0) miss.push("commission par canal");
  for (const c of chans) if (!m.channels?.[c]) miss.push("commission " + CHANNEL_LABEL[c]);
  return miss;
}

function rate(m: EconomicModel, channel: Channel): number {
  const c = m.channels[channel];
  if (!c) throw new UnknownEconomics(["commission " + CHANNEL_LABEL[channel]]);
  return 1 - (c.commissionPct + c.paymentFeePct) / 100;
}

/**
 * Coût de séjour non récupéré : ménage + linge, moins les frais de ménage facturés
 * nets de commission. Peut être négatif (le ménage dégage alors une marge).
 */
export function unrecoveredStayCostCents(m: EconomicModel, channel: Channel): number {
  const miss = missingEconomics(m, channel);
  if (miss.length) throw new UnknownEconomics(miss);
  return Math.round(m.cleaningCostCents! + m.linenCostCents! - m.cleaningFeeChargedCents! * rate(m, channel));
}

/**
 * Plancher brut par nuit (blueprint §8.3) :
 * (contribution visée du séjour + coût de séjour non récupéré + coûts variables × n) / (n × (1 − commission − frais)).
 */
export function floorGrossNightlyCents(m: EconomicModel, channel: Channel, nights: number, contributionPerNightCents: number): number {
  if (nights < 1) throw new Error("Durée de séjour invalide");
  const stay = unrecoveredStayCostCents(m, channel);
  const num = contributionPerNightCents * nights + stay + m.nightlyVariableCostCents! * nights;
  return Math.ceil(num / (nights * rate(m, channel)));
}
/** Nuits d'un mois, pour borner le seuil de rentabilité. */
export const NIGHTS_PER_MONTH = 30;

/** Ce que laisse une nuit vendue au prix brut donné, avant charges fixes : prix net de commission, moins coût par nuit, moins la part non récupérée du séjour. */
export function contributionPerNightCents(m: EconomicModel, channel: Channel, nights: number, grossNightlyCents: number): number {
  if (nights < 1) throw new Error("Durée de séjour invalide");
  const stay = unrecoveredStayCostCents(m, channel);
  return Math.round(grossNightlyCents * rate(m, channel) - m.nightlyVariableCostCents! - stay / nights);
}

/** Seuil de rentabilité, en nuits : nuits à vendre par mois à ce prix pour couvrir les charges fixes. null si une nuit ne laisse rien à ce prix. */
export function breakEvenNights(m: EconomicModel, channel: Channel, nights: number, grossNightlyCents: number, fixedMonthlyCents: number): number | null {
  const c = contributionPerNightCents(m, channel, nights, grossNightlyCents);
  return c <= 0 ? null : Math.ceil(fixedMonthlyCents / c);
}

/** Seuil de rentabilité, en prix : prix brut minimal par nuit pour couvrir les charges fixes en vendant ce nombre de nuits par mois. */
export function breakEvenPriceCents(m: EconomicModel, channel: Channel, nights: number, soldNightsPerMonth: number, fixedMonthlyCents: number): number {
  if (soldNightsPerMonth < 1) throw new Error("Nombre de nuits vendues invalide");
  return floorGrossNightlyCents(m, channel, nights, Math.round(fixedMonthlyCents / soldNightsPerMonth));
}

/**
 * Prix du calendrier PriceLabs (avant majoration SuperHote) qui donne ce prix affiché : prix affiché ÷ facteur de majoration, arrondi à l'euro supérieur
 * (par prudence : un minimum arrondi vers le bas passerait sous le plancher). Le facteur vaut 1 + majoration ÷ 100.
 */
export function priceLabsFromFactorCents(displayedCents: number, markupFactor: number): number {
  // division arrondie au centime avant le plafond : évite qu'un bruit flottant (13 800 ÷ 1,15 = 12 000,000…02) ajoute un euro
  return Math.ceil(Math.round((displayedCents / markupFactor) * 1e4) / 1e4 / 100 - 1e-9) * 100;
}
/** Idem avec la majoration en pourcentage. Majoration inconnue (null) = null, jamais 0 %. */
export function priceLabsEquivalentCents(displayedCents: number, markupPct: number | null | undefined): number | null {
  return markupPct === null || markupPct === undefined ? null : priceLabsFromFactorCents(displayedCents, 1 + markupPct / 100);
}

export type FloorBreakdown = {
  /** Prix affiché au voyageur par nuit (le plancher) */
  displayedCents: number;
  /** Commission de la plateforme sur ce prix, par nuit (positive) */
  commissionCents: number;
  /** Frais de paiement sur ce prix, par nuit (positive, 0 si aucun) */
  paymentFeeCents: number;
  /** Part du ménage et du linge que les frais facturés ne couvrent pas, par nuit (négative : le ménage dégage une marge) */
  stayCostPerNightCents: number;
  /** Coût d'une nuit occupée (0 s'il est déjà dans les charges du mois) */
  nightlyCostCents: number;
  /** Ce qui reste par nuit : le prix affiché moins tout ce qui précède, à quelques centimes d'arrondi près de la contribution visée */
  netCents: number;
};
/** Du prix affiché au net par nuit, ligne à ligne, pour un séjour de `nights` nuits (« Voir le calcul »). */
export function floorBreakdown(m: EconomicModel, channel: Channel, nights: number, contributionPerNightCents: number): FloorBreakdown {
  const displayed = floorGrossNightlyCents(m, channel, nights, contributionPerNightCents);
  const ce = m.channels[channel]!;
  const commission = Math.round(displayed * ce.commissionPct / 100), fee = Math.round(displayed * ce.paymentFeePct / 100);
  const stay = Math.round(unrecoveredStayCostCents(m, channel) / nights);
  const night = m.nightlyVariableCostCents!;
  return { displayedCents: displayed, commissionCents: commission, paymentFeeCents: fee, stayCostPerNightCents: stay, nightlyCostCents: night, netCents: displayed - commission - fee - stay - night };
}

export type MinPriceRow = {
  channel: Channel;
  /** Majoration SuperHote du canal en %, null = inconnue */
  markupPct: number | null;
  /** Plancher absolu affiché sur le canal */
  floorCents: number;
  /** Le même plancher dans PriceLabs (avant majoration), null si la majoration est inconnue */
  priceLabsFloorCents: number | null;
  /** Minimum PriceLabs une fois majoré, null si la majoration est inconnue */
  markedUpCents: number | null;
  /** Marge du minimum majoré sur le plancher (négative : sous le plancher), null si inconnue */
  gapCents: number | null;
  state: "ok" | "low" | "unknown";
};
export type MinPriceCheck = { rows: MinPriceRow[]; /** Minimum PriceLabs conseillé : le plus haut des planchers PriceLabs, sur les canaux dont la majoration est connue. null si aucune. */ advisedCents: number | null; low: boolean };
/**
 * Le minimum PriceLabs, une fois majoré par SuperHote sur chaque canal, protège-t-il le plancher absolu ? Même arithmétique que PB-13 (signals.ts), pour un séjour de 2 nuits (PB-13 retient le séjour minimum du logement, au moins 2 nuits).
 * Une majoration inconnue n'est jamais prise pour 0 % : le canal est « inconnu », non comparable.
 */
export function minPriceCheck(m: EconomicModel, markups: Partial<Record<Channel, number | null>> | null | undefined, minPriceCents: number, nights = 2): MinPriceCheck {
  const rows = (Object.keys(m.channels) as Channel[]).map((channel): MinPriceRow => {
    const floor = hardFloorCents(m, channel, nights);
    const raw = markups?.[channel];
    const pct = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    const marked = pct === null ? null : Math.round(minPriceCents * (1 + pct / 100));
    const gap = marked === null ? null : marked - floor;
    return { channel, markupPct: pct, floorCents: floor, priceLabsFloorCents: priceLabsEquivalentCents(floor, pct), markedUpCents: marked, gapCents: gap, state: gap === null ? "unknown" : gap >= 0 ? "ok" : "low" };
  });
  const known = rows.map((r) => r.priceLabsFloorCents).filter((x): x is number => x !== null);
  return { rows, advisedCents: known.length ? Math.max(...known) : null, low: rows.some((r) => r.state === "low") };
}

export const hardFloorCents = (m: EconomicModel, c: Channel, n: number) => floorGrossNightlyCents(m, c, n, m.hardContributionPerNightCents!);
export const strategyFloorCents = (m: EconomicModel, c: Channel, n: number) => floorGrossNightlyCents(m, c, n, m.strategyContributionPerNightCents!);

export function cumulativeDiscountPct(discounts: number[]): number {
  return (1 - discounts.reduce((acc, d) => acc * (1 - d / 100), 1)) * 100;
}

export type StackInput = {
  model: EconomicModel; channel: Channel; nights: number; publishedNightlyCents: number;
  losDiscountPct?: number; promos?: { label: string; discountPct: number }[];
};

/**
 * Discount Stack Simulator (blueprint §8.4). Ordre canonique :
 * prix publié → ajustement durée → promotions du canal → commission → frais de paiement → coûts.
 * Chaque étape est conservée pour expliquer le résultat.
 */
export function simulateStack(i: StackInput): StackResult {
  const miss = missingEconomics(i.model, i.channel);
  if (miss.length) throw new UnknownEconomics(miss);
  const ce = i.model.channels[i.channel]!;
  const n = i.nights;
  const steps: WaterfallStep[] = [];
  let running = i.publishedNightlyCents * n;
  steps.push({ key: "published", label: "Prix publié", cents: running, source: `prix du calendrier × majoration du canal · ${n} nuit${n > 1 ? "s" : ""}` });
  const all = [...(i.losDiscountPct ? [{ label: "Remise durée de séjour", discountPct: i.losDiscountPct }] : []), ...(i.promos ?? [])];
  for (const p of all) {
    const cut = Math.round(running * p.discountPct / 100);
    running -= cut;
    steps.push({ key: "promo", label: `${p.label} −${fmtPct(p.discountPct)}`, cents: -cut, source: CHANNEL_LABEL[i.channel] });
  }
  const gross = running;
  steps.push({ key: "gross", label: "Hébergement vendu", cents: gross, source: "après remises, hors ménage et taxes", kind: "net" });
  const commission = Math.round(gross * ce.commissionPct / 100);
  const fee = Math.round(gross * ce.paymentFeePct / 100);
  steps.push({ key: "commission", label: `Commission ${fmtPct(ce.commissionPct)}`, cents: -commission, source: CHANNEL_LABEL[i.channel] });
  if (fee) steps.push({ key: "fee", label: `Frais de paiement ${fmtPct(ce.paymentFeePct)}`, cents: -fee, source: CHANNEL_LABEL[i.channel] });
  const net = gross - commission - fee;
  steps.push({ key: "net", label: "Revenu net d'hébergement", cents: net, source: "avant coûts", kind: "net" });
  const stay = unrecoveredStayCostCents(i.model, i.channel);
  const variable = i.model.nightlyVariableCostCents! * n;
  steps.push({ key: "stay", label: stay >= 0 ? "Coût de séjour non récupéré" : "Marge sur le ménage", cents: -stay, source: "ménage + linge − frais facturés" });
  steps.push({ key: "variable", label: "Coûts variables", cents: -variable, source: `${n} nuit${n > 1 ? "s" : ""}` });
  const contribution = net - stay - variable;
  steps.push({ key: "contribution", label: "Contribution", cents: contribution, source: "par séjour", kind: "final" });
  return {
    channel: i.channel, nights: n, publishedNightlyCents: i.publishedNightlyCents,
    soldNightlyCents: Math.round(gross / n), cumulativeDiscountPct: cumulativeDiscountPct(all.map((p) => p.discountPct)),
    grossRoomCents: gross, netRoomCents: net, contributionCents: contribution,
    contributionPerNightCents: Math.round(contribution / n), netAdrCents: Math.round(net / n), steps,
  };
}
function fmtPct(x: number): string { return (Math.round(x * 10) / 10).toString().replace(".", ",") + " %"; }

/** Grille des planchers canal × durée de séjour (2, 7 et 28 nuits par défaut). */
export function floorGrid(m: EconomicModel, los: number[] = [2, 7, 28]) {
  const out: { channel: Channel; nights: number; hardCents: number; strategyCents: number }[] = [];
  for (const c of Object.keys(m.channels) as Channel[]) for (const n of los)
    out.push({ channel: c, nights: n, hardCents: hardFloorCents(m, c, n), strategyCents: strategyFloorCents(m, c, n) });
  return out;
}

/** Modèle économique vide : tout est inconnu (`null`), rien n'est remplacé par zéro. Point de départ d'un logement qu'on crée. */
export function emptyEconomics(): EconomicModel {
  return { channels: {}, cleaningFeeChargedCents: null, cleaningCostCents: null, linenCostCents: null, nightlyVariableCostCents: null, hardContributionPerNightCents: null, strategyContributionPerNightCents: null, targetContributionPerNightCents: null, origin: "DECLARED", touristTaxPct: null };
}
