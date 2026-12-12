"use client";
import { useActionState } from "react";
import { startGoogleLinkAction, unlinkGoogleAction, type IdentityState } from "@/app/actions/identities";
import { Submit } from "@/components/forms";
import { GoogleLogo, GoogleReauthLink } from "@/components/GoogleBits";
import { Icon } from "@/components/Icon";
import { SecondFactorField } from "@/components/PasskeyUi";
import { PendingFields } from "@/components/pending";

/** Façon de confirmer son identité pour un compte : décidée par le serveur (page Sécurité). */
export type ReauthKind =
  | { mode: "password" }
  | { mode: "second-factor" }
  | { mode: "google"; fresh: boolean; available: boolean };

/** Champ « mot de passe » d'un formulaire sensible : selon le compte, le mot de passe, rien (le second facteur suffit) ou une confirmation Google. */
export function ReauthPasswordField({ id, kind, name = "password", disabled, help, label = "Votre mot de passe" }: { id: string; kind: ReauthKind; name?: string; disabled?: boolean; help?: string; label?: string }) {
  if (kind.mode === "second-factor") return null;
  if (kind.mode === "password") return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} type="password" autoComplete="current-password" required disabled={disabled} aria-describedby={help ? `${id}-help` : undefined} />
      {help && <span className="help" id={`${id}-help`}>{help}</span>}
    </div>
  );
  return (
    <div className="field" data-testid="reauth-google">
      <p style={{ margin: 0, fontWeight: 600 }}>Confirmation de votre identité</p>
      {kind.fresh
        ? <p className="muted" style={{ margin: 0 }} data-testid="reauth-google-ok"><Icon name="check" /> Identité confirmée avec Google il y a moins de 5 minutes.</p>
        : kind.available
          ? <><p className="muted" style={{ margin: 0 }}>Votre compte n'a pas de mot de passe : confirmez votre identité avec Google (il redemandera la connexion), puis revenez valider.</p><div><GoogleReauthLink /></div></>
          : <p className="muted" style={{ margin: 0 }}>Votre compte n'a pas de mot de passe et Google n'est pas disponible sur cette adresse. Définissez un mot de passe avec le lien « Mot de passe oublié » de la page de connexion.</p>}
    </div>
  );
}

const Alert = ({ text }: { text?: string | null }) => text ? <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">{text}</p></div></div> : null;

export type GoogleIdentityView = { email: string; linked: string; lastLogin: string | null };

/** Sécurité › Connexion avec Google : état, liaison (confirmation d'identité exigée) et déliaison (refusée si c'est le dernier moyen de connexion). */
export function GoogleIdentityPanel({ identity, available, canUnlink, unlinkReason, kind, mfaMode, passkeys, demo, notice }: {
  identity: GoogleIdentityView | null; available: boolean; canUnlink: boolean; unlinkReason?: string; kind: ReauthKind; mfaMode: "off" | "fresh" | "needed"; passkeys: boolean; demo: boolean; notice?: { tone: "error" | "ok"; text: string } | null;
}) {
  const [link, linkAction] = useActionState<IdentityState, FormData>(startGoogleLinkAction, {});
  const [unlink, unlinkAction] = useActionState<IdentityState, FormData>(unlinkGoogleAction, {});
  if (demo) return <div className="banner banner-tech" role="note" data-testid="google-demo"><Icon name="shield" /><div><p className="banner-title">Connexion avec Google indisponible</p><p className="banner-body">Le compte de démonstration est partagé : il ne se lie jamais à Google.</p></div></div>;
  const noticeBlock = notice ? <div className={`banner ${notice.tone === "ok" ? "banner-sain" : "banner-attention"}`} role={notice.tone === "ok" ? "status" : "alert"} style={{ marginBottom: 12 }} data-testid="google-notice"><Icon name={notice.tone === "ok" ? "check" : "alert"} /><div><p className="banner-title">{notice.text}</p></div></div> : null;
  const second = mfaMode === "off" ? null : <SecondFactorField prefix="google" mode={mfaMode} passkeys={passkeys} />;
  return (
    <div data-testid="google-panel">
      {noticeBlock}
      <p className="section-note">Le bouton « Continuer avec Google » ouvre votre espace avec votre compte Google, sans mot de passe. Nous ne retenons que l'identifiant Google et l'adresse e-mail associée, et jamais l'accès à vos données Google. Aucun compte n'est jamais relié sur la seule adresse e-mail : c'est vous qui liez Google ici, une fois connecté(e).</p>
      {identity ? (
        <>
          <div className="banner banner-sain" role="status" data-testid="google-lie"><Icon name="check" /><div>
            <p className="banner-title">Compte Google lié : <span data-testid="google-email">{identity.email}</span></p>
            <p className="muted" style={{ margin: 0 }}>Lié le {identity.linked}{identity.lastLogin ? ` · dernière connexion le ${identity.lastLogin}` : ""}.</p>
          </div></div>
          {unlink.ok && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{unlink.ok}</p></div></div>}
          {canUnlink ? (
            <details style={{ marginTop: 12 }}>
              <summary className="btn btn-danger" style={{ minHeight: 44 }}>Délier Google</summary>
              <form action={unlinkAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
                <PendingFields>
                  <p className="muted" style={{ margin: 0 }}>Le bouton « Continuer avec Google » ne rouvrira plus cet espace. Un e-mail d'alerte vous sera envoyé.</p>
                  <ReauthPasswordField id="google-unlink-password" kind={kind} />
                  {second}
                  <Alert text={unlink.error} />
                  <div><Submit className="btn btn-danger" icon="cross" pendingLabel="Déliaison…">Délier mon compte Google</Submit></div>
                </PendingFields>
              </form>
            </details>
          ) : <p className="muted" style={{ marginTop: 12 }} data-testid="google-dernier-moyen">{unlinkReason}</p>}
        </>
      ) : !available ? (
        <div className="banner banner-tech" role="note" data-testid="google-indisponible"><Icon name="info" /><div><p className="banner-title">Google indisponible sur cette adresse</p><p className="banner-body">La connexion avec Google n'est proposée que sur l'adresse officielle de NuitSignal, une fois configurée par l'exploitant.</p></div></div>
      ) : (
        <>
          <p className="muted" data-testid="google-aucun">Aucun compte Google lié.</p>
          <details style={{ marginTop: 12 }}>
            <summary className="btn btn-primary" style={{ minHeight: 44 }}><GoogleLogo />Lier mon compte Google</summary>
            <form action={linkAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
              <PendingFields>
                <ReauthPasswordField id="google-link-password" kind={kind} help="Redemandé pour lier un compte : une session laissée ouverte ne suffit pas." />
                {second}
                <Alert text={link.error} />
                <div><Submit icon="check" pendingLabel="Ouverture de Google…">Continuer vers Google</Submit></div>
              </PendingFields>
            </form>
          </details>
        </>
      )}
    </div>
  );
}
