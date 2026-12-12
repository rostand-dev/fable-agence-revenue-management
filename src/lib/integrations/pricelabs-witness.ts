import { addDays, type ISODate } from "../dates";
import type { RemoteOverride } from "./pricelabs-write-port";
import { pricelabsWriteEnabled, type WritePlan } from "./pricelabs-write";
import { executionBlock } from "./capabilities";

/**
 * Écriture témoin (épic 9) : preuve, sans effet commercial, que l'écriture fonctionne sur un vrai compte PriceLabs.
 * Ce module est PUR (aucun accès base ni réseau) : choix de la date, plan d'écriture, déroulé et verdict. Le service est `services/pricelabs-witness.ts`.
 *
 * Principe : un prix daté ÉGAL au prix ENVOYÉ À SUPERHOTE (`user_price`, dernier prix synchronisé par PriceLabs) d'une date lointaine et libre. Si ce prix est inconnu, la date est écartée (aucun repli).
 * Le prix affiché aux voyageurs reste celui de SuperHote, majorations comprises : `user_price` n'en est JAMAIS le reflet. Le raisonnement est donc plus modeste : en posant un prix daté égal à ce que PriceLabs envoie
 * DÉJÀ à SuperHote pour la date, ce qui part vers SuperHote ne change pas (hypothèse : PriceLabs repousse la même valeur ; l'API ne permet pas de le prouver côté canal).
 * l'écriture, sa relecture et son retrait prouvent toute la chaîne (journal, idempotence, empreintes, reçu, retour arrière).
 */

/**
 * Fenêtre de choix : de J+45 à J+89 (45 dates). Le début est assez loin pour qu'aucune réservation ne soit imminente ; la fin reste dans la grille de 90 jours relue.
 * La fenêtre est large parce que le prix envoyé à SuperHote (`user_price`) est en retard sur le prix recommandé (la grille est recalculée chaque jour) : le témoin écrit le prix envoyé,
 * donc il n'a plus besoin d'une date où les deux coïncident. La première date valide est retenue (la plus proche de J+45).
 */
export const WITNESS_FROM_DAYS = 45;
export const WITNESS_TO_DAYS = 89;
/** Nombre de motifs de refus détaillés dans le message « aucune date ne convient » (les autres sont comptés par motif). */
export const WITNESS_REASONS_SHOWN = 3;
/** Un témoin resté « en cours » plus longtemps est déclaré interrompu (le processus s'est arrêté) : il ne bloque pas les suivants. 8 minutes, comme une exécution bloquée (US-094). */
export const WITNESS_STUCK_MS = 8 * 60_000;
/** Motif transmis à PriceLabs avec le prix daté : on y reconnaît l'écriture témoin. */
export const WITNESS_REASON = "NuitSignal : écriture témoin (prix égal au prix envoyé à SuperHote)";

/** Consigne ajoutée à l'alerte quand le retrait est bloqué par le coupe-circuit, le drapeau ou le verrou d'environnement (le prix daté reste en place). */
export const WITNESS_BLOCKED_ROLLBACK_HINT = "Rétablir l'écriture (lever le coupe-circuit / rouvrir le verrou) puis relancer le retrait, ou supprimer le prix daté directement dans PriceLabs.";

export const witnessDates = (today: ISODate): ISODate[] => Array.from({ length: WITNESS_TO_DAYS - WITNESS_FROM_DAYS + 1 }, (_, i) => addDays(today, WITNESS_FROM_DAYS + i));

export type WitnessLocalDay = { state: string };
export type DateVerdict = { date: ISODate; eligible: boolean; /** Pourquoi la date est écartée (en français, pour l'écran et le journal) */ reason: string | null };

/**
 * Première date de la fenêtre qui remplit TOUTES les conditions :
 * - connue du calendrier local ET libre (ni réservée, ni bloquée), et sans nuit de réservation ;
 * - présente dans la grille relue chez PriceLabs et non réservée ou bloquée de leur côté (prix recommandé non nul) ;
 * - sans aucun prix daté en vigueur chez PriceLabs (on ne touche jamais à un prix posé par quelqu'un) ;
 * - dont le prix à écrire est le prix envoyé à SuperHote (`user_price`) : positif, et entre le minimum et le maximum de l'annonce quand ils sont connus. S'il est inconnu (absent, null, −1), la date est écartée : aucun repli.
 * Le prix recommandé ne sert qu'à l'information (détail d'étape) : il ne fait jamais rejeter une date.
 * Rend aussi le verdict de chaque date : l'écran dit pourquoi aucune n'a été retenue.
 */
export function chooseWitnessDate(i: {
  today: ISODate;
  local: Record<string, WitnessLocalDay | undefined>;
  /** Dates qui portent une nuit de réservation (réservée ou bloquée) dans le calendrier local */
  reservedNights: Iterable<string>;
  /** Grille relue chez PriceLabs : une date absente de la clé n'est pas dans la grille ; null = réservée ou bloquée côté PriceLabs (ou sans prix recommandé). Information seulement. */
  remotePrices: Record<string, number | null | undefined>;
  /** Prix envoyé à SuperHote (`user_price`, centimes) par date ; absent, null ou non positif = inconnu (la date est écartée). */
  sentPrices?: Record<string, number | null | undefined>;
  remoteOverrides: Pick<RemoteOverride, "date">[];
  limits: { minCents: number | null; maxCents: number | null };
}): { chosen: { date: ISODate; priceCents: number; recommendedCents: number | null } | null; verdicts: DateVerdict[] } {
  const reserved = new Set(i.reservedNights), overridden = new Set(i.remoteOverrides.map((o) => o.date));
  const verdicts: DateVerdict[] = [];
  let chosen: { date: ISODate; priceCents: number; recommendedCents: number | null } | null = null;
  for (const date of witnessDates(i.today)) {
    const day = i.local[date], sent = i.sentPrices?.[date], recommended = i.remotePrices[date];
    const known = typeof sent === "number" && sent > 0; // `user_price` vient de `cents(Math.round)` : toujours entier
    let reason: string | null = null;
    if (!day) reason = "date absente du calendrier local : on ne peut pas prouver qu'elle est libre";
    else if (day.state !== "FREE") reason = day.state === "BOOKED" ? "date réservée" : "date bloquée";
    else if (reserved.has(date)) reason = "une réservation couvre cette nuit";
    else if (!(date in i.remotePrices)) reason = "date absente de la grille relue chez PriceLabs";
    else if (recommended == null && !known) reason = "date réservée ou bloquée côté PriceLabs";
    else if (overridden.has(date)) reason = "un prix daté existe déjà chez PriceLabs";
    else if (!known) reason = "prix envoyé à SuperHote inconnu";
    else if (i.limits.minCents !== null && sent < i.limits.minCents) reason = "le prix envoyé à SuperHote est sous le prix minimum de l'annonce";
    else if (i.limits.maxCents !== null && sent > i.limits.maxCents) reason = "le prix envoyé à SuperHote dépasse le prix maximum de l'annonce";
    verdicts.push({ date, eligible: reason === null, reason });
    if (reason === null && !chosen) chosen = { date, priceCents: sent as number, recommendedCents: typeof recommended === "number" ? recommended : null };
  }
  return { chosen, verdicts };
}

/** Plan d'écriture du témoin : un prix daté fixe, égal au prix envoyé à SuperHote pour la date. Le même format que `planWrite` : il passe par les mêmes préconditions et le même journal. */
export const witnessPlan = (date: ISODate, priceCents: number): Exclude<WritePlan, { kind: "UNSUPPORTED" }> => ({ kind: "OVERRIDES", items: [{ date, priceCents }] });

/** Paramètres « d'action » équivalents, pour les préconditions (US-091) : prix fixe, une date. */
export const witnessParameters = (date: ISODate, priceCents: number) => ({ dates: [date], nightlyCents: priceCents, restoresFloor: true });

export type WitnessStepId = "PRECONDITION" | "WRITE" | "READBACK" | "ROLLBACK";
export const WITNESS_STEP_LABEL: Record<WitnessStepId, string> = {
  PRECONDITION: "Précondition : état relu chez PriceLabs",
  WRITE: "Écriture du prix daté (égal au prix envoyé à SuperHote)",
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

/**
 * Message quand aucune date ne convient : les écartées sont regroupées par motif (compte par motif, jamais la liste des 45 dates), les `WITNESS_REASONS_SHOWN` motifs les plus fréquents sont détaillés,
 * les autres sont comptés ensemble. Sans aucune date examinée, le message le dit au lieu de parenthèses vides.
 */
export function noWitnessDateMessage(verdicts: DateVerdict[]): string {
  const rejected = verdicts.filter((v) => !v.eligible);
  const head = `Aucune date de J+${WITNESS_FROM_DAYS} à J+${WITNESS_TO_DAYS} ne convient`;
  if (rejected.length === 0) return `${head} : aucune date n'a pu être examinée. Rien n'a été écrit.`;
  const groups = new Map<string, { n: number }>();
  for (const v of rejected) { const k = v.reason ?? "motif non précisé", g = groups.get(k); if (g) g.n++; else groups.set(k, { n: 1 }); }
  const sorted = [...groups].sort((a, b) => b[1].n - a[1].n);
  const shown = sorted.slice(0, WITNESS_REASONS_SHOWN).map(([r, g]) => `${g.n} × ${r}`);
  const others = sorted.slice(WITNESS_REASONS_SHOWN).reduce((n, [, g]) => n + g.n, 0);
  return `${head} : ${rejected.length === 1 ? "1 date écartée" : `${rejected.length} dates écartées`} (${shown.join(" ; ")}${others ? ` ; ${others} pour d'autres motifs` : ""}). Rien n'a été écrit.`;
}
