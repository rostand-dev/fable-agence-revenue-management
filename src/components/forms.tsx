"use client";
import { startTransition, useActionState, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal, requestFormReset, useFormStatus } from "react-dom";
import { rememberSurroundings } from "@/lib/focus-after";
import { navActive } from "@/lib/nav-progress";
import { pokeJobs } from "./Jobs";
import { isUnreachable, OFFLINE_CHECK_ERROR, OFFLINE_CHECK_TOAST, OFFLINE_ERROR, OFFLINE_TOAST, OFFLINE_WRITE_ERROR, OFFLINE_WRITE_TOAST } from "@/lib/network";
import { isSubmitter, PENDING_DELAY_MS, SLOW_AFTER_MS, SLOW_LABEL, submitState } from "@/lib/pending";
import type { Permission } from "@/lib/rbac";
import { Icon } from "./Icon";
import { PasskeyProofButton } from "./PasskeyUi";
import { GoogleReauthLink } from "./GoogleBits";
import { LockContext, ScopeContext, useDelayed, useFocusBack, useReportBusy } from "./pending";
import { useRefusal } from "./Rights";
import { dismissKey, dismissRetries, dismissToast, toast } from "@/lib/toasts";
import { useShowIntent, type Intent } from "./optimistic";

/**
 * `reauth` : l'action demande le mot de passe (session rétablie par « Rester connecté »). Le formulaire affiche alors le champ `confirmPassword`.
 * `field` : nom du champ en cause ; l'erreur s'affiche sous lui. `offline` : le serveur n'a pas répondu.
 * `note` : information à garder sous les yeux après une réussite ; elle reste dans le formulaire jusqu'à l'envoi suivant.
 * `undoable` : le geste réussi peut encore être annulé ; la notification le propose alors (si le formulaire porte `undo`).
 */
export type FormState = { error?: string; ok?: string; note?: string; reauth?: boolean; /** Compte sans mot de passe : l'action demande de confirmer l'identité avec Google (bouton à la place du champ mot de passe). */ google?: boolean; /** L'action demande aussi le code du second facteur (champ `mfaCode`). */ mfa?: boolean; /** Une passkey peut remplacer le code (avec `mfa`). */ passkey?: boolean; field?: string; offline?: boolean; undoable?: boolean; proof?: string; /** Une tâche en arrière-plan vient d'être lancée : l'écran en suit l'avancement. */ job?: boolean } | null;
type ServerAction = (prev: FormState, fd: FormData) => Promise<FormState>;

/** Sujet d'un geste annulable : le dossier ou l'alerte que désigne le formulaire. */
function subjectOf(hidden: Record<string, string | number> | undefined): string | null {
  const id = hidden?.opportunityId ?? hidden?.alertId;
  return id === undefined ? null : `geste:${id}`;
}

/** Ce que renvoie l'annulation : l'envoi d'origine, plus la preuve du geste à défaire. */
function withProof(fd: FormData, proof: string | undefined): FormData {
  const copy = new FormData();
  for (const [k, v] of fd.entries()) copy.append(k, v);
  if (proof) copy.set("proof", proof);
  return copy;
}

/** « Annuler » depuis la notification : le formulaire d'origine a souvent disparu, tout s'annonce donc par notification. */
function runUndo(undo: ServerAction, fd: FormData, key: string | undefined) {
  let waiting = 0;
  const timer = setTimeout(() => { waiting = toast({ text: "Annulation en cours…", key, hold: true }); }, PENDING_DELAY_MS);
  const answered = () => { clearTimeout(timer); dismissToast(waiting); };
  startTransition(async () => {
    let r: FormState;
    try { r = await undo(null, fd); }
    catch (e) {
      answered();
      if (!isUnreachable(e)) throw e;
      toast({ kind: "error", text: OFFLINE_TOAST, action: { label: "Réessayer", run: () => runUndo(undo, fd, key) }, retry: true, key });
      return;
    }
    answered();
    if (r?.ok) toast({ text: r.ok, key });
    else if (r?.error) toast({ kind: "error", text: r.error, key });
  });
}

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
  const slow = useDelayed(mine, SLOW_AFTER_MS);
  // bouton réduit à son icône : il le reste
  const label = slow && pendingLabel ? SLOW_LABEL : pendingLabel;
  return (
    <button type="submit" data-submit={id} aria-label={ariaLabel && s.spinning && label ? `${label} (${ariaLabel})` : ariaLabel} aria-describedby={describedBy} name={name} value={value} formNoValidate={formNoValidate} className={className} style={style}
      disabled={s.blocked} aria-disabled={s.blocked} aria-busy={s.pending || undefined} data-pending={s.pending ? "" : undefined} data-hold={s.hold ? "" : undefined}>
      {s.spinning ? <Icon name="spin" spinning /> : icon && <Icon name={icon} />}{s.spinning ? label : children}
    </button>
  );
}

/**
 * Formulaire relié à une action serveur. La réussite s'annonce par une notification (components/Toaster), qui survit au formulaire ;
 * l'erreur reste près de lui — sous le champ en cause quand l'action le désigne — jusqu'à la saisie suivante.
 */
/** `resetOnOk` : formulaire d'ajout. Après un succès, les champs reviennent à leur valeur initiale (vide) au lieu de garder la saisie, pour ne pas ajouter deux fois la même chose. */
/** `need` : droit exigé par l'action ; sans lui, les champs restent lisibles mais verrouillés (le serveur refuse de toute façon). */
/** `writes` : l'envoi écrit chez un service externe ; une connexion perdue dit que l'écriture a pu partir. */
/** `replay={false}` : l'envoi crée quelque chose sans protection contre les doublons ; une connexion perdue ne propose pas « Réessayer ». */
/** `resetOnField` : nom d'un bouton d'envoi (ex. « Rétablir les valeurs par défaut ») après lequel les champs reprennent les valeurs enregistrées au lieu de la saisie. */
/** `intent` : décision montrée sur la carte (`OptimisticScope`) dès l'envoi. `undo` : action inverse, proposée par la notification quand le serveur répond `undoable`. */
export function ActionForm({ action, children, hidden, style, className, id, resetOnOk, resetOnField, need, replay = true, writes, intent, undo }: { writes?: boolean; intent?: Intent; undo?: ServerAction; replay?: boolean; need?: Permission; action: ServerAction; children: React.ReactNode; hidden?: Record<string, string | number>; style?: React.CSSProperties; className?: string; id?: string; resetOnOk?: boolean; resetOnField?: string }) {
  const ref = useRef<HTMLFormElement>(null), sent = useRef<FormData | null>(null);
  const refocus = useRef<(() => void) | null>(null), offered = useRef(0);
  const showIntent = useShowIntent();
  // l'annonce se fait ici, au retour de l'action : elle a lieu même si le formulaire a disparu entre-temps
  const run = async (prev: FormState, fd: FormData): Promise<FormState> => {
    let r: FormState;
    try { r = await action(prev, fd); }
    catch (e) {
      if (!isUnreachable(e)) throw e;
      offered.current = toast(replay ? { kind: "error", text: OFFLINE_TOAST, action: { label: "Réessayer", run: () => retry(fd) }, retry: true } : { kind: "error", text: writes ? OFFLINE_WRITE_TOAST : OFFLINE_CHECK_TOAST });
      // le mot de passe redemandé le reste : le champ ne doit pas disparaître avec la coupure
      return { error: replay ? OFFLINE_ERROR : writes ? OFFLINE_WRITE_ERROR : OFFLINE_CHECK_ERROR, offline: true, reauth: prev?.reauth };
    }
    if (r?.ok) {
      const key = subjectOf(hidden) ?? undefined;
      toast(undo && r.undoable ? { text: r.ok, key, action: { label: "Annuler", run: () => runUndo(undo, withProof(fd, r.proof), key) } } : { text: r.ok });
      refocus.current?.();
      if (r.job) pokeJobs();
    }
    // formulaire disparu, rangé dans un menu refermé, ou page en train de changer (React applique alors le refus en même temps qu'il retire le formulaire) : le refus s'annonce
    else if (r?.error && (navActive() || !ref.current?.isConnected || ref.current.closest("details:not([open])"))) toast({ kind: "error", text: r.error });
    return r;
  };
  // « Réessayer » renvoie exactement ce qui était parti, jamais une relecture du formulaire : React l'a vidé entre-temps,
  // et un formulaire verrouillé n'enverrait que ses champs cachés (ce qui effacerait des réglages)
  const retry = (fd: FormData) => {
    const form = ref.current;
    if (!form?.isConnected) { startTransition(async () => { await run(null, fd); }); return; }
    if (locked.current) return;
    sent.current = fd;
    keepFocus(form);
    refocus.current = rememberSurroundings(form);
    setReplayed(latest.current);
    startTransition(() => { if (intent) showIntent(intent); requestFormReset(form); formAction(fd); });
  };
  const [state, formAction, isPending] = useActionState(run, null);
  // réponse sur laquelle un « Réessayer » est parti : tant qu'elle est là et que l'envoi court, le bouton d'origine attend
  const [replayed, setReplayed] = useState<FormState | undefined>(undefined);
  const latest = useRef<FormState>(state), locked = useRef(false);
  latest.current = state;
  const reauthId = useId(), errorId = useId();
  const refused = useRefusal(need) !== null;
  // verrouillage ciblé : ce formulaire pendant son envoi, et pendant celui d'un voisin de la même carte (ActionScope)
  const scope = useContext(ScopeContext);
  useReportBusy(useId(), isPending);
  const busy = isPending || scope.busy;
  const shown = useDelayed(busy);
  locked.current = busy || refused;
  const replaying = isPending && replayed !== undefined && replayed === state;
  const [submitter, setSubmitter] = useState<string | null>(null);
  const lock = useMemo(() => ({ pending: replaying, busy, hold: busy && !shown, submitter }), [replaying, busy, shown, submitter]);
  const keepFocus = useFocusBack(busy);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    dismissRetries();
    const subject = subjectOf(hidden);
    if (subject) dismissKey(subject);
    setSubmitter((e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-submit") ?? null);
    keepFocus(e.currentTarget);
    refocus.current = rememberSurroundings(e.currentTarget);
  };
  // mot de passe redemandé : le champ naît verrouillé avec la carte, il prend le focus dès qu'il est utilisable (une fois par réponse)
  const reauth = useRef<HTMLInputElement>(null), asked = useRef<FormState>(null);
  const mfaCode = useRef<HTMLInputElement>(null);
  useEffect(() => { if ((state?.reauth || state?.mfa) && !busy && asked.current !== state) { asked.current = state; (state.reauth ? reauth.current : mfaCode.current)?.focus(); } }, [state, busy]);
  // une erreur s'efface dès que la personne modifie un champ
  const [read, setRead] = useState<FormState>(null);
  const error = state?.error && read !== state ? state.error : null;
  const onEdit = () => {
    if (!state?.error || read === state) return;
    setRead(state);
    // la saisie change : « Réessayer » renverrait l'ancienne
    if (state.offline) dismissToast(offered.current);
  };
  // une valeur cachée tenue par la page (commentaire de la barre de décision) change : c'est aussi une saisie
  const carried = JSON.stringify(hidden ?? {}), before = useRef(carried);
  useEffect(() => { if (before.current !== carried) { before.current = carried; onEdit(); } });
  // bloc du champ désigné par l'action ; `undefined` : pas encore cherché, `null` : introuvable (l'erreur reste sous le formulaire)
  const [under, setUnder] = useState<HTMLElement | null | undefined>(undefined);
  const field = error ? state?.field : undefined;
  useEffect(() => {
    if (!field) { setUnder(undefined); return; }
    const found = ref.current?.elements.namedItem(field);
    const el = found instanceof RadioNodeList ? found[0] : found;
    if (!(el instanceof HTMLElement) || (el as HTMLInputElement).type === "hidden") { setUnder(null); return; }
    setUnder(el.closest<HTMLElement>(".field") ?? el.closest("label")?.parentElement ?? el.parentElement);
    const described = el.getAttribute("aria-describedby");
    el.setAttribute("aria-invalid", "true");
    el.setAttribute("aria-describedby", described ? `${described} ${errorId}` : errorId);
    return () => {
      el.removeAttribute("aria-invalid");
      if (described) el.setAttribute("aria-describedby", described); else el.removeAttribute("aria-describedby");
    };
  }, [field, state, errorId]);
  // React 19 vide les champs non contrôlés une fois l'action terminée, même en cas d'erreur : on remet ce que la personne avait saisi.
  // appelée par React dans la transition de l'envoi : l'affichage optimiste tient jusqu'à la réponse
  const keep = (fd: FormData) => { sent.current = fd; if (intent) showIntent(intent); return formAction(fd); };
  useEffect(() => {
    const fd = sent.current, form = ref.current;
    if (!state || !fd || !form) return;
    if (state.ok && (resetOnOk || (resetOnField && fd.has(resetOnField)))) { form.reset(); return; }
    const seen: Record<string, number> = {};
    for (const el of Array.from(form.elements)) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
      // serveur injoignable : les cases et les choix reviennent aussi à ce qui était parti (un fichier, lui, ne se rétablit pas)
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) { if (state.offline) el.checked = fd.getAll(el.name).includes(el.value); continue; }
      const i = (seen[el.name] = (seen[el.name] ?? -1) + 1);
      const v = fd.getAll(el.name)[i];
      if (typeof v !== "string") continue;
      if (el instanceof HTMLInputElement && ["hidden", "file", "submit", "button"].includes(el.type)) continue;
      if (el.value !== v) el.value = v;
    }
  }, [state, resetOnOk, resetOnField]);
  return (
    <form ref={ref} action={keep} onSubmit={onSubmit} onInput={onEdit} onChange={onEdit} style={style} className={className} id={id} data-pending={isPending ? "" : undefined} aria-busy={isPending || undefined}>
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <LockContext.Provider value={lock}>
      <fieldset className={refused ? "form-lock locked" : "form-lock"} disabled={refused || busy} data-hold={!refused && lock.hold ? "" : undefined}>
      {children}
      {state?.mfa && (
        <div className="field reauth-field" style={{ marginTop: 12 }}>
          <label htmlFor={`${reauthId}-mfa`}>Code de vérification</label>
          <input ref={mfaCode} id={`${reauthId}-mfa`} name="mfaCode" type="text" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={14} required={!state.passkey} aria-describedby={`${reauthId}-mfa-help`} />
          <span className="help" id={`${reauthId}-mfa-help`}>Code à 6 chiffres de votre application d'authentification, ou un code de secours. Demandé pour une action sensible (clé API, équipe) quand la double authentification est active.{state.passkey ? " Vous pouvez aussi vérifier une passkey." : ""}</span>
          {state.passkey && <PasskeyProofButton />}
        </div>
      )}
      {state?.google && (
        <div className="field reauth-field" style={{ marginTop: 12 }} data-testid="reauth-google">
          <p style={{ margin: 0, fontWeight: 600 }}>Confirmez votre identité</p>
          <span className="help">Votre compte n'a pas de mot de passe. Par sécurité, Google redemande la connexion avant une action sensible (clé API, équipe) ; vous reviendrez sur cette page pour valider.</span>
          <GoogleReauthLink />
        </div>
      )}
      {state?.reauth && (
        <div className="field reauth-field" style={{ marginTop: 12 }}>
          <label htmlFor={reauthId}>Confirmez votre mot de passe</label>
          <input ref={reauth} id={reauthId} name="confirmPassword" type="password" autoComplete="current-password" required />
          <span className="help">Votre session a été rétablie automatiquement. Par sécurité, le mot de passe est redemandé une fois pour une action sensible (clé API, équipe).</span>
        </div>
      )}
      </fieldset>
      </LockContext.Provider>
      {field && under && createPortal(<p id={errorId} className="field-error" role="alert">{error}</p>, under)}
      {state?.ok && state.note && !isPending && <div className="banner banner-tech" data-testid="form-note" style={{ marginTop: 12 }}><Icon name="info" /><div><p className="banner-body">{state.note}</p></div></div>}
      {error && (!field || under === null) && <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">{state?.offline ? "Connexion perdue" : "Action refusée"}</p><p className="banner-body">{error}</p></div></div>}
    </form>
  );
}
