/**
 * Chargement d'une page en cours : barre de progression (components/NavProgress) et squelette (components/NavScreen).
 * Début : `onRouterTransitionStart` (instrumentation-client). Fin : le routeur écrit la nouvelle adresse dans l'historique.
 *
 * Pas de fichiers `loading.tsx` : ils font aussi diffuser les pages en deux temps au chargement direct, ce qui empêche
 * d'arriver sur une ancre (#journal, #preuve-…) et montre un squelette même pour une page rapide.
 */
type Listener = () => void;
/** Au-delà, la barre et le squelette s'effacent d'eux-mêmes : une navigation abandonnée ne les laisse jamais à l'écran. */
export const NAV_GIVE_UP_MS = 30_000;

const listeners = new Set<Listener>();
let waiting = false, target: string | null = null, giveUp: ReturnType<typeof setTimeout> | undefined, watched: History | null = null;

// différé : l'écriture dans l'historique a lieu pendant que React applique la page, moment où il refuse toute mise à jour
const emit = () => queueMicrotask(() => listeners.forEach((l) => l()));
export function subscribeNav(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export const navActive = () => waiting;
/** Adresse (chemin et paramètres) de la page attendue, quand c'est un autre écran que celui affiché ; `null` sinon (filtres, onglets, retour en arrière). */
export const navTarget = () => target;

/** Même page (chemin et paramètres) : seule l'ancre change, ou rien. */
export function isSamePage(to: string, current: string): boolean {
  const a = new URL(to, current), b = new URL(current);
  return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
}

export function navStart(url: string, type: "push" | "replace" | "traverse" = "push", current: string = location.href, history: History = window.history) {
  // retour en arrière : le navigateur a déjà changé l'adresse, la comparaison ne dit rien
  if (type !== "traverse" && isSamePage(url, current)) {
    // retour à la page affichée pendant qu'une autre se fait attendre : elle réapparaît tout de suite
    if (target !== null) { target = null; emit(); }
    return;
  }
  watch(history);
  waiting = true;
  const to = new URL(url, current);
  target = type !== "traverse" && to.pathname !== new URL(current).pathname ? to.pathname + to.search : null;
  clearTimeout(giveUp);
  giveUp = setTimeout(navCommitted, NAV_GIVE_UP_MS);
  emit();
}

export function navCommitted() {
  clearTimeout(giveUp);
  if (!waiting) return;
  waiting = false;
  target = null;
  emit();
}

/** Signale chaque écriture d'adresse, sans rien changer à son effet. Posé une seule fois. */
function watch(history: History) {
  if (watched === history) return;
  watched = history;
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
      original.apply(this, args);
      navCommitted();
    };
  }
}
