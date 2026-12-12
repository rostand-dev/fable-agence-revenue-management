"use client";
import Link from "next/link";
import { useActionState, useState } from "react";
import { verifyMfaLoginAction, type MfaLoginState } from "@/app/actions/auth";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { PendingFields } from "@/components/pending";

/** Second temps de la connexion : code à 6 chiffres de l'application, ou code de secours. */
export function MfaLoginForm({ minutes, rememberDays, rememberChecked }: { minutes: number; rememberDays: number; rememberChecked: boolean }) {
  const [state, formAction] = useActionState<MfaLoginState, FormData>(verifyMfaLoginAction, {});
  const [recovery, setRecovery] = useState(false);
  return (
    <div className="card" data-testid="mfa-login">
      <h2>Vérification en deux étapes</h2>
      <p className="muted" style={{ margin: "0 0 18px" }}>
        {recovery
          ? "Saisissez l'un de vos codes de secours. Chaque code ne sert qu'une fois."
          : "Ouvrez votre application d'authentification et saisissez le code à 6 chiffres affiché pour NuitSignal."}
      </p>
      <form action={formAction} className="stack" style={{ ["--gap" as any]: "16px" }} noValidate>
        <PendingFields>
          <div className="field">
            <label htmlFor="mfa-code">{recovery ? "Code de secours" : "Code à 6 chiffres"}</label>
            {recovery
              ? <input key="recovery" id="mfa-code" name="code" type="text" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={14} required aria-describedby="mfa-help" />
              : <input key="totp" id="mfa-code" name="code" type="text" inputMode="numeric" pattern="[0-9 ]*" autoComplete="one-time-code" maxLength={7} required autoFocus aria-describedby="mfa-help" className="mfa-code-input" />}
            <span className="help" id="mfa-help">{recovery ? "Format : XXXXX-XXXXX." : `Vous avez ${minutes} minutes pour terminer la connexion.`}</span>
          </div>
          {!!rememberDays && (
            <div className="remember">
              <input id="remember" name="remember" type="checkbox" defaultChecked={rememberChecked} aria-describedby="remember-help" />
              <label htmlFor="remember">Rester connecté sur cet appareil</label>
              <span className="help" id="remember-help">Pendant {rememberDays} jour{rememberDays > 1 ? "s" : ""}, sans ressaisir mot de passe ni code, sauf pour modifier une clé API, exporter ou supprimer votre compte. À réserver à vos appareils personnels.</span>
            </div>
          )}
          {state.error && <div className="banner banner-attention" role="alert"><Icon name="alert" /><div><p className="banner-title">{state.error}</p></div></div>}
          <Submit style={{ width: "100%", minHeight: 48 }} pendingLabel="Vérification…">Vérifier</Submit>
        </PendingFields>
      </form>
      <p className="muted" style={{ margin: "16px 0 0" }}>
        <button type="button" className="btn btn-ghost" style={{ minHeight: 44 }} onClick={() => setRecovery((r) => !r)}>{recovery ? "Utiliser le code de mon application" : "Utiliser un code de secours"}</button>
      </p>
      <p className="muted" style={{ margin: "8px 0 0" }}><Link href="/connexion">Retour à la connexion</Link></p>
    </div>
  );
}
