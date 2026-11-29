"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Permission } from "@/lib/rbac";
import { ActionForm, type FormState } from "./forms";
import { Icon } from "./Icon";

type Message = { text: string; turn: number } | null;
const Notify = createContext<(text: string) => void>(() => {});
const Current = createContext<Message>(null);

/**
 * Confirmations d'une section : quand une action fait disparaître son propre formulaire (bouton « Confirmer », « Retirer »), son message de
 * réussite s'affiche dans `FeedbackRegion` et y reçoit le focus, au lieu de disparaître avec lui. L'envoi de tout formulaire de la section
 * efface le message précédent.
 */
export function Feedback({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState<Message>(null);
  const turn = useRef(0);
  const notify = useCallback((text: string) => setMessage({ text, turn: ++turn.current }), []);
  return (
    <Notify.Provider value={notify}>
      <Current.Provider value={message}>
        <div onSubmitCapture={() => setMessage(null)}>{children}</div>
      </Current.Provider>
    </Notify.Provider>
  );
}

export function FeedbackRegion() {
  const message = useContext(Current);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (message) ref.current?.focus(); }, [message]);
  return (
    <div ref={ref} tabIndex={-1} role="status" data-testid="section-feedback" style={{ scrollMarginTop: 80 }}>
      {message && <div className="banner banner-sain" style={{ marginBottom: 12 }}><Icon name="check" /><div><p className="banner-title">{message.text}</p></div></div>}
    </div>
  );
}

/** `ActionForm` dont le message de réussite est confié à `FeedbackRegion` ; les refus restent près du formulaire. */
export function FeedbackForm({ action, ...props }: { need?: Permission; action: (prev: FormState, fd: FormData) => Promise<FormState>; children: React.ReactNode; hidden?: Record<string, string | number>; style?: React.CSSProperties }) {
  const notify = useContext(Notify);
  const run = useCallback(async (prev: FormState, fd: FormData) => {
    const r = await action(prev, fd);
    if (!r?.ok) return r;
    notify(r.ok);
    return null;
  }, [action, notify]);
  return <ActionForm {...props} action={run} />;
}
