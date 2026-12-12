"use client";
import Link from "next/link";
import { useActionState } from "react";
import type { AuthState } from "@/app/actions/auth";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { GoogleSignInButton } from "@/components/GoogleBits";
import { PasskeyLoginButton } from "@/components/PasskeyUi";
import { PendingFields } from "@/components/pending";

export function AuthForm({ mode, action, expired, idleMinutes, reset, confirmation, rememberDays, deletion, mfaExpired, passkeys, google, googleNotice, googleDeletionDate }: { google?: boolean; /** Résultat du retour de Google (code court de l'adresse, message déjà choisi côté serveur). */ googleNotice?: { tone: "error" | "ok"; text: string } | null; /** Compte en délai de grâce de suppression : date de purge (la personne confirme que se connecter annule la suppression). */ googleDeletionDate?: string; passkeys?: boolean; deletion?: boolean; mfaExpired?: boolean; mode: "login" | "signup"; action: (s: AuthState, fd: FormData) => Promise<AuthState>; expired?: boolean; idleMinutes?: number; reset?: boolean; confirmation?: boolean; rememberDays?: number }) {
  const [state, formAction] = useActionState(action, {});
  const signup = mode === "signup";
  if (signup && state.ok) return (
    <div className="card">
      <h2>Vérifiez votre boîte e-mail</h2>
      <div className="banner banner-sain" role="status" style={{ margin: "12px 0 16px" }}><Icon name="check" /><div><p className="banner-title">{state.ok}</p><p className="muted" style={{ margin: "8px 0 0" }}>Rien reçu ? Regardez dans vos courriers indésirables.</p></div></div>
      <Link className="btn" href="/connexion" style={{ width: "100%", minHeight: 48 }}>Retour à la connexion</Link>
    </div>
  );
  return (
    <div className="card">
      <h2>{signup ? "Créer votre espace" : "Se connecter"}</h2>
      <p className="muted" style={{ margin: "0 0 18px" }}>{signup ? (confirmation ? "Un e-mail de confirmation vous sera envoyé. Deux logements de démonstration sont installés pour découvrir l'agence." : "Deux logements de démonstration sont installés pour découvrir l'agence. Vous ajouterez les vôtres ensuite.") : "Retrouvez vos opportunités et vos décisions."}</p>
      {expired && <div className="banner banner-attention" role="status" style={{ marginBottom: 16 }}><Icon name="alert" /><div><p className="banner-title">Session expirée</p><p className="muted" style={{ margin: 0 }}>Vous avez été déconnecté(e) après {idleMinutes ?? 15} minutes d'inactivité.</p></div></div>}
      {mfaExpired && <div className="banner banner-attention" role="status" style={{ marginBottom: 16 }} data-testid="mfa-expiree"><Icon name="alert" /><div><p className="banner-title">Vérification expirée</p><p className="muted" style={{ margin: 0 }}>Le second facteur n'a pas été donné à temps. Reconnectez-vous pour réessayer.</p></div></div>}
      {googleNotice && <div className={`banner ${googleNotice.tone === "ok" ? "banner-sain" : "banner-attention"}`} role={googleNotice.tone === "ok" ? "status" : "alert"} style={{ marginBottom: 16 }} data-testid="google-message"><Icon name={googleNotice.tone === "ok" ? "check" : "alert"} /><div><p className="banner-title">{googleNotice.text}</p></div></div>}
      {googleDeletionDate && <div className="banner banner-attention" role="alert" style={{ marginBottom: 16 }} data-testid="google-annule-suppression"><Icon name="alert" /><div><p className="banner-title">Votre compte est en cours de suppression</p><p className="muted" style={{ margin: 0 }}>Il sera supprimé définitivement le {googleDeletionDate}. Vous connecter annule cette suppression. Pour la confirmer, utilisez le bouton ci-dessous ; sinon, quittez cette page.</p></div></div>}
      {reset && <div className="banner banner-sain" role="status" style={{ marginBottom: 16 }}><Icon name="check" /><div><p className="banner-title">Mot de passe modifié</p><p className="muted" style={{ margin: 0 }}>Connectez-vous avec votre nouveau mot de passe.</p></div></div>}
      {deletion && <div className="banner banner-tech" role="status" style={{ marginBottom: 16 }} data-testid="suppression-demandee"><Icon name="info" /><div><p className="banner-title">Suppression demandée</p><p className="muted" style={{ margin: 0 }}>Vous êtes déconnecté(e) et un e-mail de confirmation vous a été envoyé. Votre compte sera supprimé définitivement dans 30 jours. Se reconnecter ici annule la suppression ; ne vous connectez pas si vous voulez qu'elle aille à son terme.</p></div></div>}
      <form action={formAction} className="stack" style={{ ["--gap" as any]: "16px" }} noValidate>
        <PendingFields>
        {signup && (
          <div className="field"><label htmlFor="name">Votre nom</label><input id="name" name="name" type="text" autoComplete="name" required defaultValue={state.values?.name} /></div>
        )}
        <div className="field"><label htmlFor="email">Adresse e-mail</label><input id="email" name="email" type="email" autoComplete="email" required defaultValue={state.values?.email} /></div>
        <div className="field">
          <label htmlFor="password">Mot de passe</label>
          <input id="password" name="password" type="password" autoComplete={signup ? "new-password" : "current-password"} required minLength={signup ? 10 : undefined} aria-describedby={signup ? "pw-help" : undefined} />
          {signup && <span className="help" id="pw-help">Au moins 10 caractères.</span>}
          {!signup && <span className="help"><Link href="/mot-de-passe-oublie" style={{ display: "inline-block", padding: "10px 0" }}>Mot de passe oublié ?</Link></span>}
        </div>
        {!signup && !!rememberDays && (
          <div className="remember">
            <input id="remember" name="remember" type="checkbox" aria-describedby="remember-help" />
            <label htmlFor="remember">Rester connecté sur cet appareil</label>
            <span className="help" id="remember-help">Pendant {rememberDays} jour{rememberDays > 1 ? "s" : ""}, sans ressaisir votre mot de passe, sauf pour modifier une clé API ou gérer l'équipe. À réserver à vos appareils personnels.</span>
          </div>
        )}
        {state.deletionPending && (
          <div className="banner banner-attention" role="alert" data-testid="connexion-annule-suppression"><Icon name="alert" /><div>
            <p className="banner-title">Votre compte est en cours de suppression</p>
            <p className="muted" style={{ margin: 0 }}>Il sera supprimé définitivement le {state.deletionPending}. Vous connecter annule cette suppression. Pour la confirmer, saisissez de nouveau votre mot de passe et validez ; sinon, quittez cette page.</p>
            <input type="hidden" name="cancel_deletion" value="1" />
          </div></div>
        )}
        {state.error && <div className="banner banner-attention" role="alert"><Icon name="alert" /><div><p className="banner-title">{state.error}</p></div></div>}
        <Submit style={{ width: "100%", minHeight: 48 }} pendingLabel={signup ? (confirmation ? "Envoi…" : "Installation de la démonstration…") : "Connexion…"}>{signup ? "Créer mon espace" : state.deletionPending ? "Me connecter et annuler la suppression" : "Se connecter"}</Submit>
        </PendingFields>
      </form>
      {google && <GoogleSignInButton cancelDeletion={!!googleDeletionDate} label={googleDeletionDate ? "Continuer avec Google et annuler la suppression" : "Continuer avec Google"} />}
      {!signup && passkeys && <PasskeyLoginButton />}
      <p className="muted" style={{ margin: "16px 0 0" }}>
        {signup ? <>Déjà un compte ? <Link href="/connexion">Se connecter</Link></> : <>Pas encore de compte ? <Link href="/inscription">Créer mon espace</Link></>}
      </p>
    </div>
  );
}
