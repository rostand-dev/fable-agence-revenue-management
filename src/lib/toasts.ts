/**
 * Notifications éphémères (components/Toaster). La file vit ici, hors de tout composant : le résultat d'une action reste annoncé
 * même si son formulaire a disparu ou si la personne a changé de page entre-temps.
 */
export const TOAST_MS = 5_000;
/** Plus long quand la notification propose un geste. */
export const TOAST_ACTION_MS = 8_000;
export const TOAST_MAX = 3;
/** Après une pause (survol, focus), il reste au moins ce temps de lecture. */
const RESUME_MIN_MS = 1_500;

export type ToastAction = { label: string; run: () => void };
/**
 * `retry` : propose de renvoyer une saisie ; la proposition tombe dès qu'autre chose est envoyé (`dismissRetries`).
 * `key` : ce sur quoi porte la notification (un dossier, une alerte). Deux sujets gardent chacun la leur, même au texte identique ; `dismissKey` la retire.
 */
export type Toast = { id: number; kind: "ok" | "error"; text: string; action?: ToastAction; retry?: boolean; key?: string };

const NONE: readonly Toast[] = [];
let list = NONE, last = 0, paused = false;
const timers = new Map<number, { left: number; since: number; handle?: ReturnType<typeof setTimeout> }>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function subscribeToasts(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export const getToasts = () => list;

/**
 * Annonce vocale d'un état qui n'est pas une notification (décision en cours de confirmation, écriture en cours) : une région permanente,
 * hors de tout `aria-busy`, la porte (components/Toaster). Une région qui naît avec son texte, ou qui vit dans une carte occupée, n'est pas lue.
 */
let announcement = "";
export const getAnnouncement = () => announcement;
export const noAnnouncement = () => "";
export function announce(text: string) { if (text === announcement) return; announcement = text; emit(); }
export const noToasts = () => NONE;

function arm(id: number) {
  const t = timers.get(id);
  if (!t || !Number.isFinite(t.left)) return; // `hold` : reste jusqu'à ce qu'on la retire
  t.since = Date.now();
  t.handle = setTimeout(() => dismissToast(id), t.left);
}

function drop(id: number) {
  clearTimeout(timers.get(id)?.handle);
  timers.delete(id);
  list = list.filter((x) => x.id !== id);
}

export function dismissToast(id: number) {
  if (!timers.has(id)) return;
  drop(id);
  emit();
}

/** Ajoute une notification ; la même, encore affichée, est remplacée, et la plus ancienne part au-delà de `TOAST_MAX`. */
/** `hold` : notification d'attente, qui reste jusqu'à la réponse (le geste qui l'a posée la retire). */
export function toast({ kind = "ok", text, action, retry, key, hold }: { kind?: Toast["kind"]; text: string; action?: ToastAction; retry?: boolean; key?: string; hold?: boolean }): number {
  const same = list.find((x) => (key ? x.key === key : !x.key && x.kind === kind && x.text === text));
  if (same) drop(same.id);
  const id = ++last;
  list = [...list, { id, kind, text, action, retry, key }];
  timers.set(id, { left: hold ? Infinity : action ? TOAST_ACTION_MS : TOAST_MS, since: 0 });
  while (list.length > TOAST_MAX) drop(list[0].id);
  if (!paused) arm(id);
  emit();
  return id;
}

/** Un nouvel envoi rend caduques les propositions « Réessayer » : rejouées plus tard, elles écraseraient une saisie plus récente. */
export function dismissRetries() {
  const old = list.filter((x) => x.retry);
  if (!old.length) return;
  old.forEach((x) => drop(x.id));
  emit();
}

/** Un nouveau geste sur le même sujet rend caduque la proposition précédente (« Annuler » un rejet déjà rouvert, par exemple). */
export function dismissKey(key: string) {
  const old = list.filter((x) => x.key === key);
  if (!old.length) return;
  old.forEach((x) => drop(x.id));
  emit();
}

export function setToastsPaused(next: boolean) {
  if (next === paused) return;
  paused = next;
  for (const [id, t] of timers) {
    if (!paused) { arm(id); continue; }
    clearTimeout(t.handle);
    t.left = Math.max(RESUME_MIN_MS, t.left - (Date.now() - t.since));
  }
}
