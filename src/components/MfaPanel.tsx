"use client";
import { useActionState, useRef, useState } from "react";
import { confirmMfaEnrollmentAction, disableMfaAction, regenerateRecoveryCodesAction, startMfaEnrollmentAction, type MfaState } from "@/app/actions/mfa";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { ReauthPasswordField, type ReauthKind } from "@/components/GoogleUi";
import { SecondFactorField } from "@/components/PasskeyUi";
import { PendingFields } from "@/components/pending";

const Err = ({ state }: { state: MfaState }) => state.error ? <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">{state.error}</p></div></div> : null;

/** Codes de secours : affichés une seule fois, avec copie et téléchargement. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 3000); } catch { setCopied(false); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([`Codes de secours NuitSignal\nChaque code ne sert qu'une fois.\n\n${text}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "nuitsignal-codes-de-secours.txt"; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return (
    <div data-testid="mfa-codes" style={{ marginTop: 16 }}>
      <div className="banner banner-attention" role="status"><Icon name="alert" /><div>
        <p className="banner-title">Conservez ces 10 codes de secours maintenant</p>
        <p className="muted" style={{ margin: 0 }}>Ils ne seront plus jamais affichés. Chaque code ne sert qu'une fois et remplace le code de votre application si vous perdez votre téléphone.</p>
      </div></div>
      <ul className="mfa-codes" style={{ marginTop: 12 }}>{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="mfa-actions">
        <button type="button" className="btn" onClick={copy} style={{ minHeight: 44 }}><Icon name={copied ? "check" : "doc"} />{copied ? "Copiés" : "Copier les codes"}</button>
        <button type="button" className="btn" onClick={download} style={{ minHeight: 44 }}><Icon name="doc" />Télécharger (.txt)</button>
        <button type="button" className="btn btn-primary" onClick={onDone} style={{ minHeight: 44 }}><Icon name="check" />J'ai conservé mes codes</button>
      </div>
    </div>
  );
}

/** Mot de passe + second facteur : exigés à chaque désactivation et à chaque régénération des codes. */
function ProofFields({ prefix, passkeys, reauth }: { prefix: string; passkeys: boolean; reauth: ReauthKind }) {
  return (
    <>
      <ReauthPasswordField id={`${prefix}-password`} kind={reauth} />
      <div style={{ marginTop: 12 }}>
        <SecondFactorField prefix={prefix} inputId={`${prefix}-code`} mode="always" passkeys={passkeys} help={`Code à 6 chiffres de votre application, ou un code de secours. Si votre dernier code vient d'être utilisé, attendez le suivant (30 secondes).${passkeys ? " Vous pouvez aussi vérifier une passkey." : ""}`} />
      </div>
    </>
  );
}

export function MfaPanel({ enabled, recoveryLeft, demo, passkeys = false, protectedByPasskey = false, reauth = { mode: "password" }, enrollReauth = reauth }: { /** Comment confirmer son identité (mot de passe, second facteur ou Google selon le compte). */ reauth?: ReauthKind; /** Idem pour l'activation (aucun second facteur n'existe encore, ou une preuve récente est exigée). */ enrollReauth?: ReauthKind; enabled: boolean; recoveryLeft: number; demo: boolean; /** Des passkeys utilisables ici peuvent remplacer le code. */ passkeys?: boolean; /** Le compte est déjà protégé par au moins une passkey (sans application d'authentification). */ protectedByPasskey?: boolean }) {
  const [start, startAction] = useActionState<MfaState, FormData>(startMfaEnrollmentAction, {});
  const [confirm, confirmAction] = useActionState<MfaState, FormData>(confirmMfaEnrollmentAction, {});
  const [disable, disableAction] = useActionState<MfaState, FormData>(disableMfaAction, {});
  const [regen, regenAction] = useActionState<MfaState, FormData>(regenerateRecoveryCodesAction, {});
  // l'activation en cours peut être abandonnée ; les codes affichés restent jusqu'à ce que la personne confirme les avoir conservés
  const [abandoned, setAbandoned] = useState<MfaState | null>(null), [seen, setSeen] = useState<string[] | null>(null);
  const enroll = start.enroll && abandoned !== start ? start.enroll : null;
  const codes = (confirm.codes ?? regen.codes);
  const showCodes = codes && seen !== codes ? codes : null;
  const section = useRef<HTMLDivElement>(null);
  const regenBlock = (
          <details style={{ marginTop: 16 }}>
            <summary className="btn" style={{ minHeight: 44 }}>Régénérer les codes de secours</summary>
            <form action={regenAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
              <PendingFields>
                <p className="muted" style={{ margin: 0 }}>Les anciens codes, utilisés ou non, cesseront de fonctionner.</p>
                <ProofFields prefix="regen" passkeys={passkeys} reauth={reauth} />
                <Err state={regen} />
                <div><Submit icon="undo" pendingLabel="Génération…">Générer de nouveaux codes</Submit></div>
              </PendingFields>
            </form>
          </details>
  );

  if (demo) return <div className="banner banner-tech" role="note" data-testid="mfa-demo"><Icon name="shield" /><div><p className="banner-title">Double authentification indisponible</p><p className="banner-body">Le compte de démonstration est partagé : il n'a jamais de double authentification.</p></div></div>;

  return (
    <div ref={section} data-testid="mfa-panel">
      {showCodes && <RecoveryCodes codes={showCodes} onDone={() => setSeen(showCodes)} />}
      {!enabled && !showCodes && !enroll && (
        <form action={startAction}>
          <p className="section-note">Protégez votre espace avec un code à 6 chiffres, renouvelé toutes les 30 secondes par une application d'authentification (Google Authenticator, Microsoft Authenticator, 1Password, Aegis, FreeOTP…). Aucun numéro de téléphone n'est demandé. Dix codes de secours vous seront remis pour le cas où vous perdriez votre téléphone.</p>
          <PendingFields><Submit icon="shield" pendingLabel="Préparation…">Activer la double authentification</Submit></PendingFields>
          <Err state={start} />
        </form>
      )}
      {!enabled && enroll && (
        <div data-testid="mfa-enroll">
          <p className="section-note"><strong>1.</strong> Scannez ce QR code avec votre application d'authentification, ou saisissez la clé à la main. <strong>2.</strong> Confirmez votre identité (mot de passe) et saisissez le code à 6 chiffres qu'elle affiche.</p>
          <div className="mfa-enroll">
            <div className="mfa-qr" role="img" aria-label="QR code à scanner avec votre application d'authentification" data-testid="mfa-qr" dangerouslySetInnerHTML={{ __html: enroll.svg }} />
            <div className="stack" style={{ ["--gap" as any]: "8px" }}>
              <p className="muted" style={{ margin: 0 }}>Clé pour la saisie manuelle (type : basé sur le temps)</p>
              <p className="mfa-secret" data-testid="mfa-secret">{enroll.secret}</p>
            </div>
          </div>
          <form action={confirmAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 16, maxWidth: 360 }} noValidate>
            <PendingFields>
              <ReauthPasswordField id="mfa-confirm-password" kind={enrollReauth} />
              <div className="field">
                <label htmlFor="mfa-confirm-code">Code à 6 chiffres</label>
                <input id="mfa-confirm-code" name="mfaCode" type="text" inputMode="numeric" pattern="[0-9 ]*" autoComplete="one-time-code" maxLength={7} required className="mfa-code-input" />
              </div>
              <Err state={confirm} />
              <div className="mfa-actions" style={{ marginTop: 0 }}>
                <Submit icon="check" pendingLabel="Vérification…">Confirmer et activer</Submit>
                <button type="button" className="btn btn-ghost" style={{ minHeight: 44 }} onClick={() => setAbandoned(start)}>Annuler</button>
              </div>
            </PendingFields>
          </form>
        </div>
      )}
      {!enabled && protectedByPasskey && !showCodes && (
        <div data-testid="mfa-passkey-only" style={{ marginTop: 16 }}>
          <p className="muted" style={{ margin: 0 }} data-testid="mfa-recovery-left">Votre compte est protégé par vos passkeys. {recoveryLeft} code{recoveryLeft > 1 ? "s" : ""} de secours restant{recoveryLeft > 1 ? "s" : ""}.</p>
          {regen.ok && !showCodes && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{regen.ok}</p></div></div>}
          {regenBlock}
        </div>
      )}
      {enabled && (
        <div data-testid="mfa-active">
          <div className="banner banner-sain" role="status"><Icon name="check" /><div>
            <p className="banner-title">Double authentification activée</p>
            <p className="muted" style={{ margin: 0 }} data-testid="mfa-recovery-left">{recoveryLeft} code{recoveryLeft > 1 ? "s" : ""} de secours restant{recoveryLeft > 1 ? "s" : ""}.{recoveryLeft <= 2 ? " Pensez à en générer de nouveaux." : ""}</p>
          </div></div>
          {disable.ok && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{disable.ok}</p></div></div>}
          {regen.ok && !showCodes && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{regen.ok}</p></div></div>}
          {regenBlock}
          <details style={{ marginTop: 12 }}>
            <summary className="btn btn-danger" style={{ minHeight: 44 }}>Désactiver la double authentification</summary>
            <form action={disableAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
              <PendingFields>
                <p className="muted" style={{ margin: 0 }}>Votre compte ne sera plus protégé que par son mot de passe. Un e-mail d'alerte vous sera envoyé.</p>
                <ProofFields prefix="disable" passkeys={passkeys} reauth={reauth} />
                <Err state={disable} />
                <div><Submit className="btn btn-danger" icon="cross" pendingLabel="Désactivation…">Désactiver</Submit></div>
              </PendingFields>
            </form>
          </details>
        </div>
      )}
    </div>
  );
}
