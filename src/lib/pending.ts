/**
 * État « en cours » des actions : règles pures, partagées par les boutons et les formulaires (components/forms.tsx).
 * Un envoi bloque le bouton dès le clic (pas de double envoi) ; rien ne change à l'écran avant `PENDING_DELAY_MS`,
 * pour qu'une action rapide ne fasse pas clignoter l'interface.
 */
export const PENDING_DELAY_MS = 300;
/** Au-delà, le bouton dit que l'attente est anormale : l'action n'est ni perdue ni à relancer. */
export const SLOW_AFTER_MS = 20_000;
export const SLOW_LABEL = "Ça prend plus longtemps que prévu…";

/** Appelle `reveal` après le délai ; la fonction rendue annule l'attente (action terminée avant). */
export function scheduleReveal(reveal: () => void, ms: number = PENDING_DELAY_MS): () => void {
  const t = setTimeout(reveal, ms);
  return () => clearTimeout(t);
}

/**
 * Ce bouton est-il celui qui a lancé l'envoi ? Un bouton nommé se reconnaît à la valeur envoyée ;
 * un bouton sans nom, à l'identifiant relevé au moment de l'envoi (inconnu : envoi par le clavier sur un formulaire à un seul bouton).
 */
export function isSubmitter(o: { pending: boolean; name?: string; value?: string; data?: Pick<FormData, "get"> | null; submitter: string | null; id: string }): boolean {
  if (!o.pending) return false;
  if (o.name && o.data) return o.data.get(o.name) === (o.value ?? "");
  return o.submitter === null || o.submitter === o.id;
}

/**
 * Aspect d'un bouton d'envoi.
 * `pending` : couleur conservée, curseur d'attente. `hold` : bloqué par l'action d'un voisin, aspect inchangé le temps du délai.
 * `blocked` : le bouton n'accepte aucun clic.
 */
export function submitState(o: { mine: boolean; shown: boolean; busy: boolean; hold: boolean; disabled: boolean }) {
  return {
    blocked: o.mine || o.busy || o.disabled,
    pending: o.mine,
    hold: !o.mine && !o.disabled && o.hold,
    spinning: o.mine && o.shown,
  };
}

/** Adresse visée par un formulaire de filtres (méthode GET) : les champs remplacent les paramètres, l'ancre de `action` est conservée. */
export function getFormTarget(action: string, entries: Iterable<[string, unknown]>): string {
  const [beforeHash, hash] = action.split("#", 2);
  const path = beforeHash.split("?", 1)[0];
  const q = new URLSearchParams();
  for (const [k, v] of entries) if (typeof v === "string") q.append(k, v);
  const query = q.toString();
  return path + (query ? `?${query}` : "") + (hash ? `#${hash}` : "");
}
