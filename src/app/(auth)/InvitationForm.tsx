"use client";
import Link from "next/link";
import { useActionState } from "react";
import { acceptInvitationAction, type InvitationState } from "@/app/actions/invitation";
import { Submit } from "@/components/forms";
import { GoogleInvitationButton } from "@/components/GoogleBits";
import { Icon } from "@/components/Icon";
import { PendingFields } from "@/components/pending";

export type InvitationSummary = { email: string; roleLabel: string; roleSummary: string; tenantName: string; inviterName: string | null; expires: string; mfaRequired: boolean };

const Alert = ({ children, testid }: { children: React.ReactNode; testid?: string }) => <div className="banner banner-attention" role="alert" data-testid={testid}><Icon name="alert" /><div><p className="banner-title">{children}</p></div></div>;

/** Résumé de l'invitation : tout vient du serveur (adresse, espace, rôle) ; rien n'est modifiable ici. */
export function InvitationSummaryBlock({ s }: { s: InvitationSummary }) {
  return (
    <dl className="invite-recap" data-testid="invitation-resume">
      <div><dt>Espace</dt><dd>{s.tenantName}</dd></div>
      <div><dt>Rôle</dt><dd>{s.roleLabel}</dd></div>
      <div><dt>Adresse e-mail</dt><dd>{s.email}</dd></div>
      {s.inviterName && <div><dt>Invité par</dt><dd>{s.inviterName}</dd></div>}
    </dl>
  );
}

export function InvitationForm({ token, summary, google, notice }: { token: string; summary: InvitationSummary; google: boolean; notice?: { tone: "error" | "ok"; text: string } | null }) {
  const [state, formAction] = useActionState<InvitationState, FormData>(acceptInvitationAction, {});
  if (state.invalidLink) return <InvalidInvitation message={state.error} />;
  if (state.accountExists) return <AccountExists />;
  return (
    <div className="card" data-testid="invitation">
      <h2>Rejoindre « {summary.tenantName} »</h2>
      <p className="muted" style={{ margin: "0 0 14px" }}>{summary.roleSummary}</p>
      <InvitationSummaryBlock s={summary} />
      {summary.mfaRequired && <div className="banner banner-tech" role="note" style={{ margin: "14px 0 0" }} data-testid="invitation-mfa"><Icon name="shield" /><div><p className="banner-title">Double authentification obligatoire</p><p className="banner-body">Ce rôle l'exige : après votre première connexion, vous activerez une application d'authentification ou une passkey avant de continuer.</p></div></div>}
      {notice && <div className={`banner ${notice.tone === "ok" ? "banner-sain" : "banner-attention"}`} role={notice.tone === "ok" ? "status" : "alert"} style={{ marginTop: 14 }} data-testid="google-message"><Icon name={notice.tone === "ok" ? "check" : "alert"} /><div><p className="banner-title">{notice.text}</p></div></div>}
      <form action={formAction} className="stack" style={{ ["--gap" as any]: "16px", marginTop: 18 }} noValidate>
        <PendingFields>
          <input type="hidden" name="token" value={token} />
          <div className="field"><label htmlFor="name">Votre nom</label><input id="name" name="name" type="text" autoComplete="name" required minLength={2} maxLength={120} defaultValue={state.values?.name} aria-invalid={state.field === "name" || undefined} /></div>
          <div className="field"><label htmlFor="email">Adresse e-mail</label><input id="email" type="email" value={summary.email} readOnly autoComplete="username" aria-describedby="email-help" /><span className="help" id="email-help">Fixée par l'invitation : elle ne peut pas être modifiée.</span></div>
          <div className="field"><label htmlFor="password">Mot de passe</label><input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} aria-describedby="pw-help" aria-invalid={state.field === "password" || undefined} /><span className="help" id="pw-help">Entre 10 et 128 caractères.</span></div>
          {state.error && <Alert>{state.error}</Alert>}
          <Submit style={{ width: "100%", minHeight: 48 }} pendingLabel="Création du compte…">Créer mon compte et rejoindre</Submit>
        </PendingFields>
      </form>
      {google && <GoogleInvitationButton token={token} />}
      <p className="muted" style={{ margin: "16px 0 0", fontSize: 13 }}>Invitation valable jusqu'au {summary.expires}. Le lien ne peut servir qu'une fois.</p>
    </div>
  );
}

/** L'adresse invitée a déjà un compte : message clair, adressé à la personne invitée seulement (elle seule détient le lien). */
export function AccountExists() {
  return (
    <div className="card" data-testid="invitation-compte-existant">
      <h2>Vous avez déjà un compte</h2>
      <div className="banner banner-tech" role="status" style={{ margin: "12px 0 16px" }}><Icon name="shield" /><div><p className="banner-title">Connectez-vous avec votre compte existant</p><p className="banner-body">Un compte NuitSignal existe déjà avec l'adresse de cette invitation, et une invitation ne peut pas être acceptée par une adresse déjà inscrite. Connectez-vous, ou demandez à la personne qui vous a invité de vous inviter avec une autre adresse.</p></div></div>
      <Link className="btn btn-primary" href="/connexion" style={{ width: "100%", minHeight: 48 }}>Se connecter</Link>
    </div>
  );
}

export function InvalidInvitation({ message }: { message?: string }) {
  return (
    <div className="card" data-testid="invitation-invalide">
      <h2>Invitation non valable</h2>
      <Alert>{message ?? "Cette invitation n'est plus valable : elle a expiré, a été révoquée, a déjà été utilisée ou le lien est incorrect. Demandez-en une nouvelle à la personne qui vous a invité."}</Alert>
      <p className="muted" style={{ margin: "16px 0 0" }}><Link href="/connexion">Retour à la connexion</Link></p>
    </div>
  );
}
