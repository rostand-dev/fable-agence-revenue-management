import type { ISODate } from "../dates";

export type Channel = "AIRBNB" | "BOOKING";
export const CHANNELS: Channel[] = ["AIRBNB", "BOOKING"];
export const CHANNEL_LABEL: Record<string, string> = { AIRBNB: "Airbnb", BOOKING: "Booking.com", DIRECT: "Direct", MANUEL: "Saisie manuelle", INCONNU: "Canal non identifié" };

export type ChannelEconomics = { commissionPct: number; paymentFeePct: number };

/**
 * Saison du modèle économique (US-052) : période récurrente chaque année (dates MM-JJ, bornes incluses, `to` avant `from` = à cheval sur le nouvel an)
 * pendant laquelle la couverture des charges fixes par nuit diffère de la valeur de base. Le seuil de dérangement ne varie jamais.
 */
export type Season = { id: string; label: string; from: string; to: string; strategyContributionPerNightCents: number };

/** Modèle économique d'un logement. Toute valeur absente est `null` (inconnue), jamais zéro. */
export type EconomicModel = {
  channels: Partial<Record<Channel, ChannelEconomics>>;
  cleaningFeeChargedCents: number | null;
  cleaningCostCents: number | null;
  linenCostCents: number | null;
  nightlyVariableCostCents: number | null;
  /** Contribution minimale absolue par nuit : sous ce seuil, veto. */
  hardContributionPerNightCents: number | null;
  /** Contribution de sécurité par nuit : sert au plancher stratégique. */
  strategyContributionPerNightCents: number | null;
  /** Contribution visée par nuit vendue. */
  targetContributionPerNightCents: number | null;
  /** DEMO = valeurs de démonstration ; DECLARED = saisies par le propriétaire. */
  origin: "DEMO" | "DECLARED";
  /** Part de taxe de séjour dans le montant total des réservations transmis par le PMS, en %. null = inconnue. */
  touristTaxPct?: number | null;
  /**
   * Part de taxe de séjour par canal, en % (choix « un taux par plateforme »). Absente : `touristTaxPct` vaut pour tous les canaux.
   * Un canal absent d'ici (direct, inconnu) prend `touristTaxPct`, qui vaut alors le plus haut des taux par canal (prudence).
   */
  touristTaxPctByChannel?: Partial<Record<"AIRBNB" | "BOOKING", number>>;
  /** Saisons (US-052), facultatives : absentes, le plancher stratégique est le même toute l'année. */
  seasons?: Season[];
  /** Libellés des valeurs données comme estimations provisoires, à confirmer */
  provisional?: string[];
  /** Réponses brutes du parcours « Coûts et seuils », pour pouvoir le reprendre */
  answers?: Record<string, any>;
};

export type Strategy = {
  basePriceCents: number | null;
  minPriceCents: number | null;
  maxPriceCents: number | null;
  minStay: number | null;
  objective?: string;
  positioning?: string;
  maxDiscountStackPct: number;
  maxPriceChangePct: number;
};

export type Day = {
  date: ISODate;
  state: "FREE" | "BOOKED" | "BLOCKED";
  priceCents: number | null;
  /** Prix recommandé par PriceLabs (`price`) et `user_price` PriceLabs (PAS le prix publié), pour l'affichage et le contrôle croisé uniquement */
  recommendedPriceCents?: number | null;
  sentPriceCents?: number | null;
  minStay: number | null;
  rule: string | null;
  marketOccupancy: number | null;
  marketAdrCents: number | null;
  pricePercentile: number | null;
  event: string | null;
};

export type Promo = {
  id: string; channel: Channel; kind: string; label: string; discountPct: number;
  stayFrom: ISODate | null; stayTo: ISODate | null; verifiedAt: Date | null;
};

export type Resa = {
  channel: string; checkIn: ISODate; checkOut: ISODate; nights: number; grossRoomCents: number;
  commissionCents: number | null; paymentFeeCents: number | null; bookedAt: ISODate; status: string;
  /** Date de réservation inconnue (séjour ajouté d'après un relevé) : `bookedAt` ne sert à aucun délai ni rythme de prise. */
  bookedAtUnknown?: boolean;
  /** Remboursement au voyageur confirmé, à déduire de l'hébergement (US-054). */
  refundCents?: number | null;
};

export type WaterfallStep = { key: string; label: string; cents: number; source: string; kind?: "net" | "final" };
export type StackResult = {
  channel: Channel; nights: number; publishedNightlyCents: number; soldNightlyCents: number;
  cumulativeDiscountPct: number; grossRoomCents: number; netRoomCents: number; contributionCents: number;
  contributionPerNightCents: number; netAdrCents: number; steps: WaterfallStep[];
};

export type AuditRule = { code: string; label: string; outcome: "PASS" | "WARN" | "FAIL"; detail: string };
export type AuditVerdict = {
  verdict: "APPROVE" | "REJECT" | "NEEDS_HUMAN"; rules: AuditRule[];
  /** Codes des règles en échec (veto) et en alerte (validation humaine), US-064. Absents des verdicts enregistrés avant cette version. */
  vetoCodes?: string[]; humanCodes?: string[];
};

export type CandidateType =
  | "MIN_STAY_OVERRIDE" | "PRICE_OVERRIDE" | "RULE_EXCLUSION" | "BASE_PRICE_CHANGE" | "MIN_PRICE_CHANGE" | "CHANNEL_PROMO"
  | "PROMO_REMOVAL" | "LISTING_AUDIT" | "INVESTIGATION" | "NO_ACTION";

export type Candidate = {
  type: CandidateType;
  label: string;
  detail: string;
  /** Agent à l'origine de l'option */
  agent: string;
  target: { system: "PRICELABS" | "BOOKING" | "AIRBNB" | "INTERNAL"; channel?: Channel };
  parameters: Record<string, any>;
  nightsTouched: number;
  priceChangePct: number | null;
  /** Simulation : état actuel et proposé sur le canal de référence */
  current: StackResult | null;
  proposed: StackResult | null;
  /** Écart de contribution attendu, hypothèse comprise ; null = non chiffrable */
  expectedDeltaCents: number | null;
  hypothesis: string;
  rollbackPlan: string;
  executionMode: "API_PRICELABS" | "MANUAL_RUNBOOK" | "INTERNAL" | "NONE";
  risk: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  audit: AuditVerdict;
  reviewAt?: ISODate;
  measurementWindowDays: number;
};

export type Cause =
  | "PRICE_HIGH" | "DEMAND_WEAK" | "BOOKING_WINDOW_NOT_OPEN" | "RESTRICTION_MISMATCH" | "VISIBILITY_CONVERSION"
  | "BASE_PRICE_LOW" | "EVENT_NOT_PRICED" | "DISCOUNT_STACK" | "FLOOR_BREACH" | "DATA_STALE" | "CANCELLATION";

export type Evidence = { label: string; value: string; source: string; kind: "fait" | "comparaison" | "interpretation" };
export type DiagnosisStep = { question: string; answer: string; verdict: "oui" | "non" | "inconnu" };
export type Diagnosis = {
  primary: Cause;
  primaryLabel: string;
  alternatives: { cause: Cause; label: string; why: string }[];
  confidence: number;
  confidenceNote: string;
  tree: DiagnosisStep[];
  evidence: Evidence[];
};

/** Mesure d'un signal face à son seuil (US-060) : ce qui a été observé, ce qui déclenche, et le sens de la comparaison. `measured` null = inconnu. */
export type SignalMeasure = {
  key: string; label: string; measured: number | string | null; threshold: number | null;
  op: "<=" | ">=" | "<" | ">" | null; unit: string;
};
/** Ce qui a déclenché une opportunité, sous une forme qui se range en base et s'affiche : jamais une conclusion, seulement des mesures et leurs seuils. */
export type SignalSummary = {
  playbook: string; trigger: string;
  /** Fenêtre canonique (D0_7…D61_90) de la première nuit visée. */
  horizon: string;
  channel: Channel | null; from: ISODate; to: ISODate; nights: number;
  measures: SignalMeasure[];
  /** Données dont dépend le signal : leur fraîcheur est contrôlée avant d'ouvrir un dossier (US-061). */
  requiredData: string[];
};

export type DetectedOpportunity = {
  playbook: string;
  /** Signal à l'origine du dossier. */
  signal?: SignalSummary;
  /** Clé de dédoublonnage stable d'un jour à l'autre (fenêtre, canal) ; à défaut, la date de début */
  dedupe?: string;
  reasonCode: string;
  title: string;
  stayFrom: ISODate;
  stayTo: ISODate;
  signalText: string;
  signalSource: string;
  hypothesisText: string;
  signals: Record<string, any>;
  diagnosis: Diagnosis;
  candidates: Candidate[];
  selected: number;
  veto: boolean;
  vetoText?: string;
  urgency: number;
  expiresAt: ISODate;
};
