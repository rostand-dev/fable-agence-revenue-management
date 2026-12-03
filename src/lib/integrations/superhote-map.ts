/**
 * Traduction des réponses de l'API publique SuperHote v2 (https://docs.superhote.com/api-v2/), fonctions pures et testables.
 *
 * Points documentés : enveloppe `{ success, result }` avec `meta` DANS `result` ; prix de calendrier par nuit (nombre, 135.5 = euros) ;
 * réservations avec `platform_name`, `status_label`, `checkin`, `checkout`.
 * Point NON documenté : la clé exacte du tableau dans `result` (la doc dit seulement qu'il n'y a pas de clé `data`).
 * `listOf` reste donc tolérante, et un écart de forme est signalé en clair plutôt que deviné.
 */
import { addDays, type ISODate } from "../dates";

export class ShapeError extends Error {}

export const unwrap = (j: any): any => (j && typeof j === "object" && "result" in j ? j.result : j);

const LIST_KEYS = ["items", "rentals", "reservations", "calendar", "days", "results", "records", "list"];
/** Extrait le tableau d'éléments d'une réponse : tableau direct, clé connue, ou unique propriété tableau. */
export function listOf(result: any): any[] {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== "object") throw new ShapeError("Réponse SuperHote vide ou inattendue.");
  for (const k of LIST_KEYS) if (Array.isArray(result[k])) return result[k];
  const arrays = Object.entries(result).filter(([k, v]) => k !== "meta" && Array.isArray(v));
  if (arrays.length === 1) return arrays[0][1] as any[];
  throw new ShapeError("La forme de la réponse SuperHote n'est pas celle attendue (aucun tableau d'éléments reconnu).");
}
export const lastPage = (j: any): number => {
  const m = unwrap(j)?.meta ?? j?.meta;
  const n = Number(m?.last_page);
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

export type ShRental = { id: string; name: string; city: string | null; capacity: number | null; currency: string | null; enabled: boolean };
export function mapRental(r: any): ShRental | null {
  if (r?.id === undefined || r.id === null || !r.name) return null;
  return { id: String(r.id), name: String(r.name), city: typeof r.city === "string" ? r.city : null, capacity: Number.isFinite(Number(r.capacity)) ? Number(r.capacity) : null, currency: typeof r.currency === "string" ? r.currency : null, enabled: r.enabled !== false };
}

export type ShChannel = "AIRBNB" | "BOOKING" | "DIRECT" | null;
/** Plateforme SuperHote → canal NuitSignal. Un nom inconnu reste inconnu (null) : on ne devine pas. */
export function mapPlatform(name: unknown): ShChannel {
  const n = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!n) return null;
  if (n.includes("airbnb")) return "AIRBNB";
  if (n.includes("booking")) return "BOOKING";
  if (/^(direct|manual|manuel|site|website)/.test(n)) return "DIRECT";
  return null;
}

export type ShFeeLine = { type: string; label: string; cents: number; vatRate: number | null };
export type ShReservation = {
  id: string; externalId: string | null; rentalId: string; channel: ShChannel; platformName: string | null; checkIn: ISODate; checkOut: ISODate; nights: number; canceled: boolean; bookedAt: ISODate | null; /** `updated_at` SuperHote (ISO), null si absent : sert à ignorer un événement plus ancien que l'état connu. */ updatedAt: string | null;
  /** Montants (centimes), null = non transmis. `total_price` : payé par le voyageur ; `host_payout` : net versé à l'hôte. */
  totalCents: number | null; hostPayoutCents: number | null; cityTaxCents: number | null; cleaningCents: number | null;
  /** Réduction accordée au voyageur et payée par Airbnb (centimes, positive) : absente de `total_price`, mais due à l'hôte. 0 = aucune reconnue. */
  platformDiscountCents: number;
  /** Somme des lignes retenues à l'hôte (`host_fees`, en valeur absolue : frais de plateforme + TVA hôte) ; null = lignes absentes de la réponse. */
  hostFeesCents: number | null; feeLines: ShFeeLine[];
};
/** Montant SuperHote en unités majeures (439.6) → centimes ; null si absent ou illisible. */
const cents = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const lines = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/**
 * Total retenu à l'hôte. `host_platform_commission` est le total TTC de la commission : quand il est présent, il est repris SEUL, car SuperHote
 * y ajoute parfois ses composantes (`airbnb_host_fee` + `value_added_tax_host`) et les additionner compterait la commission deux fois
 * (constaté sur l'API ; exemple inventé : 65,09 € = 54,24 € + 10,85 €). Sinon : somme de toutes les lignes.
 */
const totalHostFees = (feeLines: ShFeeLine[]): number => {
  const total = feeLines.filter((l) => l.type === "host_platform_commission");
  return (total.length ? total : feeLines).reduce((a, l) => a + Math.abs(l.cents), 0);
};
/** Écart d'arrondi admis entre le versement et la ligne de réduction. */
const PAYOUT_TOLERANCE_CENTS = 2;
/**
 * Réduction payée par Airbnb (« Réduction financée par Airbnb », constatée sur l'écran SuperHote et le relevé Airbnb d'une réservation réelle ;
 * forme exacte dans l'API à confirmer) : la ligne négative de `price_details` diminue `total_price`, mais l'hôte est payé comme sans elle.
 * La documentation ne lui donne pas de type : elle est reconnue par les montants, quand versement + frais hôte + taxe de séjour dépassent le total
 * d'une ligne négative (ou de la somme de plusieurs). Une remise accordée par l'hôte baisse aussi son versement : elle ne remplit pas cette égalité.
 * Rien n'est ajouté si un montant est inconnu (frais hôte absents, vides, nuls ou illisibles compris) ou si une taxe de séjour n'est pas notée
 * reversée par Airbnb : elle pourrait être comprise dans le versement, et l'égalité ne prouverait plus rien.
 */
const platformDiscount = (details: any[], isCityTax: (l: any) => boolean, total: number | null, payout: number | null, hostFeeLines: unknown[], hostFeesCents: number | null, cityTax: number | null): number => {
  if (total === null || payout === null || cityTax === null) return 0;
  if (hostFeesCents === null || hostFeesCents <= 0 || hostFeeLines.some((l: any) => cents(l?.total) === null)) return 0;
  if (details.some((l) => isCityTax(l) && !String(l?.type ?? "").includes("remitted_by_airbnb"))) return 0;
  const excess = payout + hostFeesCents + cityTax - total;
  // toutes les sommes possibles des lignes de remise (dix au plus) ; la plus proche de l'excédent est retenue
  const sums = details.filter((l) => !isCityTax(l)).map((l) => cents(l?.total) ?? 0).filter((c) => c < 0).slice(0, 10).reduce<number[]>((acc, c) => acc.concat(acc.map((s) => s - c)), [0]);
  const best = sums.reduce((a, s) => (Math.abs(s - excess) < Math.abs(a - excess) ? s : a), 0);
  return best > PAYOUT_TOLERANCE_CENTS && Math.abs(best - excess) <= PAYOUT_TOLERANCE_CENTS ? best : 0;
};
/** Montant sur lequel porte la rémunération de l'hôte : payé par le voyageur, plus la réduction payée par Airbnb, hors taxe de séjour. */
export const hostBaseCents = (r: Pick<ShReservation, "totalCents" | "platformDiscountCents" | "cityTaxCents">): number => (r.totalCents ?? 0) + r.platformDiscountCents - (r.cityTaxCents ?? 0);
export function mapReservation(r: any): ShReservation | null {
  if (r?.id === undefined || r.id === null || !r.checkin || !r.checkout) return null;
  const label = String(r.status_label ?? "").toUpperCase();
  const details = lines(r.price_details), fees = lines(r.host_fees);
  const sumOf = (match: (l: any) => boolean) => (details.some(match) ? details.filter(match).reduce((a, l) => a + (cents(l.total) ?? 0), 0) : null);
  // types observés sur l'API réelle : `cleaning_fee` ; taxe de séjour `guest_exclusive_tax_remitted_by_airbnb` (Airbnb) ou `city_tax` (doc)
  const isCityTax = (l: any) => l?.type === "city_tax" || String(l?.type ?? "").startsWith("guest_exclusive_tax") || /taxe de s[ée]jour/i.test(String(l?.label ?? ""));
  // taxe de séjour : un détail lu sans ligne de taxe vaut zéro ; détail absent ou vide, ou ligne de taxe illisible : inconnue (jamais zéro)
  const taxes = details.filter(isCityTax).map((l) => cents(l.total));
  const cityTax = details.length === 0 || taxes.includes(null) ? null : taxes.reduce<number>((a, c) => a + c!, 0);
  const feeLines: ShFeeLine[] = fees.map((l) => ({ type: String(l?.type ?? ""), label: String(l?.label ?? ""), cents: cents(l?.total) ?? 0, vatRate: Number.isFinite(Number(l?.vat_rate)) && l?.vat_rate !== null && l?.vat_rate !== undefined ? Number(l.vat_rate) : null }));
  const channel = mapPlatform(r.platform_name), totalCents = cents(r.total_price), hostPayoutCents = cents(r.host_payout);
  // SuperHote renvoie les lignes `host_fees` en montants POSITIFS (54.24 = frais retenus) ; la valeur absolue couvre aussi un éventuel signe négatif
  const hostFeesCents = Array.isArray(r.host_fees) ? totalHostFees(feeLines) : null;
  return {
    id: String(r.id), externalId: r.external_id !== undefined && r.external_id !== null && r.external_id !== "" ? String(r.external_id) : null, rentalId: String(r.rental_id ?? ""),
    channel, platformName: typeof r.platform_name === "string" ? r.platform_name : null,
    checkIn: String(r.checkin).slice(0, 10), checkOut: String(r.checkout).slice(0, 10), nights: Number(r.nights) || 0,
    canceled: !!r.canceled_at || label.startsWith("CANCEL") || label === "NO_SHOW", bookedAt: typeof (r.booked_at ?? r.created_at) === "string" ? String(r.booked_at ?? r.created_at).slice(0, 10) : null,
    updatedAt: typeof r.updated_at === "string" && !Number.isNaN(Date.parse(r.updated_at)) ? r.updated_at : null,
    totalCents, hostPayoutCents, cityTaxCents: cityTax, cleaningCents: sumOf((l) => l?.type === "cleaning_fee"),
    platformDiscountCents: channel === "AIRBNB" ? platformDiscount(details, isCityTax, totalCents, hostPayoutCents, fees, hostFeesCents, cityTax) : 0,
    hostFeesCents, feeLines,
  };
}

export type ObservedCommission = {
  pct: number; n: number; from: ISODate; to: ISODate; excluded: number;
  /** Ancien barème écarté (présent seulement si le barème a changé) : taux, nombre de réservations et séjours concernés. */
  previous?: { pct: number; n: number; from: ISODate; to: ISODate };
};
/**
 * Écart minimal (en points) entre deux barèmes successifs pour conclure à un changement de barème, et non à une variation ordinaire.
 * Réglé sur la bascule Airbnb (≈ 3,6 % → ≈ 18,6 % TVA comprise) ; les variations Booking.com (Preferred, Genius, boosters) restent en dessous.
 */
export const REGIME_GAP_PTS = 5;
/** Nombre minimal de réservations de chaque côté d'un changement de barème. */
export const REGIME_MIN_ROWS = 3;
/** Nombre de taux plus proches de leur barème (`mine`) que de l'autre (`other`). */
const closerTo = (xs: number[], mine: number, other: number) => xs.filter((x) => Math.abs(x - mine) < Math.abs(x - other)).length;
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/**
 * Point de bascule d'un barème à un autre dans une suite de taux rangés par date d'arrivée : l'indice du premier taux du nouveau barème, ou null.
 * Exemple : Airbnb est passé de 3 % (+ TVA) à la commission unique de 15,5 % (+ TVA). Une moyenne sur tout l'historique donnerait un taux qui n'a jamais existé.
 * Le découpage retenu est celui qui colle le mieux aux deux médianes (somme des écarts absolus la plus faible) ; il n'est accepté que si les deux
 * médianes diffèrent d'au moins `REGIME_GAP_PTS` points et que chaque côté compte au moins `REGIME_MIN_ROWS` réservations plus proches de sa médiane que de l'autre.
 */
export function regimeSplit(rates: number[]): number | null {
  if (rates.length < 2 * REGIME_MIN_ROWS) return null;
  let best: { k: number; cost: number } | null = null;
  for (let k = REGIME_MIN_ROWS; k <= rates.length - REGIME_MIN_ROWS; k++) {
    const l = rates.slice(0, k), r = rates.slice(k), ml = median(l), mr = median(r);
    // chaque côté doit compter assez de taux réellement proches de SON barème (un ancien taux isolé ne fait pas un barème)
    if (closerTo(l, ml, mr) < REGIME_MIN_ROWS || closerTo(r, mr, ml) < REGIME_MIN_ROWS) continue;
    const cost = l.reduce((a, x) => a + Math.abs(x - ml), 0) + r.reduce((a, x) => a + Math.abs(x - mr), 0);
    if (!best || cost < best.cost) best = { k, cost };
  }
  if (!best) return null;
  return Math.abs(median(rates.slice(0, best.k)) - median(rates.slice(best.k))) * 100 >= REGIME_GAP_PTS ? best.k : null;
}
/**
 * Taux de commission réellement retenus par les plateformes, lus chez SuperHote (source de vérité des réservations).
 * Taux = total des lignes `host_fees` ÷ montant payé hors taxe de séjour, réduction payée par Airbnb réintégrée (`hostBaseCents` ; la commission ne porte pas sur la taxe de séjour).
 * Les lignes `host_fees` sont explicites (frais de plateforme, TVA hôte) : le versement n'est PAS utilisé comme contrôle, car il retire aussi d'autres montants
 * (sur Booking, environ 1 % de plus que total − taxe − commission). Seul un taux supérieur à `maxPct` (40 %) est jugé invraisemblable : la réservation est écartée et comptée (`excluded`).
 * Si le barème a changé en cours d'historique (voir `regimeSplit`, réservations rangées par date d'arrivée : la date de création SuperHote d'un historique importé est celle de l'import, pas de la réservation), seul le barème le plus récent est retenu (séjours d'après la bascule réservés à l'ancien taux compris dans l'ancien) :
 * c'est lui qui s'appliquera aux prochaines réservations. L'ancien est rendu à part (`previous`) pour l'expliquer au propriétaire.
 */
export function observedCommission(rows: ShReservation[], maxPct = 40): Partial<Record<"AIRBNB" | "BOOKING", ObservedCommission>> {
  const out: Partial<Record<"AIRBNB" | "BOOKING", ObservedCommission>> = {};
  const summary = (set: ShReservation[]) => {
    const base = set.reduce((a, r) => a + hostBaseCents(r), 0), days = set.map((r) => r.checkIn).sort();
    return { pct: Math.round((set.reduce((a, r) => a + r.hostFeesCents!, 0) / base) * 1000) / 10, n: set.length, from: days[0], to: days[days.length - 1] };
  };
  for (const ch of ["AIRBNB", "BOOKING"] as const) {
    const live = rows.filter((r) => !r.canceled && r.channel === ch && (r.hostFeesCents ?? 0) > 0 && (r.totalCents ?? 0) > 0);
    const ok = live.filter((r) => hostBaseCents(r) > 0 && r.hostFeesCents! / hostBaseCents(r) <= maxPct / 100)
      .sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.id.localeCompare(b.id));
    if (ok.length === 0) continue;
    const rate = (r: ShReservation) => r.hostFeesCents! / hostBaseCents(r);
    const k = regimeSplit(ok.map(rate));
    if (k === null) { out[ch] = { ...summary(ok), excluded: live.length - ok.length }; continue; }
    // Airbnb applique le barème en vigueur à la DATE DE RÉSERVATION : un séjour réservé avant la bascule mais qui a lieu après garde l'ancien taux.
    // Rangés par date d'arrivée, ces séjours tombent du côté récent : ils rejoignent l'ancien barème au lieu de tirer le taux actuel vers le bas.
    const mOld = median(ok.slice(0, k).map(rate)), mNew = median(ok.slice(k).map(rate));
    const isNew = (r: ShReservation) => Math.abs(rate(r) - mNew) < Math.abs(rate(r) - mOld);
    const current = ok.slice(k).filter(isNew), previous = [...ok.slice(0, k), ...ok.slice(k).filter((r) => !isNew(r))];
    out[ch] = { ...summary(current), excluded: live.length - ok.length, previous: summary(previous) };
  }
  return out;
}

export type ObservedPaymentFee = { pct: number; n: number; from: ISODate; to: ISODate };
/**
 * Frais de paiement Booking.com, déduits de l'écart de versement : total − taxe de séjour − commission − versement hôte, ramené à (total − taxe de séjour).
 * Validé sur l'API réelle (16/11/2026) : 1,40 % sur 12 réservations sur 14, même base que la commission (les 2 autres, 1,57 % et 1,60 %, sont des séjours de février).
 * Un taux fixe de plateforme : on retient la MÉDIANE des taux par réservation, pas une moyenne pondérée qu'un gros séjour atypique tirerait vers le haut. Seuls les écarts positifs entrent dans le calcul.
 */
export function observedPaymentFee(rows: ShReservation[], maxPct = 5): ObservedPaymentFee | null {
  const ok = rows.filter((r) => !r.canceled && r.channel === "BOOKING" && (r.hostFeesCents ?? 0) > 0 && (r.totalCents ?? 0) > 0 && r.hostPayoutCents !== null).map((r) => {
    const base = hostBaseCents(r);
    return { r, base, gap: base - r.hostFeesCents! - r.hostPayoutCents! };
  }).filter((x) => x.base > 0 && x.gap > 0 && x.gap / x.base <= maxPct / 100);
  if (ok.length === 0) return null;
  const rates = ok.map((x) => x.gap / x.base).sort((a, b) => a - b), mid = Math.floor(rates.length / 2);
  const median = rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
  const days = ok.map((x) => x.r.checkIn).sort();
  return { pct: Math.round(median * 1000) / 10, n: ok.length, from: days[0], to: days[days.length - 1] };
}

export type ObservedTouristTax = {
  /** Part de taxe de séjour dans le montant payé par le voyageur (%), sur les séjours dont la taxe est connue et non nulle. */
  pct: number; n: number; from: ISODate; to: ISODate;
  /** Séjours sans taxe alors que d'autres séjours du canal en ont une : exclus du taux (signe probable d'une ligne ajoutée chez SuperHote mais absente de l'API). */
  zeroTax: number;
};
/** Fenêtre de mesure de la taxe de séjour : séjours arrivés depuis un an, séjours à venir compris. */
export const TOURIST_TAX_WINDOW_DAYS = 365;
/** Écart (en points) entre les taux de taxe de séjour des canaux à partir duquel Inès alerte : la règle de la commune est la même partout. */
export const TOURIST_TAX_GAP_PTS = 1;
/**
 * Part de taxe de séjour par canal, lue chez SuperHote : Σ taxe ÷ Σ montant payé par le voyageur (`total_price`), réservations non annulées des
 * `TOURIST_TAX_WINDOW_DAYS` derniers jours, montant > 0 et taxe connue. Le tarif de la commune est fixe, mais sa part dans le montant varie
 * d'un séjour à l'autre (taxe par adulte et par nuit, mineurs exonérés, plafond, ménage hors assiette) : c'est cette part moyenne qui est mesurée.
 * Si des séjours d'un canal portent une taxe, ceux qui n'en portent pas sont écartés et comptés (`zeroTax`). Proposé au propriétaire, jamais appliqué d'office.
 */
export function observedTouristTax(rows: ShReservation[], today: ISODate): Partial<Record<"AIRBNB" | "BOOKING", ObservedTouristTax>> {
  const out: Partial<Record<"AIRBNB" | "BOOKING", ObservedTouristTax>> = {};
  const since = addDays(today, -TOURIST_TAX_WINDOW_DAYS);
  for (const ch of ["AIRBNB", "BOOKING"] as const) {
    const live = rows.filter((r) => !r.canceled && r.channel === ch && r.checkIn >= since && (r.totalCents ?? 0) > 0 && r.cityTaxCents !== null && r.cityTaxCents >= 0);
    const taxed = live.filter((r) => r.cityTaxCents! > 0);
    // un seul séjour taxé suffit : la commune perçoit une taxe, un séjour à 0 € est alors une taxe absente de l'API (bug SuperHote), écarté et compté.
    // Aucun séjour taxé : la part mesurée est 0 % (canal non taxé, ou taxe jamais transmise : l'écran le signale si l'autre canal est taxé).
    const used = taxed.length ? taxed : live;
    if (used.length === 0) continue;
    const total = used.reduce((a, r) => a + r.totalCents!, 0), tax = used.reduce((a, r) => a + r.cityTaxCents!, 0);
    const days = used.map((r) => r.checkIn).sort();
    out[ch] = { pct: Math.round((tax / total) * 1000) / 10, n: used.length, from: days[0], to: days[days.length - 1], zeroTax: taxed.length ? live.length - taxed.length : 0 };
  }
  return out;
}

export type ReservationGap = { id: string; kind: "ABSENTE_PRICELABS" | "ABSENTE_SUPERHOTE" | "MONTANT"; checkIn: ISODate | null; checkOut: ISODate | null; channel: string | null; shCents: number | null; plCents: number | null };
/** `items` : liste complète des écarts (plafonnée à 300) pour l'écran dédié ; `samples` : les 5 premiers, pour le résumé. */
export type ReservationCheck = { compared: number; onlySuperhote: number; onlyPriceLabs: number; amountDiffs: number; samples: ReservationGap[]; items: ReservationGap[] };
/**
 * Contrôle croisé SuperHote / PriceLabs sur les réservations non annulées (rapprochées par identifiant).
 * SuperHote fait foi : l'écart est signalé, jamais corrigé. PriceLabs arrondit les montants à l'euro (tolérance 1 €).
 * `window` : fenêtre de séjours lue chez PriceLabs ; sans elle, l'historique SuperHote hors fenêtre serait compté comme « absent de PriceLabs ».
 */
export function compareReservations(sh: ShReservation[], plRows: { reservation_id: unknown; booking_status?: unknown; total_cost?: unknown; check_in?: unknown; check_out?: unknown; booking_channel?: unknown }[], window?: { from: ISODate; to: ISODate }, toleranceCents = 100): ReservationCheck {
  // SuperHote remonte tout l'historique du compte ; PriceLabs n'est lu que sur une fenêtre : on ne compare que les séjours de cette fenêtre
  const shLive = sh.filter((r) => !r.canceled && (r.totalCents ?? 0) > 0 && (!window || (r.checkOut >= window.from && r.checkIn <= window.to)));
  const plLive = plRows.filter((r) => r.reservation_id !== undefined && r.reservation_id !== null && !String(r.booking_status ?? "").toLowerCase().startsWith("cancel") && Number(r.total_cost) > 0);
  const plById = new Map(plLive.map((r) => [String(r.reservation_id), r]));
  const shIds = new Set<string>();
  const out: ReservationCheck = { compared: 0, onlySuperhote: 0, onlyPriceLabs: 0, amountDiffs: 0, samples: [], items: [] };
  const add = (g: ReservationGap) => { if (out.items.length < 300) out.items.push(g); if (out.samples.length < 5) out.samples.push(g); };
  const d = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : null);
  for (const r of shLive) {
    const m = plById.get(r.id) ?? (r.externalId ? plById.get(r.externalId) : undefined);
    if (m) { shIds.add(String(m.reservation_id)); out.compared++; const pl = Math.round(Number(m.total_cost) * 100); if (Math.abs(pl - r.totalCents!) > toleranceCents) { out.amountDiffs++; add({ id: r.id, kind: "MONTANT", checkIn: r.checkIn, checkOut: r.checkOut, channel: r.platformName, shCents: r.totalCents, plCents: pl }); } }
    else { out.onlySuperhote++; add({ id: r.id, kind: "ABSENTE_PRICELABS", checkIn: r.checkIn, checkOut: r.checkOut, channel: r.platformName, shCents: r.totalCents, plCents: null }); }
  }
  for (const r of plLive) if (!shIds.has(String(r.reservation_id))) { out.onlyPriceLabs++; add({ id: String(r.reservation_id), kind: "ABSENTE_SUPERHOTE", checkIn: d(r.check_in), checkOut: d(r.check_out), channel: typeof r.booking_channel === "string" && r.booking_channel ? r.booking_channel : null, shCents: null, plCents: Math.round(Number(r.total_cost) * 100) }); }
  return out;
}

export type ShNight = { date: ISODate; available: boolean; priceCents: number | null; reservationId: string | null };
/** Prix de calendrier : unités majeures (exemple documenté 135.5), converti en centimes. null = pas de prix. */
export function mapCalendar(rows: any[]): ShNight[] {
  const out: ShNight[] = [];
  for (const n of rows ?? []) {
    if (!n?.date) continue;
    const p = n.price === null || n.price === undefined ? null : Number(n.price);
    out.push({ date: String(n.date).slice(0, 10), available: n.available !== false, priceCents: p !== null && Number.isFinite(p) ? Math.round(p * 100) : null, reservationId: n.reservation_id ? String(n.reservation_id) : null });
  }
  return out;
}

/**
 * Canal à appliquer aux réservations que PriceLabs a transmises sans canal.
 * Rapprochement par identifiant (id ou external_id SuperHote = reservation_id PriceLabs), sinon par dates exactes
 * d'arrivée et de départ, à condition qu'une seule réservation SuperHote corresponde. Une ambiguïté n'est jamais tranchée.
 */
export function channelHints(plRows: { reservation_id: unknown; check_in: unknown; check_out: unknown; booking_channel?: unknown }[], sh: ShReservation[], hasChannel: (c: unknown) => boolean): Record<string, "AIRBNB" | "BOOKING" | "DIRECT"> {
  const live = sh.filter((r) => !r.canceled && r.channel);
  const byId = new Map<string, ShReservation>();
  for (const r of live) { byId.set(r.id, r); if (r.externalId) byId.set(r.externalId, r); }
  const byDates = new Map<string, ShReservation[]>();
  for (const r of live) { const k = r.checkIn + "|" + r.checkOut; byDates.set(k, [...(byDates.get(k) ?? []), r]); }
  const out: Record<string, "AIRBNB" | "BOOKING" | "DIRECT"> = {};
  for (const row of plRows) {
    if (hasChannel(row.booking_channel) || row.reservation_id === undefined || row.reservation_id === null) continue;
    const id = String(row.reservation_id);
    let m = byId.get(id);
    if (!m) { const c = byDates.get(String(row.check_in).slice(0, 10) + "|" + String(row.check_out).slice(0, 10)); if (c?.length === 1) m = c[0]; }
    if (m?.channel) out[id] = m.channel;
  }
  return out;
}

export type PriceCheckSummary = { compared: number; matching: number; differing: number; maxGapCents: number; medianGapCents: number | null; verdict: "IDENTIQUE" | "ECART" | "INCONNU"; samples: { date: ISODate; shCents: number; sentCents: number }[] };
/**
 * Compare le prix de calendrier SuperHote au prix recommandé PriceLabs (`price`, passé dans `sentPriceCents`), sur les nuits libres.
 * Relevé réel (nov. 2026) : SuperHote = `price` ; `user_price` n'est PAS le prix publié (127 € contre 77 €). Si les deux sont identiques,
 * le prix du calendrier SuperHote est le prix AVANT majoration par canal.
 */
export function comparePriceSeries(sh: ShNight[], sent: { date: ISODate; sentPriceCents: number | null; state: string }[], toleranceCents = 100): PriceCheckSummary {
  const by = new Map(sh.map((n) => [n.date, n]));
  const gaps: number[] = [], samples: PriceCheckSummary["samples"] = [];
  let matching = 0, differing = 0;
  for (const d of sent) {
    const n = by.get(d.date);
    if (!n || d.state !== "FREE" || !n.available || n.reservationId || n.priceCents === null || typeof d.sentPriceCents !== "number" || d.sentPriceCents <= 0) continue;
    const gap = n.priceCents - d.sentPriceCents;
    gaps.push(gap);
    if (Math.abs(gap) <= toleranceCents) matching++; else { differing++; if (samples.length < 5) samples.push({ date: d.date, shCents: n.priceCents, sentCents: d.sentPriceCents }); }
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const verdict = gaps.length === 0 ? "INCONNU" : differing === 0 ? "IDENTIQUE" : "ECART";
  return { compared: gaps.length, matching, differing, maxGapCents: gaps.reduce((a, g) => Math.max(a, Math.abs(g)), 0), medianGapCents: median, verdict, samples };
}
