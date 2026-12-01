"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { dismissToast, getAnnouncement, getToasts, noAnnouncement, noToasts, setToastsPaused, subscribeToasts } from "@/lib/toasts";
import { Icon } from "./Icon";

/** Bandes fixées en bas d'écran sur téléphone : les notifications se posent au-dessus, sans couvrir le bouton principal. */
const BOTTOM_BARS = ".bottombar, .nav-page .pk-bar";
/** En-têtes sur ordinateur : la pile se pose dessous, sans couvrir leurs boutons (« Enregistrer et quitter » du parcours de création). */
const HEADERS = ".nav-page .topbar, .fn-top";

/**
 * Pile des notifications, montée une fois : en haut à droite sur ordinateur, au-dessus de la barre basse sur téléphone.
 * Annoncée poliment, sans prendre le focus ; en pause tant qu'on la survole ou qu'on y navigue.
 */
export function Toaster() {
  const list = useSyncExternalStore(subscribeToasts, getToasts, noToasts);
  const spoken = useSyncExternalStore(subscribeToasts, getAnnouncement, noAnnouncement);
  const ref = useRef<HTMLDivElement>(null), held = useRef({ pointer: false, focus: false, dialog: false }), from = useRef<HTMLElement | null>(null);
  const sync = () => setToastsPaused(held.current.pointer || held.current.focus || held.current.dialog);
  // une notification retirée sous le pointeur ou avec le focus ne signale pas qu'on la quitte
  useEffect(() => {
    const box = ref.current;
    held.current = { pointer: held.current.pointer && !!list.length && !!box?.matches(":hover"), focus: !!box?.contains(document.activeElement), dialog: held.current.dialog && !!list.length };
    sync();
  }, [list]);
  const shown = list.length > 0;
  useEffect(() => {
    if (!shown) return;
    const place = () => {
      // une fenêtre ouverte (feuille de filtres, menu) recouvre la pile : le temps de lecture attend sa fermeture
      held.current.dialog = !!document.querySelector("dialog:modal");
      sync();
      const bars = Array.from(document.querySelectorAll(BOTTOM_BARS));
      // une bande qui grandit (message d'erreur dans la barre de décision) repousse la pile aussitôt
      bars.forEach((el) => grown.observe(el));
      const tops = bars.map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top);
      // sans bande, la zone réservée par le téléphone (indicateur d'accueil) reste libre
      const heads = Array.from(document.querySelectorAll(HEADERS), (el) => el.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.bottom);
      ref.current?.style.setProperty("--toast-top", `calc(env(safe-area-inset-top, 0px) + ${Math.max(0, ...heads) + 8}px)`);
      ref.current?.style.setProperty("--toast-bottom", tops.length ? `${Math.max(0, window.innerHeight - Math.min(window.innerHeight, ...tops)) + 8}px` : "calc(env(safe-area-inset-bottom, 0px) + 8px)");
    };
    const grown = new ResizeObserver(place);
    place();
    // ces bandes apparaissent et disparaissent avec la page
    const t = setInterval(place, 250);
    return () => { clearInterval(t); grown.disconnect(); };
  }, [shown]);
  const close = (id: number) => {
    const inside = ref.current?.contains(document.activeElement);
    dismissToast(id);
    if (inside && from.current?.isConnected) from.current.focus({ preventScroll: true });
  };
  return (<>
    <p className="visually-hidden" role="status" aria-live="polite" data-testid="annonce-etat">{spoken}</p>
    <div ref={ref} className="toaster" role="status" aria-live="polite" aria-atomic="false"
      // sans survol (écran tactile), un toucher ne suspend rien : la pile ne doit pas rester sur la page
      onPointerEnter={() => { held.current.pointer = window.matchMedia("(hover: hover)").matches; sync(); }} onPointerLeave={() => { held.current.pointer = false; sync(); }}
      onFocus={(e) => { if (e.relatedTarget instanceof HTMLElement && !ref.current?.contains(e.relatedTarget)) from.current = e.relatedTarget; held.current.focus = true; sync(); }}
      onBlur={(e) => { if (!ref.current?.contains(e.relatedTarget)) { held.current.focus = false; sync(); } }}>
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} data-testid="toast" data-kind={t.kind}>
          <Icon name={t.kind === "ok" ? "check" : "alert"} />
          <p>{t.text}</p>
          {t.action && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { close(t.id); t.action!.run(); }}>{t.action.label}</button>}
          <button type="button" className="toast-close" aria-label="Fermer la notification" onClick={() => close(t.id)}><Icon name="cross" /></button>
        </div>
      ))}
    </div>
  </>);
}
