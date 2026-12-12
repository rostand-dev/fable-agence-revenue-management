"use client";
import { useActionState, useState } from "react";
import { passkeyRegisterFinishAction, passkeyRegisterOptionsAction, removePasskeyAction, renamePasskeyAction, type PasskeyState } from "@/app/actions/passkeys";
import { Submit } from "@/components/forms";
import { Icon } from "@/components/Icon";
import { RecoveryCodes } from "@/components/MfaPanel";
import { SecondFactorField } from "@/components/PasskeyUi";
import { createPasskey, useWebAuthnSupport } from "@/components/passkey-client";
import { PendingFields } from "@/components/pending";

export type PasskeyView = { id: string; name: string; created: string; lastUsed: string | null; synced: boolean };
/** `off` : aucune vérification demandée pour ajouter ; `fresh` : second facteur vérifié il y a peu ; `needed` : à fournir. */
export type AddMode = "off" | "fresh" | "needed";

const Alert = ({ text }: { text?: string | null }) => text ? <div className="banner banner-attention" role="alert" style={{ marginTop: 12 }}><Icon name="alert" /><div><p className="banner-title">{text}</p></div></div> : null;
const Note = ({ text }: { text?: string | null }) => text ? <div className="banner banner-sain" role="status" style={{ marginTop: 12 }}><Icon name="check" /><div><p className="banner-title">{text}</p></div></div> : null;

function Item({ p, passkeys }: { p: PasskeyView; passkeys: boolean }) {
  const [rename, renameAction] = useActionState<PasskeyState, FormData>(renamePasskeyAction, {});
  const [remove, removeAction] = useActionState<PasskeyState, FormData>(removePasskeyAction, {});
  return (
    <li className="passkey-item" data-testid="passkey-item">
      <div className="passkey-head">
        <p className="passkey-name" data-testid="passkey-nom"><Icon name="key" /> {p.name}</p>
      </div>
      <p className="muted passkey-meta">Ajoutée le {p.created} · {p.lastUsed ? `utilisée le ${p.lastUsed}` : "jamais utilisée"} · {p.synced ? "synchronisée" : "propre à un appareil"}</p>
      <Note text={rename.ok} />
      <div className="passkey-tools">
        <details>
          <summary className="btn" style={{ minHeight: 44 }}>Renommer</summary>
          <form action={renameAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
            <PendingFields>
              <input type="hidden" name="id" value={p.id} />
              <div className="field"><label htmlFor={`rn-${p.id}`}>Nouveau nom</label><input id={`rn-${p.id}`} name="name" type="text" maxLength={60} defaultValue={p.name} required autoComplete="off" /></div>
              <Alert text={rename.error} />
              <div><Submit icon="check" pendingLabel="Enregistrement…">Enregistrer le nom</Submit></div>
            </PendingFields>
          </form>
        </details>
        <details>
          <summary className="btn btn-danger" style={{ minHeight: 44 }}>Retirer</summary>
          <form action={removeAction} className="stack" style={{ ["--gap" as any]: "12px", marginTop: 12, maxWidth: 420 }} noValidate>
            <PendingFields>
              <input type="hidden" name="id" value={p.id} />
              <p className="muted" style={{ margin: 0 }}>Cette passkey ne permettra plus de vous connecter. Un e-mail d'alerte vous sera envoyé.</p>
              <div className="field"><label htmlFor={`rm-pw-${p.id}`}>Votre mot de passe</label><input id={`rm-pw-${p.id}`} name="password" type="password" autoComplete="current-password" required /></div>
              <SecondFactorField prefix={`rm-${p.id}`} mode="always" passkeys={passkeys} />
              <Alert text={remove.error} />
              <div><Submit className="btn btn-danger" icon="cross" pendingLabel="Retrait…">Retirer cette passkey</Submit></div>
            </PendingFields>
          </form>
        </details>
      </div>
    </li>
  );
}

/** Passkeys : liste, ajout (mot de passe exigé), renommage, retrait. Une passkey tient lieu de second facteur et permet de se connecter sans mot de passe. */
export function PasskeyPanel({ items, available, rpHost, demo, addMode, hasTotp }: { items: PasskeyView[]; available: boolean; rpHost: string; demo: boolean; addMode: AddMode; hasTotp: boolean }) {
  const supported = useWebAuthnSupport();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [field, setField] = useState<string | null>(null), [added, setAdded] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const hasPasskeys = items.length > 0;

  if (demo) return <div className="banner banner-tech" role="note" data-testid="passkey-demo"><Icon name="shield" /><div><p className="banner-title">Passkeys indisponibles</p><p className="banner-body">Le compte de démonstration est partagé : il n'a jamais de passkey.</p></div></div>;
  if (!available) return (
    <div className="banner banner-tech" role="note" data-testid="passkeys-indisponibles"><Icon name="info" /><div>
      <p className="banner-title">Passkeys indisponibles sur cette adresse</p>
      <p className="banner-body">Une passkey est liée au domaine <strong>{rpHost}</strong> : elle ne peut pas être créée ni utilisée depuis cette adresse (environnement de test ou de prévisualisation). Ouvrez NuitSignal sur son adresse officielle pour en ajouter une. La double authentification par application reste disponible ici.</p>
    </div></div>
  );

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, fd = new FormData(form);
    setBusy(true); setError(null); setField(null); setAdded(null);
    try {
      const o = await passkeyRegisterOptionsAction({ password: String(fd.get("password") ?? ""), mfaCode: String(fd.get("mfaCode") ?? "") });
      if ("error" in o) { setError(o.error); setField("field" in o ? o.field ?? null : null); return; }
      const made = await createPasskey(o.options);
      if ("error" in made) { setError(made.error); return; }
      const r = await passkeyRegisterFinishAction({ challengeId: o.challengeId, response: made.response, name: String(fd.get("name") ?? "") });
      if (!r.ok) { setError(r.error); return; }
      setAdded(r.name);
      if (r.codes) setCodes(r.codes);
      form.reset();
    } catch { setError("Impossible de joindre le serveur. Réessayez."); }
    finally { setBusy(false); }
  }

  return (
    <div data-testid="passkey-panel">
      {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />}
      <p className="section-note">Une passkey remplace le mot de passe : elle s'ouvre avec l'empreinte, le visage ou le code de votre appareil (ou une clé de sécurité). Elle sert aussi de second facteur quand vous saisissez votre mot de passe. Rien de secret ne quitte votre appareil.{!hasTotp && !hasPasskeys ? " Dix codes de secours vous seront remis à la première passkey." : ""}</p>
      {hasPasskeys
        ? <ul className="passkey-list" data-testid="passkey-liste">{items.map((p) => <Item key={p.id} p={p} passkeys={supported} />)}</ul>
        : <p className="muted" data-testid="passkey-aucune">Aucune passkey enregistrée.</p>}
      <Note text={added ? `Passkey « ${added} » ajoutée.` : null} />
      {!supported
        ? <p className="muted" style={{ marginTop: 12 }} data-testid="passkey-non-supportee">Ce navigateur ne sait pas créer de passkey.</p>
        : (
          <details style={{ marginTop: 16 }} open={!hasPasskeys || undefined}>
            <summary className="btn btn-primary" style={{ minHeight: 44 }}><Icon name="plus" />Ajouter une passkey</summary>
            <form id="passkey-add-form" onSubmit={add} className="passkey-add" style={{ marginTop: 12 }} noValidate>
              <div className="field"><label htmlFor="passkey-name">Nom de la passkey (facultatif)</label><input id="passkey-name" name="name" type="text" maxLength={60} placeholder="Téléphone, ordinateur…" autoComplete="off" /></div>
              <div className="field"><label htmlFor="passkey-password">Votre mot de passe</label><input id="passkey-password" name="password" type="password" autoComplete="current-password" required aria-invalid={field === "password" || undefined} /></div>
              {addMode !== "off" && <SecondFactorField prefix="passkey-add" mode={addMode} passkeys={hasPasskeys} />}
              <Alert text={error} />
              <div><button type="submit" className="btn btn-primary" style={{ minHeight: 48 }} disabled={busy}><Icon name="key" />{busy ? "Ajout en cours…" : "Ajouter cette passkey"}</button></div>
            </form>
          </details>
        )}
    </div>
  );
}
