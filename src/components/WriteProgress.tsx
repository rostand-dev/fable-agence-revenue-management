"use client";
import { useContext, useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { announce } from "@/lib/toasts";
import { LockContext } from "./pending";

/**
 * Écriture chez un service externe : tant que la réponse n'est pas là, le bloc (verrouillé par son formulaire) montre que le travail continue,
 * ce que le serveur enchaîne et le temps écoulé. La barre est indéterminée : le serveur ne dit pas à quelle étape il en est, on ne l'invente pas.
 */
export function WriteProgress({ label, steps }: { label: string; steps: string[] }) {
  const status = useFormStatus(), lock = useContext(LockContext);
  const pending = status.pending || lock.pending;
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!pending) return;
    const from = Date.now();
    setSeconds(0);
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 1000);
    return () => clearInterval(t);
  }, [pending]);
  useEffect(() => { if (!pending) return; announce(label); return () => announce(""); }, [pending, label]);
  if (!pending) return null;
  return (
    <div className="write-progress" data-testid="progression-ecriture">
      <div className="write-bar" role="progressbar" aria-label={label}><span /></div>
      <p className="write-label"><strong>{label}</strong><span className="mono" aria-hidden="true">{seconds} s</span></p>
      <ol>{steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="help">La réponse s'affiche ici.</p>
    </div>
  );
}
