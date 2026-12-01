"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useTransition } from "react";
import { getFormTarget } from "@/lib/pending";
import { LockContext, useDelayed } from "./pending";

/**
 * Formulaire de filtres (méthode GET) : sans JavaScript, le navigateur l'envoie comme avant ; avec, la page suivante est chargée par
 * le routeur, ce qui donne un état « en cours » au bouton (`Submit`) et verrouille les champs le temps de la navigation.
 * `action` : chemin de la page, ancre comprise.
 */
export function GetForm({ action, children, ...props }: { action: string; children: React.ReactNode } & Omit<React.FormHTMLAttributes<HTMLFormElement>, "action" | "method" | "onSubmit"> & { [data: `data-${string}`]: string | undefined }) {
  const router = useRouter();
  // les champs sont non contrôlés : un changement d'adresse (envoi, « Réinitialiser », valeurs corrigées par la page) les reconstruit
  const query = useSearchParams().toString();
  const [pending, start] = useTransition();
  const shown = useDelayed(pending);
  const ref = useRef<HTMLFormElement>(null);
  // l'élément qui avait le focus à l'envoi, retrouvé par son nom : le formulaire a pu être reconstruit entre-temps
  const sent = useRef<{ focus: string | null } | null>(null);
  useEffect(() => {
    const was = sent.current, form = ref.current;
    if (pending || !was || !form) return;
    sent.current = null;
    // dans une feuille (filtres du téléphone) : elle se referme, même quand les filtres n'ont pas changé
    const sheet = form.closest("dialog");
    if (sheet) { sheet.close(); return; }
    if (was.focus && (!document.activeElement || document.activeElement === document.body)) form.querySelector<HTMLElement>(was.focus)?.focus({ preventScroll: true });
  }, [pending]);
  const lock = useMemo(() => ({ pending, busy: pending, hold: pending && !shown, submitter: null }), [pending, shown]);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    // lu avant de verrouiller les champs : un champ désactivé ne serait plus envoyé
    const target = getFormTarget(action, new FormData(e.currentTarget).entries());
    const a = document.activeElement;
    const name = a instanceof HTMLElement && e.currentTarget.contains(a) ? a.getAttribute("name") : null;
    sent.current = { focus: name ? `[name="${CSS.escape(name)}"]` : a instanceof HTMLButtonElement && e.currentTarget.contains(a) ? 'button[type="submit"]' : null };
    start(() => router.push(target));
  };
  return (
    <form key={query} ref={ref} {...props} method="get" action={action} onSubmit={onSubmit} aria-busy={pending || undefined}>
      <LockContext.Provider value={lock}>
        <fieldset className="form-lock" disabled={pending} data-hold={lock.hold ? "" : undefined}>{children}</fieldset>
      </LockContext.Provider>
    </form>
  );
}
