"use client";
import Link from "next/link";
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { verifyMfaLoginAction, type MfaLoginState } from "@/app/actions/auth";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { PasskeySecondFactorButton } from "@/components/PasskeyUi";
import { PendingFields } from "@/components/pending";

/** Second temps de la connexion : code à 6 chiffres de l'application, ou code de secours. */
export function MfaLoginForm({ minutes, rememberDays, rememberChecked, totp, passkeys, passkeysUnavailable }: { minutes: number; rememberDays: number; rememberChecked: boolean; /** Application d'authentification active. */ totp: boolean; /** Passkeys du compte utilisables depuis cette adresse. */ passkeys: boolean; /** Le compte a des passkeys, mais cette adresse ne les accepte pas. */ passkeysUnavailable: boolean }) {
  const [state, formAction] = useActionState<MfaLoginState, FormData>(verifyMfaLoginAction, {});
  // sans application d'authentification, seuls la passkey et les codes de secours se présentent
  const [recoveryChoice, setRecovery] = useState(false);
  const recovery = !totp || recoveryChoice;
  const router = useRouter();
  return (
    <div className="card" data-testid="mfa-login">
      <h2>Vérification en deux étapes</h2>
      <p className="muted" style={{ margin: "0 0 18px" }}>
        {passkeys
          ? (recovery ? "Utilisez votre passkey, ou saisissez l'un de vos codes de secours (chaque code ne sert qu'une fois)." : "Utilisez votre passkey, ou saisissez le code à 6 chiffres de votre application d'authentification.")
          : recovery
            ? "Saisissez l'un de vos codes de secours. Chaque code ne sert qu'une fois."
            : "Ouvrez votre application d'authentification et saisissez le code à 6 chiffres affiché pour NuitSignal."}
      </p>
      {passkeysUnavailable && <div className="banner banner-tech" role="note" style={{ marginBottom: 16 }} data-testid="passkeys-indisponibles"><Icon name="info" /><div><p className="muted" style={{ margin: 0 }}>Les passkeys de votre compte ne sont pas utilisables depuis cette adresse.{totp ? "" : " Saisissez un code de secours."}</p></div></div>}
      {passkeys && <div style={{ margin: "0 0 18px" }}><PasskeySecondFactorButton onExpired={() => router.replace("/connexion?verification=expiree")} /></div>}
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
              <span className="help" id="remember-help">Pendant {rememberDays} jour{rememberDays > 1 ? "s" : ""}, sans ressaisir mot de passe ni code, sauf pour modifier une clé API, gérer l'équipe, exporter ou supprimer votre compte. À réserver à vos appareils personnels.</span>
            </div>
          )}
          {state.error && <div className="banner banner-attention" role="alert"><Icon name="alert" /><div><p className="banner-title">{state.error}</p></div></div>}
          <Submit style={{ width: "100%", minHeight: 48 }} pendingLabel="Vérification…">Vérifier</Submit>
        </PendingFields>
      </form>
      {totp && <p className="muted" style={{ margin: "16px 0 0" }}>
        <button type="button" className="btn btn-ghost" style={{ minHeight: 44 }} onClick={() => setRecovery(!recoveryChoice)}>{recovery ? "Utiliser le code de mon application" : "Utiliser un code de secours"}</button>
      </p>}
      <p className="muted" style={{ margin: "8px 0 0" }}><Link href="/connexion">Retour à la connexion</Link></p>
    </div>
  );
}
