import { retryWitnessRollbackAction } from "@/app/actions/pricelabs";
import { fmtDate, fmtDateTime } from "@/lib/dates";
import { euro } from "@/lib/format";
import { WITNESS_STATUS, type WitnessStatus, type WitnessStep } from "@/lib/integrations/pricelabs-witness";
import type { Witness } from "@/lib/services/pricelabs-witness";
import { ActionForm, Submit } from "./forms";
import { Icon } from "./Icon";
import { IfRight, RightsNotice } from "./Rights";
import { Banner, Recap, State } from "./ui";
import { WitnessLauncher } from "./WitnessLauncher";

const STEP_STATE: Record<WitnessStep["status"], [string, "sain" | "veto" | "neutre"]> = { OK: ["réussie", "sain"], FAILED: ["en échec", "veto"], SKIPPED: ["non tentée", "neutre"] };
const Hash = ({ h }: { h: string | null | undefined }) => (h ? <code className="mono" title={h}>{h.slice(0, 12)}…<span className="sr-only"> (empreinte complète : {h})</span></code> : <>—</>);
/** Horodatage à la seconde, heure de Paris : une preuve se compare à la seconde près au reçu de l'appel. */
const when = (iso: string | null | undefined) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(" à ", " · ") : null);

/** Un témoin, étape par étape : horodatage, reçu, empreintes. Tolérant aux données mal formées (le panneau ne casse jamais la fiche). */
function WitnessProof({ w }: { w: Witness }) {
  const [label, role] = [WITNESS_STATUS[w.status as WitnessStatus]?.label ?? w.status, WITNESS_STATUS[w.status as WitnessStatus]?.role ?? "neutre"] as const;
  const steps = (Array.isArray(w.steps) ? w.steps : []) as WitnessStep[];
  const sourceLabel = w.adapter === "HTTP" ? "API PriceLabs" : w.adapter ? `Jeu de test (${w.adapter})` : "—";
  return (
    <section className="stack" data-testid="witness-proof" aria-label={`Écriture témoin du ${fmtDateTime(w.startedAt)}`}>
      <Recap rows={[
        ["Résultat", <State key="s" role={role}>{label}</State>],
        ["Lancée le", fmtDateTime(w.startedAt), true],
        ["Date d'essai", w.witnessDate ? `${fmtDate(w.witnessDate as string)} · prix écrit (égal au prix envoyé à SuperHote) : ${euro(w.priceCents, true)}` : "Aucune date retenue", true],
        ["Source", sourceLabel],
      ]} />
      {w.error && w.status !== "VERIFIED" && <Banner role={w.status === "REVERT_FAILED" ? "veto" : "attention"} title="Détail">{w.error}</Banner>}
      <ol className="witness-steps" aria-label="Déroulé de l'écriture témoin">
        {steps.map((s) => {
          const [word, r] = STEP_STATE[s.status] ?? [s.status, "neutre" as const];
          const t = when(s.at);
          return (
            <li key={s.id} className="witness-step" data-testid="witness-step" data-step={s.id} data-status={s.status}>
              <div className="witness-step-head"><strong>{s.label}</strong><State role={r}>{word}</State>{t && <time dateTime={s.at ?? undefined} className="muted">{t}</time>}</div>
              <p className="witness-step-detail">{s.detail}</p>
              {(s.receipt?.length ?? 0) > 0 && <p className="witness-step-meta">Reçu{s.receipt!.length > 1 ? "s" : ""} : {s.receipt!.map((r, i) => <span key={i} className="mono" style={{ display: "block" }}>{r.method} {r.endpoint} → {r.status}{r.requestHash ? <> · requête <Hash h={r.requestHash} /></> : null}</span>)}</p>}
              {s.beforeHash && s.afterHash ? <p className="witness-step-meta">Empreintes avant / après : <Hash h={s.beforeHash} /> / <Hash h={s.afterHash} /></p>
                : (s.beforeHash || s.afterHash) ? <p className="witness-step-meta">Empreinte de l'état {s.beforeHash ? "d'avant" : "d'après"} : <Hash h={s.beforeHash ?? s.afterHash} /></p> : null}
            </li>
          );
        })}
      </ol>
      {(w.status === "REVERT_FAILED" || w.status === "INTERRUPTED") && (
        <IfRight need="action.execute.api"><ActionForm action={retryWitnessRollbackAction} hidden={{ witnessId: w.id }} replay={false} writes>
          <Submit className="btn btn-ghost" icon="undo" pendingLabel="Retrait du prix daté…">Retirer le prix daté maintenant</Submit>
        </ActionForm></IfRight>
      )}
    </section>
  );
}

/**
 * Écriture témoin d'un logement réel rattaché à PriceLabs : lancer, lire la preuve, retrouver les essais précédents.
 * `block` : ce qui empêche d'en lancer un (verrou fermé en tête), null si on peut ; `gateOpen` distingue le verrou fermé des autres raisons.
 */
export function WitnessPanel({ propertyId, propertyName, witnesses, verified, block, gateOpen }: { propertyId: string; propertyName: string; witnesses: Witness[]; verified: Witness | null; block: string | null; gateOpen: boolean }) {
  const [latest, ...older] = witnesses;
  const running = latest?.status === "RUNNING";
  return (
    <section className="stack" data-testid="witness-panel" aria-labelledby="witness-h">
      <h2 id="witness-h" style={{ fontSize: 17, margin: "8px 0 2px" }}>Écriture témoin</h2>
      <p className="section-note" style={{ margin: 0 }}>
        La preuve, sans risque commercial, que NuitSignal peut écrire chez PriceLabs avant d'ouvrir l'écriture pour de vrai : un prix daté <strong>égal au prix déjà envoyé à SuperHote</strong> (user_price) est posé sur une date lointaine et libre (J+45 à J+89), relu, puis retiré. Elle passe par les mêmes garde-fous et le même journal que les vraies écritures.
      </p>
      <p style={{ margin: 0 }} data-testid="witness-indicator">
        {verified?.verifiedAt
          ? <><State role="sain">Écriture vérifiée</State> sur ce compte le {fmtDateTime(verified.verifiedAt)}</>
          : <><State role="neutre">Écriture jamais vérifiée</State> sur ce compte</>}
      </p>
      <RightsNotice need="action.execute.api" />
      {block
        ? <Banner role="veto" title={gateOpen ? "Écriture témoin impossible" : "Écriture désactivée sur cet environnement"}><span id="witness-block" data-testid="witness-block">{block}</span></Banner>
        : <Banner role="attention" title="Une vraie écriture, aussitôt retirée">Le prix daté posé est égal au prix envoyé à SuperHote pour la date : ce qui part vers SuperHote ne change pas. Tant qu'il existe (quelques secondes), il fige la date choisie ; s'il ne pouvait pas être retiré, une alerte est levée.</Banner>}
      <div className="row-wrap">
        {block || running
          ? <button type="button" className="btn btn-primary" disabled aria-describedby={block ? "witness-block" : undefined} data-testid="witness-open"><Icon name="shield" />{running ? "Écriture témoin en cours…" : "Lancer l'écriture témoin…"}</button>
          : <IfRight need="action.execute.api"><WitnessLauncher propertyId={propertyId} propertyName={propertyName} label={latest ? "Relancer une écriture témoin…" : "Lancer l'écriture témoin…"} /></IfRight>}
      </div>
      {latest ? <WitnessProof w={latest} /> : <p className="muted" style={{ margin: 0 }}>Aucune écriture témoin n'a encore été lancée sur ce logement.</p>}
      {older.length > 0 && (
        <details className="fold" data-testid="witness-history">
          <summary>Essais précédents ({older.length})</summary>
          <div className="fold-body stack">{older.map((w) => <WitnessProof key={w.id} w={w} />)}</div>
        </details>
      )}
    </section>
  );
}
