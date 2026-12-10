import { addDays, type ISODate } from "../dates";
import type { RemoteOverride } from "./pricelabs-write-port";
import { pricelabsWriteEnabled, type WritePlan } from "./pricelabs-write";
import { executionBlock } from "./capabilities";

/**
 * Écriture témoin (épic 9) : preuve, sans effet commercial, que l'écriture fonctionne sur un vrai compte PriceLabs.
 * Ce module est PUR (aucun accès base ni réseau) : choix de la date, plan d'écriture, déroulé et verdict. Le service est `services/pricelabs-witness.ts`.
 *
 * Principe : un prix daté ÉGAL au prix que PriceLabs recommande déjà pour une date lointaine et libre. Rien ne change pour le voyageur, ni pour le prix publié ;
 * l'écriture, sa relecture et son retrait prouvent toute la chaîne (journal, idempotence, empreintes, reçu, retour arrière).
 */

/** Fenêtre de choix : de J+80 à J+89 (dix dates), assez loin pour qu'aucune réservation ne soit imminente et dans la grille de 90 jours relue. */
export const WITNESS_FROM_DAYS = 80;
export const WITNESS_TO_DAYS = 89;
/** Un témoin resté « en cours » plus longtemps est déclaré interrompu (le processus s'est arrêté) : il ne bloque pas les suivants. 8 minutes, comme une exécution bloquée (US-094). */
export const WITNESS_STUCK_MS = 8 * 60_000;
/** Motif transmis à PriceLabs avec le prix daté : on y reconnaît l'écriture témoin. */
export const WITNESS_REASON = "NuitSignal : écriture témoin (prix égal au prix recommandé)";

/** Consigne ajoutée à l'alerte quand le retrait est bloqué par le coupe-circuit, le drapeau ou le verrou d'environnement (le prix daté reste en place). */
export const WITNESS_BLOCKED_ROLLBACK_HINT = "Rétablir l'écriture (lever le coupe-circuit / rouvrir le verrou) puis relancer le retrait, ou supprimer le prix daté directement dans PriceLabs.";

export const witnessDates = (today: ISODate): ISODate[] => Array.from({ length: WITNESS_TO_DAYS - WITNESS_FROM_DAYS + 1 }, (_, i) => addDays(today, WITNESS_FROM_DAYS + i));

export type WitnessLocalDay = { state: string };
export type DateVerdict = { date: ISODate; eligible: boolean; /** Pourquoi la date est écartée (en français, pour l'écran et le journal) */ reason: string | null };

/**
 * Première date de la fenêtre qui remplit TOUTES les conditions :
 * - connue du calendrier local ET libre (ni réservée, ni bloquée), et sans nuit de réservation ;
 * - présente dans la grille relue chez PriceLabs avec un prix recommandé positif ;
 * - sans aucun prix daté en vigueur chez PriceLabs (on ne touche jamais à un prix posé par quelqu'un) ;
 * - dont le prix envoyé aux canaux (`user_price`), s'il est connu, est égal au prix recommandé (sinon un prix daté changerait le prix publié : « aucun effet sur le prix publié ») ;
 * - dont le prix reste entre le minimum et le maximum de l'annonce quand ils sont connus (sinon l'écriture serait refusée par la précondition).
 * Rend aussi le verdict de chaque date : l'écran dit pourquoi aucune n'a été retenue.
 */
export function chooseWitnessDate(i: {
  today: ISODate;
  local: Record<string, WitnessLocalDay | undefined>;
  /** Dates qui portent une nuit de réservation (réservée ou bloquée) dans le calendrier local */
  reservedNights: Iterable<string>;
  remotePrices: Record<string, number | null | undefined>;
  /** Prix envoyé aux canaux par date (`user_price`) ; absent ou null = inconnu (la date n'est alors pas écartée pour ce motif). */
  sentPrices?: Record<string, number | null | undefined>;
  remoteOverrides: Pick<RemoteOverride, "date">[];
  limits: { minCents: number | null; maxCents: number | null };
}): { chosen: { date: ISODate; priceCents: number } | null; verdicts: DateVerdict[] } {
  const reserved = new Set(i.reservedNights), overridden = new Set(i.remoteOverrides.map((o) => o.date));
  const verdicts: DateVerdict[] = [];
  let chosen: { date: ISODate; priceCents: number } | null = null;
  for (const date of witnessDates(i.today)) {
    const day = i.local[date], price = i.remotePrices[date];
    let reason: string | null = null;
    if (!day) reason = "date absente du calendrier local : on ne peut pas prouver qu'elle est libre";
    else if (day.state !== "FREE") reason = day.state === "BOOKED" ? "date réservée" : "date bloquée";
    else if (reserved.has(date)) reason = "une réservation couvre cette nuit";
    else if (typeof price !== "number") reason = "date absente de la grille relue chez PriceLabs ou prix inconnu";
    else if (!(price > 0) || !Number.isInteger(price)) reason = "prix recommandé inexploitable";
    else if (overridden.has(date)) reason = "un prix daté existe déjà chez PriceLabs";
    else if (typeof i.sentPrices?.[date] === "number" && i.sentPrices[date] !== price) reason = "le prix envoyé aux canaux diffère du prix recommandé : un prix daté changerait le prix publié";
    else if (i.limits.minCents !== null && price < i.limits.minCents) reason = "le prix recommandé est sous le prix minimum de l'annonce";
    else if (i.limits.maxCents !== null && price > i.limits.maxCents) reason = "le prix recommandé dépasse le prix maximum de l'annonce";
    verdicts.push({ date, eligible: reason === null, reason });
    if (reason === null && !chosen) chosen = { date, priceCents: price as number };
  }
  return { chosen, verdicts };
}

/** Plan d'écriture du témoin : un prix daté fixe, égal au prix recommandé. Le même format que `planWrite` : il passe par les mêmes préconditions et le même journal. */
export const witnessPlan = (date: ISODate, recommendedCents: number): Exclude<WritePlan, { kind: "UNSUPPORTED" }> => ({ kind: "OVERRIDES", items: [{ date, priceCents: recommendedCents }] });

/** Paramètres « d'action » équivalents, pour les préconditions (US-091) : prix fixe, une date. */
export const witnessParameters = (date: ISODate, recommendedCents: number) => ({ dates: [date], nightlyCents: recommendedCents, restoresFloor: true });

export type WitnessStepId = "PRECONDITION" | "WRITE" | "READBACK" | "ROLLBACK";
export const WITNESS_STEP_LABEL: Record<WitnessStepId, string> = {
  PRECONDITION: "Précondition : état relu chez PriceLabs",
  WRITE: "Écriture du prix daté (égal au prix recommandé)",
  READBACK: "Relecture et vérification",
  ROLLBACK: "Retour arrière : retrait du prix daté",
};
export const WITNESS_STEP_ORDER: WitnessStepId[] = ["PRECONDITION", "WRITE", "READBACK", "ROLLBACK"];
export type WitnessStep = {
  id: WitnessStepId;
  label: string;
  /** OK | FAILED | SKIPPED (non tentée parce qu'une étape précédente a échoué) */
  status: "OK" | "FAILED" | "SKIPPED";
  at: string | null;
  detail: string;
  /** Reçu de l'appel (méthode, adresse, statut, date d'envoi, empreinte de la requête) : jamais de clé */
  receipt?: { method?: string; endpoint?: string; status?: number; sentAt?: string; requestHash?: string }[];
  beforeHash?: string | null;
  afterHash?: string | null;
  writeIds?: string[];
};

export type WitnessStatus = "RUNNING" | "VERIFIED" | "REVERT_FAILED" | "FAILED" | "REFUSED" | "INTERRUPTED";
export const WITNESS_STATUS: Record<WitnessStatus, { label: string; role: "sain" | "attention" | "veto" | "neutre" | "tech" }> = {
  RUNNING: { label: "En cours", role: "tech" },
  VERIFIED: { label: "Vérifiée : écrite, relue, retirée", role: "sain" },
  REVERT_FAILED: { label: "Écrite mais non retirée : à supprimer dans PriceLabs", role: "veto" },
  FAILED: { label: "En échec", role: "attention" },
  REFUSED: { label: "Refusée, rien n'a été écrit", role: "neutre" },
  INTERRUPTED: { label: "Interrompue", role: "attention" },
};

/** Complète le déroulé : toute étape non tentée est marquée « non tentée », dans l'ordre. L'écran affiche toujours les quatre étapes. */
export function completeSteps(done: WitnessStep[]): WitnessStep[] {
  return WITNESS_STEP_ORDER.map((id) => done.find((s) => s.id === id) ?? { id, label: WITNESS_STEP_LABEL[id], status: "SKIPPED" as const, at: null, detail: "Non tentée : une étape précédente n'a pas abouti." });
}

/**
 * Verdict final à partir des étapes : vérifié seulement si les quatre sont OK. Écrit puis non retiré = alerte (REVERT_FAILED).
 * Une étape d'écriture ou de relecture en échec n'est jamais prise pour un succès, même si le retour arrière a réussi ensuite.
 */
export function witnessVerdict(steps: WitnessStep[]): Exclude<WitnessStatus, "RUNNING" | "INTERRUPTED"> {
  const by = (id: WitnessStepId) => steps.find((s) => s.id === id)?.status ?? "SKIPPED";
  if (by("PRECONDITION") !== "OK") return by("PRECONDITION") === "FAILED" ? "REFUSED" : "FAILED";
  if (by("WRITE") !== "OK") return by("ROLLBACK") === "FAILED" ? "REVERT_FAILED" : by("WRITE") === "SKIPPED" ? "REFUSED" : "FAILED";
  if (by("ROLLBACK") === "FAILED") return "REVERT_FAILED";
  if (by("READBACK") === "OK" && by("ROLLBACK") === "OK") return "VERIFIED";
  return "FAILED";
}

/**
 * Raison pour laquelle l'écriture témoin ne peut PAS partir, ou null. Mêmes conditions que la vraie écriture (verrou d'environnement, coupe-circuit, drapeau « écriture
 * automatique », logement réel) : la règle est celle d'`executionBlock`, rien n'est contourné. Le verrou fermé est dit en premier et en clair.
 * `gateOpen` : remplace la lecture de PRICELABS_WRITE_ENABLED (tests).
 */
export function witnessBlock(ctx: { isDemo: boolean; killSwitch: boolean; flagOff?: string | null; gateOpen?: boolean }): string | null {
  if (ctx.isDemo) return "Un logement de démonstration n'écrit jamais chez PriceLabs : l'écriture témoin est réservée aux logements réels.";
  if (!(ctx.gateOpen ?? pricelabsWriteEnabled())) return "Écriture désactivée sur cet environnement : la variable PRICELABS_WRITE_ENABLED n'est pas posée à « true ». Rien n'est envoyé à PriceLabs.";
  return executionBlock("API_PRICELABS", { provider: "pricelabs", isDemo: false, killSwitch: ctx.killSwitch, flagOff: ctx.flagOff, actionType: "PRICE_OVERRIDE", gateOpen: ctx.gateOpen });
}
