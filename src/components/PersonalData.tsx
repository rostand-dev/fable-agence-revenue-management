"use client";
import { useRef, useState } from "react";
import { requestAccountDeletionAction } from "@/app/actions/account";
import { ActionForm, Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";

/**
 * Double authentification : `off` (pas de MFA), `fresh` (second facteur vérifié il y a peu : le code est facultatif), `needed` (code exigé).
 * Le serveur décide ; si le code manque alors qu'il est exigé, l'erreur s'affiche sous ce champ.
 */
export type MfaMode = "off" | "fresh" | "needed";
function MfaField({ prefix, mode, disabled }: { prefix: string; mode: MfaMode; disabled?: boolean }) {
  if (mode === "off") return null;
  return (
    <div className="field" style={{ marginTop: 12 }}>
      <label htmlFor={`${prefix}-mfa`}>Code de vérification{mode === "fresh" ? " (facultatif pour l'instant)" : ""}</label>
      <input id={`${prefix}-mfa`} name="mfaCode" type="text" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={14} required={mode === "needed"} disabled={disabled} aria-describedby={`${prefix}-mfa-help`} />
      <span className="help" id={`${prefix}-mfa-help`}>{mode === "fresh" ? "Vous venez de vérifier votre second facteur ; le code sera redemandé au-delà de 10 minutes." : "Code à 6 chiffres de votre application d'authentification, ou un code de secours."}</span>
    </div>
  );
}

/** Nom du fichier annoncé par la réponse (Content-Disposition), sinon un nom par défaut. */
const fileNameOf = (res: Response) => /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "nuitsignal-donnees.zip";

/**
 * Export des données du compte (US-123). Le mot de passe est redemandé : la requête est un POST qui renvoie l'archive ; on la reçoit ici pour pouvoir
 * afficher une erreur (mot de passe incorrect) sans quitter la page, puis on la remet au navigateur comme un téléchargement.
 */
export function ExportDataForm({ mfa = "off" }: { mfa?: MfaMode }) {
  const form = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<{ busy?: boolean; error?: string; ok?: string }>({});
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState({ busy: true });
    try {
      const res = await fetch("/api/compte/export", { method: "POST", body: new FormData(e.currentTarget), credentials: "same-origin" });
      if (!res.ok) {
        const text = await res.text();
        let msg = text;
        try { const e = (JSON.parse(text) as { error?: string | { message?: string } }).error; msg = (typeof e === "string" ? e : e?.message) ?? text; } catch { /* texte brut (démo en lecture seule) */ }
        setState({ error: msg || "L'export a échoué. Réessayez dans un instant." });
        return;
      }
      const blob = await res.blob(), url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = fileNameOf(res); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      form.current?.reset();
      setState({ ok: "Votre archive est téléchargée. Elle contient vos données au format JSON et CSV." });
    } catch {
      setState({ error: "Le serveur n'a pas répondu : vérifiez votre connexion et réessayez." });
    }
  }
  return (
    <form ref={form} onSubmit={onSubmit} data-testid="export-donnees" style={{ maxWidth: 520 }}>
      <div className="field">
        <label htmlFor="export-password">Votre mot de passe</label>
        <input id="export-password" name="password" type="password" autoComplete="current-password" required aria-describedby="export-help" disabled={state.busy} />
        <span className="help" id="export-help">Redemandé à chaque export : une session laissée ouverte ne suffit pas à emporter vos données.</span>
      </div>
      <MfaField prefix="export" mode={mfa} disabled={state.busy} />
      {state.error && <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">Export impossible</p><p className="banner-body">{state.error}</p></div></div>}
      {state.ok && <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-body">{state.ok}</p></div></div>}
      <div style={{ marginTop: 12 }}>
        <button type="submit" className="btn btn-primary" disabled={state.busy} aria-busy={state.busy || undefined}>
          <Icon name={state.busy ? "spin" : "doc"} spinning={state.busy} />{state.busy ? "Préparation de l'archive…" : "Exporter mes données"}
        </button>
      </div>
    </form>
  );
}

/** Demande de suppression du compte : mot de passe puis saisie du mot SUPPRIMER. Réussie, la personne est déconnectée et renvoyée vers la connexion. */
export function DeleteAccountForm({ graceDays, mfa = "off" }: { graceDays: number; mfa?: MfaMode }) {
  return (
    <ActionForm need="account.data" action={requestAccountDeletionAction} writes style={{ maxWidth: 520 }} replay={false}>
      <div className="field">
        <label htmlFor="delete-password">Votre mot de passe</label>
        <input id="delete-password" name="password" type="password" autoComplete="current-password" required />
      </div>
      <MfaField prefix="delete" mode={mfa} />
      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="delete-confirmation">Pour confirmer, saisissez SUPPRIMER</label>
        <input id="delete-confirmation" name="confirmation" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} required aria-describedby="delete-help" />
        <span className="help" id="delete-help">Vous serez déconnecté(e) et recevrez un e-mail. Rien n'est effacé pendant {graceDays} jours : vous pouvez annuler en vous reconnectant ou avec le lien de l'e-mail.</span>
      </div>
      <div style={{ marginTop: 12 }}><Submit className="btn btn-danger" icon="cross" pendingLabel="Enregistrement de la demande…">Supprimer mon compte</Submit></div>
    </ActionForm>
  );
}
