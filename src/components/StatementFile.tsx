"use client";
import { useEffect, useRef, useState } from "react";
import { listingsOf, MAX_STATEMENT_BYTES, STATEMENT_CHANNEL_LABEL, STATEMENT_TOO_LARGE } from "@/lib/statements/labels";
import { parseStatement } from "@/lib/statements/parse";
import { StatementError } from "@/lib/statements/types";

type Preview = { error: string } | { channel: string; count: number; listings: { name: string; count: number }[] };

/** Choix du fichier d'un relevé : il est lu dans le navigateur pour annoncer son contenu et faire choisir l'annonce s'il en couvre plusieurs. */
export function StatementFile() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const turn = useRef(0);
  // le formulaire est remis à zéro après chaque envoi : l'aperçu suit le champ
  useEffect(() => {
    const form = ref.current?.form;
    const clear = () => { turn.current++; setPreview(null); };
    form?.addEventListener("reset", clear);
    return () => form?.removeEventListener("reset", clear);
  }, []);
  async function read(input: HTMLInputElement) {
    const mine = ++turn.current, file = input.files?.[0];
    if (!file) return setPreview(null);
    // trop gros : le champ est vidé, sinon l'envoi dépasserait la limite de la requête et ferait tomber la page
    if (file.size > MAX_STATEMENT_BYTES) { input.value = ""; return setPreview({ error: STATEMENT_TOO_LARGE }); }
    let next: Preview;
    try { const s = parseStatement(await file.text()); next = { channel: STATEMENT_CHANNEL_LABEL[s.channel], count: s.lines.length, listings: listingsOf(s.lines) }; }
    catch (e) { next = { error: e instanceof StatementError ? e.message : "Fichier illisible." }; }
    if (mine === turn.current) setPreview(next);
  }
  return (
    <>
      <div className="field">
        <label htmlFor="va-statement">Fichier CSV du relevé</label>
        <input ref={ref} id="va-statement" name="file" type="file" accept=".csv,text/csv" required aria-describedby="va-statement-help" style={{ maxWidth: "100%", minHeight: 44 }} onChange={(e) => void read(e.target)} />
        <span className="help" id="va-statement-help">Airbnb : export des transactions (« Montant payé »). Booking.com : relevé des versements. En français, 900 Ko au maximum.</span>
      </div>
      <div aria-live="polite">
        {preview && ("error" in preview
          ? <p data-testid="statement-preview" style={{ color: "var(--amber-ink)" }}>{preview.error}</p>
          : <p data-testid="statement-preview"><strong>{preview.channel}</strong> : {preview.count} réservation{preview.count > 1 ? "s" : ""} dans le fichier.</p>)}
      </div>
      {preview && "listings" in preview && preview.listings.length > 1 && (
        <fieldset style={{ border: 0, margin: "0 0 12px", padding: 0, minWidth: 0, display: "grid", gap: 8 }} data-testid="statement-listings">
          <legend style={{ padding: 0, marginBottom: 8, fontWeight: 600 }}>Ce fichier couvre plusieurs annonces : cochez celle de ce logement</legend>
          {preview.listings.map((l) => (
            <label key={l.name} className="option" style={{ cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12, minHeight: 44 }}>
              <input type="checkbox" name="listing" value={l.name} style={{ marginTop: 3, width: 18, height: 18 }} />
              <span style={{ overflowWrap: "anywhere" }}>{l.name} <span className="muted">· {l.count} réservation{l.count > 1 ? "s" : ""}</span></span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}
