"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { passkeyLoginAction, passkeyLoginOptionsAction, passkeyProofOptionsAction, passkeyProofVerifyAction, passkeySecondFactorOptionsAction, passkeySecondFactorVerifyAction } from "@/app/actions/passkeys";
import { Icon } from "@/components/Icon";
import { askPasskey, useWebAuthnSupport } from "@/components/passkey-client";

const NETWORK = "Impossible de joindre le serveur. Réessayez.";
const rememberChecked = () => (document.getElementById("remember") as HTMLInputElement | null)?.checked ?? false;
const Err = ({ text }: { text: string | null }) => text ? <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">{text}</p></div></div> : null;

/** « Se connecter avec une passkey » : connexion sans mot de passe (la passkey prouve la présence et l'identité de la personne : pas de second facteur à donner). */
export function PasskeyLoginButton() {
  const supported = useWebAuthnSupport();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [deletion, setDeletion] = useState<string | null>(null);
  if (!supported) return null;
  async function run(cancelDeletion: boolean) {
    setBusy(true); setError(null);
    try {
      const o = await passkeyLoginOptionsAction();
      if ("error" in o) { setError(o.error); setBusy(false); return; }
      const a = await askPasskey(o.options);
      if ("error" in a) { setError(a.error); setBusy(false); return; }
      const r = await passkeyLoginAction({ challengeId: o.challengeId, response: a.response, remember: rememberChecked(), cancelDeletion });
      if (r.ok) { window.location.assign(r.redirectTo); return; } // reste « occupé » jusqu'au changement de page
      if (r.deletionPending) setDeletion(r.deletionPending); else setError(r.error);
    } catch { setError(NETWORK); }
    setBusy(false);
  }
  return (
    <div data-testid="passkey-login">
      <div className="auth-or" aria-hidden="true">ou</div>
      {deletion && (
        <div className="banner banner-attention" role="alert" data-testid="passkey-annule-suppression" style={{ marginBottom: 12 }}><Icon name="alert" /><div>
          <p className="banner-title">Votre compte est en cours de suppression</p>
          <p className="muted" style={{ margin: 0 }}>Il sera supprimé définitivement le {deletion}. Vous connecter annule cette suppression. Pour la confirmer, quittez cette page.</p>
        </div></div>
      )}
      <button type="button" className="btn" style={{ width: "100%", minHeight: 48 }} disabled={busy} onClick={() => run(!!deletion)}>
        <Icon name="key" />{busy ? "Vérification…" : deletion ? "Me connecter avec ma passkey et annuler la suppression" : "Se connecter avec une passkey"}
      </button>
      <Err text={error} />
    </div>
  );
}

/** Second temps de la connexion par mot de passe : « Utiliser ma passkey ». */
export function PasskeySecondFactorButton({ onExpired }: { onExpired: () => void }) {
  const supported = useWebAuthnSupport();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  if (!supported) return <p className="muted" style={{ margin: 0 }} data-testid="passkey-non-supportee">Ce navigateur ne sait pas utiliser les passkeys.</p>;
  async function run() {
    setBusy(true); setError(null);
    try {
      const o = await passkeySecondFactorOptionsAction();
      if ("error" in o) { if ("expired" in o && o.expired) onExpired(); setError(o.error); setBusy(false); return; }
      const a = await askPasskey(o.options);
      if ("error" in a) { setError(a.error); setBusy(false); return; }
      const r = await passkeySecondFactorVerifyAction({ challengeId: o.challengeId, response: a.response, remember: rememberChecked() });
      if (r.ok) { window.location.assign(r.redirectTo); return; }
      if (r.expired) onExpired();
      setError(r.error);
    } catch { setError(NETWORK); }
    setBusy(false);
  }
  return (
    <div>
      <button type="button" className="btn btn-primary" style={{ width: "100%", minHeight: 48 }} disabled={busy} onClick={run} data-testid="passkey-second-facteur">
        <Icon name="key" />{busy ? "Vérification…" : "Utiliser ma passkey"}
      </button>
      <Err text={error} />
    </div>
  );
}

/**
 * « Vérifier avec ma passkey » dans un formulaire d'action sensible : la passkey tient lieu de code (preuve de deux minutes, à usage unique pour les actions « à chaque fois »).
 * `refresh` : recharge la page après la vérification (les écrans qui calculent « code facultatif » côté serveur).
 */
export function PasskeyProofButton({ onVerified, refresh }: { onVerified?: () => void; refresh?: boolean }) {
  const supported = useWebAuthnSupport();
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [done, setDone] = useState(false);
  if (!supported) return null;
  async function run() {
    setBusy(true); setError(null);
    try {
      const o = await passkeyProofOptionsAction();
      if ("error" in o) { setError(o.error); setBusy(false); return; }
      const a = await askPasskey(o.options);
      if ("error" in a) { setError(a.error); setBusy(false); return; }
      const r = await passkeyProofVerifyAction({ challengeId: o.challengeId, response: a.response });
      if (!r.ok) { setError(r.error); setBusy(false); return; }
      setDone(true); onVerified?.();
      if (refresh) router.refresh();
    } catch { setError(NETWORK); }
    setBusy(false);
  }
  return (
    <div style={{ marginTop: 8 }} data-testid="passkey-proof">
      {done
        ? <p className="banner-title" role="status" style={{ margin: 0 }}><Icon name="check" /> Passkey vérifiée. Validez maintenant le formulaire.</p>
        : <button type="button" className="btn" style={{ minHeight: 44 }} disabled={busy} onClick={run}><Icon name="key" />{busy ? "Vérification…" : "Vérifier avec ma passkey"}</button>}
      <Err text={error} />
    </div>
  );
}

/**
 * Champ du second facteur d'une action sensible. `needed` : code exigé ; `fresh` : facultatif (vérifié il y a peu) ; `always` : exigé à chaque fois.
 * Avec des passkeys utilisables, un bouton permet de vérifier une passkey à la place du code.
 */
export function SecondFactorField({ prefix, mode, passkeys, disabled, help, inputId }: { prefix: string; mode: "needed" | "fresh" | "always"; passkeys: boolean; disabled?: boolean; help?: string; inputId?: string }) {
  const id = inputId ?? `${prefix}-mfa`;
  const [verified, setVerified] = useState(false);
  const required = mode !== "fresh" && !(passkeys && verified);
  return (
    <div className="field" style={{ marginTop: 12 }}>
      <label htmlFor={id}>Code de vérification{mode === "fresh" ? " (facultatif pour l'instant)" : ""}</label>
      <input id={id} name="mfaCode" type="text" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={14} required={required} disabled={disabled} aria-describedby={`${id}-help`} />
      <span className="help" id={`${id}-help`}>{help ?? (mode === "fresh" ? "Vous venez de vérifier votre second facteur ; le code sera redemandé au-delà de 10 minutes." : `Code à 6 chiffres de votre application d'authentification, ou un code de secours.${passkeys ? " Vous pouvez aussi vérifier une passkey." : ""}`)}</span>
      {passkeys && mode !== "fresh" && <PasskeyProofButton onVerified={() => setVerified(true)} refresh={mode === "needed"} />}
    </div>
  );
}
