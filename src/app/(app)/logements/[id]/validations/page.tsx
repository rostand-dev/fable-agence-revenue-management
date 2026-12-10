import Link from "next/link";
import { notFound } from "next/navigation";
import { setBookingCollectionAction, setPilotAction, validateFloorsAction } from "@/app/actions/validations";
import { Icon } from "@/components/Icon";
import { ActionForm, Submit } from "@/components/forms";
import { Page } from "@/components/Page";
import { Banner, State } from "@/components/ui";
import { RECONCILIATION_MAX_GAP_PCT, RECONCILIATION_MIN_SAMPLE } from "@/lib/activation-gates";
import { requireUser } from "@/lib/auth";
import { isLlmAdmin } from "@/lib/llm-registry/admin";
import { CHANNEL_LABEL, type Channel } from "@/lib/engine/types";
import { euro } from "@/lib/format";
import { PortfolioError } from "@/lib/services/portfolio";
import { getQuality } from "@/lib/services/quality";
import { getStatements } from "@/lib/services/statements";
import { getValidations } from "@/lib/services/validations";
import { IfRight, RightsNotice } from "@/components/Rights";
import { NotVerifiedBanner } from "@/components/NotVerifiedBanner";
import { Statements } from "./_Statements";

export const metadata = { title: "Validations avant activation" };
const when = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" }) : "";

/** Validations humaines demandées avant l'activation (blueprint §6.1) : planchers, rapprochement d'un échantillon de réservations, durée d'observation. */
export default async function Validations({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  let v, q, st;
  try { [v, q, st] = await Promise.all([getValidations(user.tenantId, id), getQuality(user.tenantId, id), getStatements(user.tenantId, id)]); } catch (e) { if (e instanceof PortfolioError) notFound(); throw e; }
  // Planchers : validables en observation, et revalidables sur un logement actif (un changement de coûts les périme).
  const editable = !v.isDemo && (v.status === "SHADOW" || v.status === "ACTIVE");
  const shadow = q.items.find((i) => i.key === "shadow")!;
  const minDays = q.minDays;
  const byChannel = new Map<string, typeof v.grid>();
  for (const g of v.grid) byChannel.set(g.channel, [...(byChannel.get(g.channel) ?? []), g]);
  const field = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement>, help?: string) => (
    <div className="field"><label htmlFor={"va-" + name}>{label}</label><input id={"va-" + name} name={name} {...props} aria-describedby={help ? "va-" + name + "-help" : undefined} />{help && <span className="help" id={"va-" + name + "-help"}>{help}</span>}</div>
  );
  const operator = isLlmAdmin(user.email);
  const frState = (ok: boolean) => ok ? "sain" : "violation";
  return (
    <Page title="Validations avant activation" sub={v.name} crumbs={[{ label: "Logements", href: "/logements" }, { label: v.name, href: `/logements/${id}` }, { label: "Checklist de qualité", href: `/logements/${id}/qualite` }, { label: "Validations" }]}>
      <p style={{ margin: "0 0 16px" }}><Link className="btn btn-ghost btn-sm" href={`/logements/${id}/qualite`}><Icon name="back" />Retour à la checklist</Link></p>
      <div className="page-head">
        <h1>Validations avant activation</h1>
        {v.status === "ACTIVE" ? <p>Ce logement est actif. Si les coûts ou les commissions changent, les planchers sont à valider de nouveau ici ; le rapprochement et les relevés restent modifiables.</p> : <p>Trois conditions précèdent le passage à « Actif » : {minDays === 0 ? "l'observation lancée (aucun délai minimum configuré)" : `une observation d'au moins ${minDays} jour${minDays > 1 ? "s" : ""}`}, des planchers validés par une personne et, pour un logement pilote, un échantillon de réservations rapproché.</p>}
      </div>
      <RightsNotice need="property.manage" />
      {!editable && <Banner role="tech" title={v.isDemo ? "Validations en lecture seule" : "Planchers pas encore validables"} style={{ marginBottom: 16 }}>{v.isDemo ? "Un logement de démonstration ne se valide pas." : "Les planchers se valident une fois l'observation lancée. Les relevés et les remboursements restent modifiables."}</Banner>}

      <section aria-labelledby="va-shadow">
        <h2 id="va-shadow">Observation</h2>
        <p data-testid="validation-shadow"><State role={frState(shadow.ok)}>{shadow.ok ? "satisfaite" : "en cours"}</State> {shadow.detail}</p>
      </section>

      <section aria-labelledby="va-floors" style={{ marginTop: 28 }}>
        <h2 id="va-floors">Planchers</h2>
        <p data-testid="validation-floors"><State role={frState(v.floors.status === "OK")}>{v.floors.status === "OK" ? "validés" : v.floors.status === "STALE" ? "à valider de nouveau" : v.floors.status === "INCOMPLETE" ? "incomplets" : "non validés"}</State> {q.items.find((i) => i.key === "floors")!.detail}</p>
        {v.floors.status === "INCOMPLETE" ? <Banner role="attention" title="Modèle économique incomplet">Les planchers se calculent à partir des coûts et commissions. <IfRight need="property.manage"><Link href={`/logements/${id}/couts`}>Compléter les coûts</Link></IfRight></Banner> : (
          <>
            <p className="section-note">Les planchers saisonniers sont validés avec la grille et appliqués par l'auditeur selon les dates du séjour. Plancher dur : en dessous, le revenu net ne couvre pas la contribution minimale. Plancher stratégie : la contribution visée. Montants par nuit.</p>
            <div className="stack" style={{ gap: 16 }}>
              {[...byChannel].map(([ch, cells]) => (
                <div key={ch} className="card" style={{ padding: 16 }} data-testid={`floor-${ch}`}>
                  <h3 style={{ margin: "0 0 8px" }}>{CHANNEL_LABEL[ch as Channel] ?? ch}</h3>
                  <ul role="list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
                    {cells.map((c) => (
                      <li key={c.nights} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "2px 12px" }}>
                        <strong>{c.nights} nuits</strong>
                        <span>dur <strong>{euro(c.hardCents)}</strong> · stratégie <strong>{euro(c.strategyCents)}</strong></span>
                        {c.seasons.length > 0 && <span className="muted" style={{ flexBasis: "100%", textAlign: "right" }} data-testid="floor-seasons">{c.seasons.map((x) => `${x.label} : stratégie ${euro(x.strategyCents)}`).join(" · ")}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            {/* Formulaire (commentaire + bouton) seulement tant qu'il y a quelque chose à valider : une validation en succès le retire, et il revient si les coûts changent (état « à valider de nouveau »). */}
            {editable && v.floors.status !== "OK" && (
              <ActionForm need="property.manage" action={validateFloorsAction} hidden={{ propertyId: id, fingerprint: v.fingerprint ?? "" }} className="stack" style={{ marginTop: 20, gap: 16 }}>
                {field("note", "Commentaire (facultatif)", { type: "text", maxLength: 300, autoComplete: "off" })}
                <Submit icon="check" pendingLabel="Validation…" style={{ justifySelf: "start" }}>{v.floors.status === "STALE" ? "Valider de nouveau les planchers" : "Valider ces planchers"}</Submit>
              </ActionForm>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="va-reco" style={{ marginTop: 28 }}>
        <h2 id="va-reco">Rapprochement de réservations</h2>
        <p data-testid="validation-reconciliation"><State role={v.reconciliation.status === "NOT_REQUIRED" ? "neutre" : frState(v.reconciliation.status === "OK")}>{v.reconciliation.status === "OK" ? "attesté" : v.reconciliation.status === "NOT_REQUIRED" ? "non exigé" : v.reconciliation.status === "NONE" ? "non fait" : "insuffisant"}</State> {q.items.find((i) => i.key === "reconciliation")!.detail}</p>
        {v.reconciliationDetail && <p className="section-note">Source : {v.reconciliationDetail.source}{v.reconciliationDetail.note ? ` · ${v.reconciliationDetail.note}` : ""}. Fait le {when(v.reconciliation.at)}.</p>}
        {!v.reconciliationRequired && v.reconciliation.status !== "OK" && !v.isDemo && <NotVerifiedBanner propertyId={id} items={q.items} status={v.reconciliation.status} importHref="#releves-import" canImport={!v.isDemo} />}
        <p className="section-note">Le rapprochement est calculé à partir des relevés importés : il est attesté quand au moins {RECONCILIATION_MIN_SAMPLE} réservations sont comparées, toutes à ±{RECONCILIATION_MAX_GAP_PCT} %, sans réservation non comparable, et chaque plateforme (Airbnb, Booking.com) où le logement a des séjours terminés doit être comparée.</p>
        <div className="card" style={{ padding: 16, marginBottom: 16 }} role="group" aria-labelledby="va-pilot" data-testid="pilot">
          <h3 id="va-pilot" style={{ margin: "0 0 8px" }}>Logement pilote : rapprochement détaillé sur relevés exigé</h3>
          <p data-testid="pilot-state"><State role={v.reconciliationRequired ? "tech" : "neutre"}>{v.reconciliationRequired ? "logement pilote" : "non pilote"}</State> {v.reconciliationRequired ? "Le rapprochement détaillé sur relevés est exigé pour ce logement." : "Le rapprochement détaillé sur relevés n'est pas exigé par ce réglage."}</p>
          <p className="section-note">Un logement pilote sert à valider la qualité des données sur un échantillon : son rapprochement séjour par séjour avec les relevés des plateformes est exigé. Pour les autres logements, des contrôles automatiques de cohérence suffiront. Pour un logement pilote, le rapprochement est un point bloquant de la checklist ; pour les autres, un simple conseil.</p>
          {operator && !v.isDemo ? (
            <ActionForm action={setPilotAction} hidden={{ propertyId: id, pilot: v.reconciliationRequired ? "0" : "1" }}>
              <Submit icon={v.reconciliationRequired ? "cross" : "check"} pendingLabel="Enregistrement…" className="btn">{v.reconciliationRequired ? "Retirer du pilote" : "Classer comme logement pilote"}</Submit>
            </ActionForm>
          ) : <p className="muted" data-testid="pilot-readonly" style={{ margin: 0 }}>{v.isDemo ? "Un logement de démonstration ne se modifie pas." : "Ce réglage est réservé à l'exploitant de la plateforme : vous le consultez en lecture seule."}</p>}
        </div>
        <div className="card" style={{ padding: 16, marginBottom: 16 }} data-testid="booking-collection">
          <h3 id="va-booking" style={{ margin: "0 0 8px" }}>Encaissement Booking.com</h3>
          <p data-testid="booking-collection-state"><State role={v.bookingCollection ? "sain" : "attention"}>{v.bookingCollection ? "déclaré" : "non déclaré"}</State> {v.bookingCollection === "PLATFORM" ? "Booking.com encaisse et vous verse : on compare la somme versée." : v.bookingCollection === "OWNER" ? "Vous encaissez les voyageurs : on compare le montant de la réservation moins la commission facturée." : "Nécessaire pour comparer vos réservations Booking.com à leurs relevés. Sans objet si vous ne vendez pas sur Booking.com."}</p>
          {!v.isDemo && (
            <ActionForm need="property.manage" action={setBookingCollectionAction} hidden={{ propertyId: id }}>
              {/* la clé remet les boutons sur la valeur enregistrée après l'envoi */}
              <fieldset key={v.bookingCollection ?? "none"} aria-labelledby="va-booking" style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: "grid", gap: 8, marginBottom: 12 }}>
                {([["PLATFORM", "Booking.com me verse (virement ou carte virtuelle)"], ["OWNER", "J'encaisse les voyageurs, Booking.com me facture sa commission"]] as const).map(([value, label]) => (
                  <label key={value} className="option" style={{ cursor: "pointer", gridTemplateColumns: "auto minmax(0,1fr)", alignItems: "start", columnGap: 12, minHeight: 44 }}>
                    <input type="radio" name="bookingCollection" value={value} required defaultChecked={v.bookingCollection === value} style={{ marginTop: 3 }} />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <Submit icon="check" pendingLabel="Enregistrement…">Enregistrer l'encaissement</Submit>
            </ActionForm>
          )}
        </div>
        <Statements propertyId={id} view={st} canEdit={!v.isDemo} />
      </section>
    </Page>
  );
}
