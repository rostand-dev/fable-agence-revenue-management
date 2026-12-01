"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { scheduleReveal } from "@/lib/pending";

/** Vrai seulement quand `active` dure depuis plus de `ms` (300 ms par défaut, voir lib/pending). */
export function useDelayed(active: boolean, ms?: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    return scheduleReveal(() => setShown(true), ms);
  }, [active, ms]);
  return active && shown;
}

/**
 * Un champ verrouillé perd le focus : on le lui rend à la fin de l'action, si rien d'autre ne l'a pris entre-temps.
 * La fonction rendue est à appeler au lancement de l'action, avec le bloc qui va être verrouillé.
 */
export function useFocusBack(busy: boolean) {
  const kept = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = kept.current;
    if (busy || !el) return;
    kept.current = null;
    if ((!document.activeElement || document.activeElement === document.body) && el.isConnected) el.focus({ preventScroll: true });
  }, [busy]);
  return useCallback((within: Element | null) => {
    const a = document.activeElement;
    kept.current = a instanceof HTMLElement && within?.contains(a) ? a : null;
  }, []);
}

/**
 * Ce que les boutons d'un formulaire savent de l'envoi en cours.
 * `pending` : envoi suivi hors de `useFormStatus` (formulaire de filtres) ; `busy` : verrouillé (par lui-même ou par un voisin de la carte) ;
 * `hold` : verrouillé depuis moins de 300 ms, aspect inchangé ; `submitter` : identifiant du bouton qui a lancé l'envoi.
 */
export type Lock = { pending: boolean; busy: boolean; hold: boolean; submitter: string | null };
export const LockContext = createContext<Lock>({ pending: false, busy: false, hold: false, submitter: null });

type Scope = { busy: boolean; report: (id: string) => () => void };
export const ScopeContext = createContext<Scope>({ busy: false, report: () => () => {} });

/** Signale à la carte englobante qu'une action est en cours tant que `active` est vrai (et jusqu'au démontage). */
export function useReportBusy(id: string, active: boolean) {
  const { report } = useContext(ScopeContext);
  useEffect(() => { if (active) return report(id); }, [active, id, report]);
}

type ScopeTag = "div" | "article" | "section" | "li" | "details";
/**
 * Verrouillage ciblé : pendant l'action d'un de ses formulaires, tous les formulaires de la carte sont verrouillés (jamais l'écran entier).
 * Rend la balise demandée. Une carte placée dans une autre est verrouillée avec elle, pas l'inverse.
 */
export function ActionScope({ as: Tag = "div", children, ...props }: { as?: ScopeTag } & React.HTMLAttributes<HTMLElement> & { "data-testid"?: string; [data: `data-${string}`]: string | number | boolean | undefined }) {
  const parent = useContext(ScopeContext);
  const [ids, setIds] = useState<string[]>([]);
  const report = useCallback((id: string) => {
    setIds((l) => (l.includes(id) ? l : [...l, id]));
    return () => setIds((l) => l.filter((x) => x !== id));
  }, []);
  const busy = parent.busy || ids.length > 0;
  const value = useMemo(() => ({ busy, report }), [busy, report]);
  const Element = Tag as React.ElementType;
  return (
    <ScopeContext.Provider value={value}>
      <Element {...props} aria-busy={busy || undefined}>{children}</Element>
    </ScopeContext.Provider>
  );
}

/** Champs d'une carte placés hors de tout formulaire (commentaire de la barre de décision) : verrouillés avec elle. */
export function ScopeFields({ children }: { children: React.ReactNode }) {
  const { busy } = useContext(ScopeContext);
  const shown = useDelayed(busy);
  return <fieldset className="form-lock" disabled={busy} data-hold={busy && !shown ? "" : undefined}>{children}</fieldset>;
}

/** Champs d'un formulaire sans `ActionForm` (connexion, mot de passe) : verrouillés pendant l'envoi ; le focus revient ensuite. */
export function PendingFields({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  const shown = useDelayed(pending);
  // le dernier élément qui a eu le focus ici : le verrouillage le lui retire avant que ce composant n'apprenne l'envoi
  const last = useRef<HTMLElement | null>(null), sent = useRef(false);
  useEffect(() => {
    if (pending) { sent.current = true; return; }
    const el = last.current;
    if (!sent.current || !el) return;
    sent.current = false;
    if ((!document.activeElement || document.activeElement === document.body) && el.isConnected) el.focus({ preventScroll: true });
  }, [pending]);
  return <fieldset className="form-lock" disabled={pending} data-hold={pending && !shown ? "" : undefined} onFocus={(e) => { last.current = e.target; }}>{children}</fieldset>;
}
