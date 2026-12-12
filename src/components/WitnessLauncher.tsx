"use client";
import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { startWitnessAction } from "@/app/actions/pricelabs";
import { ActionForm, Submit } from "./forms";
import { Icon } from "./Icon";

/** Referme la fenêtre de confirmation quand l'envoi se termine (réussi ou refusé) : le résultat s'annonce alors par la notification et la preuve s'affiche dans la page. */
function CloseWhenDone({ dialog }: { dialog: React.RefObject<HTMLDialogElement | null> }) {
  const { pending } = useFormStatus(), was = useRef(false);
  useEffect(() => { if (was.current && !pending) dialog.current?.close(); was.current = pending; }, [pending, dialog]);
  return null;
}

/**
 * Bouton « Lancer l'écriture témoin » et sa fenêtre de confirmation. Rien ne part sans cocher « J'ai compris » puis confirmer : la case est un champ du formulaire
 * (`confirm=oui`) que le serveur exige, la fenêtre n'est pas un simple confort d'écran.
 */
export function WitnessLauncher({ propertyId, propertyName, label = "Lancer l'écriture témoin…" }: { propertyId: string; propertyName: string; label?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="btn btn-primary" aria-haspopup="dialog" data-testid="witness-open" onClick={() => dialog.current?.showModal()}><Icon name="shield" />{label}</button>
      <dialog ref={dialog} className="confirm" aria-labelledby="witness-title" aria-describedby="witness-desc" data-testid="witness-dialog">
        <ActionForm action={startWitnessAction} hidden={{ propertyId }} replay={false} writes>
          <CloseWhenDone dialog={dialog} />
          <div className="confirm-head">
            <h2 id="witness-title">Lancer l'écriture témoin ?</h2>
            <p id="witness-desc">Une vraie écriture sera envoyée à PriceLabs pour « {propertyName} », puis retirée aussitôt. Le prix daté posé est égal au prix déjà envoyé à SuperHote : ce qui part vers SuperHote ne change pas.</p>
          </div>
          <div className="confirm-body">
            <ol className="witness-explain">
              <li>NuitSignal relit l'état chez PriceLabs et choisit une date libre entre J+45 et J+89, sans prix daté.</li>
              <li>Il écrit sur cette date un prix daté <strong>égal au prix déjà envoyé à SuperHote</strong> (user_price, dernier prix synchronisé) pour cette date : ce qui part vers SuperHote ne change pas.</li>
              <li>Il relit pour vérifier, puis supprime ce prix daté : PriceLabs reprend son calcul.</li>
            </ol>
            <p className="help" style={{ margin: 0 }}>Chaque étape est consignée (reçu, empreintes avant et après, journal d'audit). Si une relecture échoue, rien n'est envoyé.</p>
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              <input type="checkbox" name="confirm" value="oui" required style={{ marginTop: 3, flex: "none" }} />
              <span>J'ai compris : une écriture réelle va être envoyée au compte PriceLabs de ce logement.</span>
            </label>
          </div>
          <div className="confirm-foot">
            <button type="button" className="btn btn-ghost" onClick={() => dialog.current?.close()}>Annuler</button>
            <Submit icon="check" pendingLabel="Écriture témoin en cours…">Confirmer et écrire chez PriceLabs</Submit>
          </div>
        </ActionForm>
      </dialog>
    </>
  );
}
