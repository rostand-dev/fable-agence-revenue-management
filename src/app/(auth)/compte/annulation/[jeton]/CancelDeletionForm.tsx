"use client";
import Link from "next/link";
import { useActionState } from "react";
import { cancelAccountDeletionAction, type CancelState } from "@/app/actions/account";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { PendingFields } from "@/components/pending";

export function CancelDeletionForm({ token, purgeOn }: { token: string; purgeOn: string }) {
  const [state, formAction] = useActionState<CancelState, FormData>(cancelAccountDeletionAction, {});
  if (state.done) return (
    <div className="card" data-testid="suppression-annulee">
      <h2>Suppression annulée</h2>
      <div className="banner banner-sain" role="status" style={{ margin: "12px 0 16px" }}><Icon name="check" /><div><p className="banner-title">Votre compte est conservé, rien n'a été supprimé.</p><p className="muted" style={{ margin: "6px 0 0" }}>Un e-mail de confirmation vous est envoyé.</p></div></div>
      <Link className="btn btn-primary" href="/connexion" style={{ width: "100%", minHeight: 48 }}>Me connecter</Link>
    </div>
  );
  if (state.error) return <InvalidCancelLink message={state.error} />;
  return (
    <div className="card">
      <h2>Annuler la suppression de votre compte</h2>
      <p className="muted" style={{ margin: "0 0 18px" }}>Votre compte est programmé pour être supprimé définitivement le <strong>{purgeOn}</strong>. Cliquez ci-dessous pour annuler : rien n'aura été perdu.</p>
      <form action={formAction} className="stack" style={{ ["--gap" as any]: "16px" }}>
        <PendingFields>
          <input type="hidden" name="token" value={token} />
          <Submit style={{ width: "100%", minHeight: 48 }} pendingLabel="Annulation…">Annuler la suppression</Submit>
        </PendingFields>
      </form>
    </div>
  );
}
export function InvalidCancelLink({ message }: { message?: string }) {
  return (
    <div className="card">
      <h2>Lien non valable</h2>
      <div className="banner banner-attention" role="alert" style={{ margin: "12px 0 16px" }}><Icon name="alert" /><div><p className="banner-title">{message ?? "Ce lien n'est plus valable : la suppression est déjà annulée, déjà effectuée, ou le lien est incorrect. Reconnectez-vous pour annuler une suppression en cours."}</p></div></div>
      <Link className="btn btn-primary" href="/connexion" style={{ width: "100%", minHeight: 48 }}>Aller à la connexion</Link>
    </div>
  );
}
