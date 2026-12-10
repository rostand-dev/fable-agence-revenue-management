import { RECONCILIATION_MAX_GAP_PCT, RECONCILIATION_MIN_SAMPLE, type FloorsState, type ReconciliationState, type ShadowState } from "./activation-gates";
import type { MappingStatus } from "./mapping";
import { DIRECT_BULK_THRESHOLD, type CoherenceFinding, type CoherenceReport, type CoherenceRule } from "./reservations/coherence";

/**
 * Checklist de qualité d'un logement (US-024). Elle décide du passage Observation → Actif :
 * un point BLOQUANT non satisfait interdit l'activation ; un point d'AVERTISSEMENT ne la bloque pas mais reste affiché.
 * Une information inconnue ne valide jamais un point (aucune valeur supposée).
 */
export type QualityKey = "identity" | "pricelabs" | "calendar" | "economics" | "mapping" | "prices" | "shadow" | "floors" | "reconciliation" | "superhote" | "provisional" | CoherenceKey;
/** Contrôles automatiques de cohérence des réservations (conseils, tous logements). */
export type CoherenceKey = "directOverlap" | "doubleNights" | "zeroAmount" | "directBulk";
const COHERENCE_KEY: Record<CoherenceRule, CoherenceKey> = { DIRECT_OVERLAP: "directOverlap", DOUBLE_NIGHTS: "doubleNights", ZERO_AMOUNT: "zeroAmount", DIRECT_BULK: "directBulk" };
export type QualitySeverity = "BLOCKING" | "ADVISORY";
export type CalendarState = { status: "OK" | "NEVER" | "FAILED" | "STALE"; days: number | null; at: string | null };
/** Une lecture n'atteste la grille que si elle a réussi, porte des jours, et date de moins de 48 h. */
export const CALENDAR_MAX_AGE_MS = 48 * 3600_000;
export function calendarStateOf(lastSync: { ok?: boolean; at?: string; days?: number } | null | undefined, now = Date.now()): CalendarState {
  if (!lastSync) return { status: "NEVER", days: null, at: null };
  const at = lastSync.at ?? null;
  if (lastSync.ok !== true) return { status: "FAILED", days: null, at };
  if (!(typeof lastSync.days === "number" && lastSync.days > 0)) return { status: "NEVER", days: null, at };
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t) || now - t > CALENDAR_MAX_AGE_MS) return { status: "STALE", days: lastSync.days, at };
  return { status: "OK", days: lastSync.days, at };
}
const CALENDAR_DETAIL = (c: CalendarState) => c.status === "OK" ? `${c.days} jours lus à la dernière lecture.` : c.status === "FAILED" ? "La dernière lecture PriceLabs a échoué : relancez-la." : c.status === "STALE" ? "La dernière lecture date de plus de 48 h : relancez-la." : "La grille de prix n'a pas encore été lue : lancez une lecture PriceLabs.";

export type QualityFacts = {
  identityOk: boolean;
  pricelabsLinked: boolean;
  /** État de la dernière lecture de la grille PriceLabs. */
  calendar: CalendarState;
  economicsMissing: number;
  mappingStatus: MappingStatus;
  prices: { basePriceCents: number | null; minPriceCents: number | null; maxPriceCents: number | null };
  superhoteLinked: boolean;
  provisionalCount: number;
  /** Conditions d'activation du blueprint (§6.1) : observation, planchers validés, rapprochement. */
  shadow: ShadowState;
  floors: FloorsState;
  reconciliation: ReconciliationState;
  /** Logement pilote (`properties.reconciliation_required`) : le rapprochement sur relevés est bloquant ; sinon c'est un conseil. */
  reconciliationRequired: boolean;
  /** Résultat des contrôles de cohérence des réservations (`coherenceCheck`). */
  coherence: CoherenceReport;
};
export type QualityFix = "dossier" | "pricelabs" | "superhote" | "couts" | "mapping" | "validations" | "ecarts";
export type QualityItem = { key: QualityKey; label: string; severity: QualitySeverity; ok: boolean; detail: string; fix: QualityFix; /** Réservations en cause (contrôles de cohérence), sans donnée personnelle. */ finding?: CoherenceFinding };
export type QualityReport = { items: QualityItem[]; blockers: QualityKey[]; warnings: QualityKey[]; canActivate: boolean };

const MAPPING_DETAIL: Record<MappingStatus, string> = {
  CONFIRMED: "Rattachements confirmés par une personne.",
  TO_CONFIRM: "Rattachements à confirmer : relisez-les puis confirmez.",
  STALE: "Les rattachements ont changé depuis la dernière confirmation : à confirmer de nouveau.",
  INCOMPLETE: "Rattachements incomplets : l'annonce PriceLabs manque.",
};

/** Cohérence des prix : base et minimum connus, minimum ≤ base, base ≤ maximum quand celui-ci est connu. */
export function pricesProblem(p: QualityFacts["prices"]): string | null {
  const { basePriceCents: b, minPriceCents: m, maxPriceCents: x } = p;
  if (b == null || b <= 0) return "prix de base inconnu";
  if (m == null || m <= 0) return "prix minimum inconnu";
  if (m > b) return "le prix minimum dépasse le prix de base";
  if (x != null && x <= 0) return "le prix maximum est invalide";
  if (x != null && x < b) return "le prix maximum est inférieur au prix de base";
  return null;
}

const frDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" }) : "";
const frDateTime = (iso: string | null) => iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }) : "";
const shadowDetail = (s: ShadowState) => s.status === "OK" ? `Observation depuis ${s.days} jours.` : s.status === "WAITING" ? `Observation depuis ${s.days} jour${(s.days ?? 0) > 1 ? "s" : ""} sur ${s.minDays} : activation possible à partir du ${frDateTime(s.readyAt)}.` : "Date de lancement de l'observation inconnue.";
const floorsDetail = (f: FloorsState) => f.status === "OK" ? `Validés par ${f.by} le ${frDate(f.at)}.` : f.status === "STALE" ? "Les coûts ont changé depuis la dernière validation : relisez et validez de nouveau la grille." : f.status === "INCOMPLETE" ? "Planchers non calculables : le modèle économique est incomplet." : "Grille de planchers (canal × 2, 7 et 28 nuits) non validée par une personne.";
const plural = (n: number) => (n > 1 ? "s" : "");
const frPct = (p: number | null) => String(p).replace(".", ",");
const reconciliationDetail = (r: ReconciliationState) => {
  const n = r.sampleSize ?? 0;
  if (r.status === "OK") return `${n} réservations rapprochées, écart maximal ${frPct(r.maxGapPct)} % (${r.computed ? `calculé sur les relevés importés par ${r.by}` : `attesté par ${r.by}`} le ${frDate(r.at)}).`;
  if (r.status === "NOT_REQUIRED") return "Non vérifié sur relevés : ce logement n'est pas un logement pilote, les contrôles automatiques de cohérence s'appliquent seuls. Importer ses relevés reste possible.";
  if (r.status === "TOO_SMALL") return `Échantillon trop petit : ${n} réservation${plural(n)}, au moins ${RECONCILIATION_MIN_SAMPLE} attendues.`;
  const missing = r.computed?.missing ?? [];
  if (r.status === "UNKNOWN" && missing.length) return `Relevé ${missing.map((m) => m.channel).join(" et ")} à importer : ${missing.map((m) => `${m.stays} séjour${plural(m.stays)} ${m.channel} terminé${plural(m.stays)} non vérifié${plural(m.stays)}`).join(", ")}.`;
  if (r.status === "UNKNOWN") { const u = r.computed?.unknown ?? 0; return `${u} réservation${plural(u)} du relevé ne peu${u > 1 ? "vent" : "t"} pas être comparée${plural(u)} : voir le détail dans les validations.`; }
  if (r.status === "GAP") {
    if (!r.computed) return `Écart constaté de ${frPct(r.maxGapPct)} %, au-delà de ${RECONCILIATION_MAX_GAP_PCT} % : corrigez la source puis refaites le rapprochement.`;
    const g = r.computed.gaps;
    return `${g} réservation${plural(g)} en écart de plus de ${RECONCILIATION_MAX_GAP_PCT} %${r.maxGapPct === null ? "" : ` (au plus grand : ${frPct(r.maxGapPct)} %)`} : voir le détail dans les validations.`;
  }
  return `Aucun échantillon de ${RECONCILIATION_MIN_SAMPLE} réservations rapproché à ce jour : importez les relevés des plateformes.`;
};

const COHERENCE_LABEL: Record<CoherenceRule, string> = {
  DIRECT_OVERLAP: "Fiches « Direct » sans doublon d'une plateforme",
  DOUBLE_NIGHTS: "Aucune nuit comptée deux fois",
  ZERO_AMOUNT: "Réservations toutes chiffrées",
  DIRECT_BULK: "Fiches « Direct » non saisies en masse",
};
const frDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" });
function coherenceDetail(f: CoherenceFinding): string {
  const n = f.count;
  if (n === 0) return { DIRECT_OVERLAP: "Aucune fiche « Direct » ne recouvre un séjour Airbnb ou Booking.com.", DOUBLE_NIGHTS: "Aucune nuit n'est vendue deux fois.", ZERO_AMOUNT: "Aucune réservation de plateforme ou « Direct » à 0 € d'hébergement.", DIRECT_BULK: `Aucun jour avec ${DIRECT_BULK_THRESHOLD} fiches « Direct » créées ou plus.` }[f.rule];
  const tail = " Une fiche écartée par le propriétaire ou une réservation annulée n'est pas comptée.";
  switch (f.rule) {
    case "DIRECT_OVERLAP": return `${n} fiche${plural(n)} « Direct » recouvre${n > 1 ? "nt" : ""} un séjour d'une plateforme : probable doublon saisi à la main, revenu et nuits à vérifier.${tail}`;
    case "DOUBLE_NIGHTS": return `${n} nuit${plural(n)} vendue${plural(n)} plusieurs fois : le taux d'occupation et le revenu sont faussés tant que les doublons ne sont pas corrigés.${tail}`;
    case "ZERO_AMOUNT": return `${n} réservation${plural(n)} à 0 € d'hébergement : probablement un blocage, son revenu ne compte pas.${tail}`;
    case "DIRECT_BULK": return `${n} fiches « Direct » créées le même jour (${(f.days ?? []).map((d) => `${d.count} le ${frDay(d.date)}`).join(", ")}) : import manuel suspect, canal et montants à vérifier.${tail}`;
  }
}

export function evaluateQuality(f: QualityFacts): QualityReport {
  const prices = pricesProblem(f.prices);
  const items: QualityItem[] = [
    { key: "identity", label: "Identité du logement", severity: "BLOCKING", ok: f.identityOk, fix: "dossier", detail: f.identityOk ? "Nom, ville et type renseignés." : "Nom, ville ou type manquant." },
    { key: "pricelabs", label: "Annonce PriceLabs rattachée", severity: "BLOCKING", ok: f.pricelabsLinked, fix: "pricelabs", detail: f.pricelabsLinked ? "Annonce rattachée." : "Aucune annonce PriceLabs rattachée : sans calendrier de prix, rien ne peut être appliqué." },
    { key: "calendar", label: "Grille de prix lue", severity: "BLOCKING", ok: f.calendar.status === "OK", fix: "pricelabs", detail: CALENDAR_DETAIL(f.calendar) },
    { key: "economics", label: "Modèle économique complet", severity: "BLOCKING", ok: f.economicsMissing === 0, fix: "couts", detail: f.economicsMissing === 0 ? "Tous les coûts et seuils sont renseignés." : `${f.economicsMissing} valeur${f.economicsMissing > 1 ? "s" : ""} manquante${f.economicsMissing > 1 ? "s" : ""} (coûts et seuils).` },
    { key: "mapping", label: "Mapping des identifiants confirmé", severity: "BLOCKING", ok: f.mappingStatus === "CONFIRMED", fix: "mapping", detail: MAPPING_DETAIL[f.mappingStatus] },
    { key: "prices", label: "Prix de base et minimum cohérents", severity: "BLOCKING", ok: prices === null, fix: "pricelabs", detail: prices === null ? "Prix de base, minimum et maximum cohérents." : `Incohérence : ${prices}.` },
    { key: "shadow", label: f.shadow.minDays === 0 ? "Observation lancée" : `Observation d'au moins ${f.shadow.minDays} jour${f.shadow.minDays > 1 ? "s" : ""}`, severity: "BLOCKING", ok: f.shadow.status === "OK", fix: "validations", detail: shadowDetail(f.shadow) },
    { key: "floors", label: "Planchers validés", severity: "BLOCKING", ok: f.floors.status === "OK", fix: f.floors.status === "INCOMPLETE" ? "couts" : "validations", detail: floorsDetail(f.floors) },
    { key: "reconciliation", label: f.reconciliationRequired ? "Réservations rapprochées (échantillon)" : "Réservations rapprochées sur relevés (conseil)", severity: f.reconciliationRequired ? "BLOCKING" : "ADVISORY", ok: f.reconciliation.status === "OK", fix: "validations", detail: reconciliationDetail(f.reconciliation) },
    { key: "superhote", label: "SuperHote rattaché", severity: "ADVISORY", ok: f.superhoteLinked, fix: "superhote", detail: f.superhoteLinked ? "Réservations lues via SuperHote." : "Non rattaché : les réservations sont lues via PriceLabs, moins fiable." },
    { key: "provisional", label: "Valeurs économiques confirmées", severity: "ADVISORY", ok: f.provisionalCount === 0, fix: "couts", detail: f.provisionalCount === 0 ? "Aucune valeur provisoire." : `${f.provisionalCount} valeur${f.provisionalCount > 1 ? "s" : ""} provisoire${f.provisionalCount > 1 ? "s" : ""} à confirmer.` },
    ...(Object.keys(f.coherence) as CoherenceRule[]).map((rule): QualityItem => ({ key: COHERENCE_KEY[rule], label: COHERENCE_LABEL[rule], severity: "ADVISORY", ok: f.coherence[rule].count === 0, fix: "ecarts", detail: coherenceDetail(f.coherence[rule]), finding: f.coherence[rule] })),
  ];
  const blockers = items.filter((i) => i.severity === "BLOCKING" && !i.ok).map((i) => i.key);
  const warnings = items.filter((i) => i.severity === "ADVISORY" && !i.ok).map((i) => i.key);
  return { items, blockers, warnings, canActivate: blockers.length === 0 };
}
