"use client";
import { useActionState, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { isSubmitter, submitState } from "@/lib/pending";
import type { Permission } from "@/lib/rbac";
import { Icon } from "./Icon";
import { LockContext, ScopeContext, useDelayed, useFocusBack, useReportBusy } from "./pending";
import { useRefusal } from "./Rights";

/** `reauth` : l'action demande le mot de passe (session rétablie par « Rester connecté »). Le formulaire affiche alors le champ `confirmPassword`. */
export type FormState = { error?: string; ok?: string; reauth?: boolean } | null;
type ServerAction = (prev: FormState, fd: FormData) => Promise<FormState>;

/**
 * Bouton d'envoi. Bloqué dès le clic (pas de double envoi) ; après 300 ms il garde sa couleur, affiche l'icône animée et `pendingLabel`,
 * qui dit ce qui se passe. `disabled` reste réservé aux vrais refus (bouton grisé). `pendingLabel=""` : bouton réduit à son icône.
 */
export function Submit({ children, className = "btn btn-primary", icon, pendingLabel, name, value, formNoValidate, ariaLabel, disabled, describedBy, style }: { children: React.ReactNode; pendingLabel: string; ariaLabel?: string; className?: string; icon?: string; name?: string; value?: string; formNoValidate?: boolean; disabled?: boolean; describedBy?: string; style?: React.CSSProperties }) {
  const status = useFormStatus(), lock = useContext(LockContext), id = useId();
  const pending = status.pending || lock.pending;
  const mine = isSubmitter({ pending, name, value, data: status.data, submitter: lock.submitter, id });
  const shown = useDelayed(mine);
  const holding = useDelayed(pending);
  const s = submitState({ mine, shown, busy: pending || lock.busy, hold: lock.hold || (pending && !holding), disabled: !!disabled });
  return (
    <button type="submit" data-submit={id} aria-label={ariaLabel && s.spinning && pendingLabel ? `${pendingLabel} (${ariaLabel})` : ariaLabel} aria-describedby={describedBy} name={name} value={value} formNoValidate={formNoValidate} className={className} style={style}
      disabled={s.blocked} aria-disabled={s.blocked} aria-busy={s.pending || undefined} data-pending={s.pending ? "" : undefined} data-hold={s.hold ? "" : undefined}>
      {s.spinning ? <Icon name="spin" spinning /> : icon && <Icon name={icon} />}{s.spinning ? pendingLabel : children}
    </button>
  );
}

/** Formulaire relié à une action serveur : l'erreur revient près du formulaire, jamais en alerte de navigateur. */
/** `resetOnOk` : formulaire d'ajout. Après un succès, les champs reviennent à leur valeur initiale (vide) au lieu de garder la saisie, pour ne pas ajouter deux fois la même chose. */
/** `need` : droit exigé par l'action ; sans lui, les champs restent lisibles mais verrouillés (le serveur refuse de toute façon). */
/** `resetOnField` : nom d'un bouton d'envoi (ex. « Rétablir les valeurs par défaut ») après lequel les champs reprennent les valeurs enregistrées au lieu de la saisie. */
export function ActionForm({ action, children, hidden, style, className, id, resetOnOk, resetOnField, need }: { need?: Permission; action: ServerAction; children: React.ReactNode; hidden?: Record<string, string | number>; style?: React.CSSProperties; className?: string; id?: string; resetOnOk?: boolean; resetOnField?: string }) {
  const [state, formAction, isPending] = useActionState(action, null);
  const reauthId = useId();
  const refused = useRefusal(need) !== null;
  // verrouillage ciblé : ce formulaire pendant son envoi, et pendant celui d'un voisin de la même carte (ActionScope)
  const scope = useContext(ScopeContext);
  useReportBusy(useId(), isPending);
  const busy = isPending || scope.busy;
  const shown = useDelayed(busy);
  const [submitter, setSubmitter] = useState<string | null>(null);
  const lock = useMemo(() => ({ pending: false, busy, hold: busy && !shown, submitter }), [busy, shown, submitter]);
  const keepFocus = useFocusBack(busy);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    setSubmitter((e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-submit") ?? null);
    keepFocus(e.currentTarget);
  };
  // mot de passe redemandé : le champ naît verrouillé avec la carte, il prend le focus dès qu'il est utilisable (une fois par réponse)
  const reauth = useRef<HTMLInputElement>(null), asked = useRef<FormState>(null);
  useEffect(() => { if (state?.reauth && !busy && asked.current !== state) { asked.current = state; reauth.current?.focus(); } }, [state, busy]);
  const ref = useRef<HTMLFormElement>(null), sent = useRef<FormData | null>(null);
  // React 19 vide les champs non contrôlés une fois l'action terminée, même en cas d'erreur : on remet ce que la personne avait saisi.
  const keep = (fd: FormData) => { sent.current = fd; return formAction(fd); };
  useEffect(() => {
    const fd = sent.current, form = ref.current;
    if (!state || !fd || !form) return;
    if (state.ok && (resetOnOk || (resetOnField && fd.has(resetOnField)))) { form.reset(); return; }
    const seen: Record<string, number> = {};
    for (const el of Array.from(form.elements)) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
      const i = (seen[el.name] = (seen[el.name] ?? -1) + 1);
      const v = fd.getAll(el.name)[i];
      if (typeof v !== "string") continue;
      if (el instanceof HTMLInputElement && ["checkbox", "radio", "hidden", "file", "submit", "button"].includes(el.type)) continue;
      if (el.value !== v) el.value = v;
    }
  }, [state, resetOnOk, resetOnField]);
  return (
    <form ref={ref} action={keep} onSubmit={onSubmit} style={style} className={className} id={id} data-pending={isPending ? "" : undefined} aria-busy={isPending || undefined}>
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <LockContext.Provider value={lock}>
      <fieldset className={refused ? "form-lock locked" : "form-lock"} disabled={refused || busy} data-hold={!refused && lock.hold ? "" : undefined}>
      {children}
      {state?.reauth && (
        <div className="field reauth-field" style={{ marginTop: 12 }}>
          <label htmlFor={reauthId}>Confirmez votre mot de passe</label>
          <input ref={reauth} id={reauthId} name="confirmPassword" type="password" autoComplete="current-password" required />
          <span className="help">Votre session a été rétablie automatiquement. Par sécurité, le mot de passe est redemandé une fois pour modifier une clé API.</span>
        </div>
      )}
      </fieldset>
      </LockContext.Provider>
      {state?.error && <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">Action refusée</p><p className="banner-body">{state.error}</p></div></div>}
      {state?.ok && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{state.ok}</p></div></div>}
    </form>
  );
}
