import Link from "next/link";
import { and, eq, inArray } from "drizzle-orm";
import { Page } from "@/components/Page";
import { PocketHome } from "@/components/PocketHome";
import { Term } from "@/components/Term";
import { Banner, Metric, State, Vq } from "@/components/ui";
import { db, schema } from "@/db";
import { requireUser } from "@/lib/auth";
import { fmtDate, fmtDateTime, todayISO } from "@/lib/dates";
import { lastMonths } from "@/lib/engine/metrics";
import { monthPeriod } from "@/lib/metrics/kpi";
import { STATE_LABEL, type ActionState } from "@/lib/engine/stateMachine";
import { PROVIDER_INFO, providerStatus, type ProviderStatus } from "@/lib/integrations/capabilities";
import { PROPERTY_STATUS as STATUS } from "@/lib/labels";
import { euro, pct } from "@/lib/format";
import { lastReview, listOpportunities, listProperties, propertiesWithReservations, reservationsOverlapping } from "@/lib/queries";
import { groupByProperty, periodLastDay, portfolioNet, portfolioOccupation, summarizePortfolio } from "@/lib/portfolio-summary";
import { loadProviderFacts } from "@/lib/services/capabilities";
import { openAlertCount } from "@/lib/services/execution-alerts";
import { ingestionErrorCount } from "@/lib/services/ingestion-errors";
import { monthTrends } from "@/lib/services/trend";
import { getViewContext } from "@/lib/view-mode";
import type { InboxItem } from "@/lib/inbox";
import { can, denyMessage } from "@/lib/rbac";

export const metadata = { title: "Tableau de bord" };
const ST: Record<ProviderStatus, [string, "sain" | "tech" | "attention" | "neutre"]> = { DEMO: ["Source simulée", "tech"], CONNECTED: ["Connectée", "sain"], NOT_CONNECTED: ["Non connectée", "neutre"], DEGRADED: ["Dégradée", "attention"] };
const WAITING = ["APPROVED", "EXECUTED", "FAILED"] as const;

export default async function Portefeuille() {
  const user = await requireUser();
  const today = todayISO();
  // mode poche : un écran de synthèse ; les lectures propres à la version complète sont épargnées, et inversement
  const poche = (await getViewContext()).mode === "poche";
  // occupation des trois derniers mois complets : seules les réservations de ces mois sont lues (US-124), avec l'ensemble des logements qui ont un historique
  const months = lastMonths(today, 3);
  const [props, opps, acts, facts, ingestErrors, resas, withHistory] = await Promise.all([
    listProperties(user.tenantId),
    listOpportunities(user.tenantId, ["OPEN"]),
    db.select({ status: schema.revenueActions.status, opportunityId: schema.revenueActions.opportunityId, label: schema.revenueActions.label, propertyId: schema.revenueActions.propertyId, updatedAt: schema.revenueActions.updatedAt })
      .from(schema.revenueActions).where(and(eq(schema.revenueActions.tenantId, user.tenantId), inArray(schema.revenueActions.status, [...WAITING]))),
    loadProviderFacts(user.tenantId),
    poche ? 0 : ingestionErrorCount(user.tenantId),
    poche ? [] : reservationsOverlapping(user.tenantId, monthPeriod(months[0]).from, monthPeriod(months[months.length - 1]).to),
    poche ? new Set<string>() : propertiesWithReservations(user.tenantId),
  ]);
  const s = summarizePortfolio(props, opps as InboxItem[], acts, today);
  const pname = new Map(props.map((p) => [p.id, p.name]));
  const sortedActs = [...acts].sort((a, b) => +b.updatedAt - +a.updatedAt);
  const waiting = sortedActs.slice(0, 10);
  // code du dossier de chaque action en attente, pour y mener directement
  const codes = new Map((waiting.length ? await db.select({ id: schema.opportunities.id, code: schema.opportunities.code }).from(schema.opportunities).where(and(eq(schema.opportunities.tenantId, user.tenantId), inArray(schema.opportunities.id, waiting.map((a) => a.opportunityId)))) : []).map((o) => [o.id, o.code]));
  // occupation des trois derniers mois complets, tous logements observés confondus
  const resasByProperty = groupByProperty(resas); // un seul regroupement pour l'occupation et le net
  const occ = portfolioOccupation(props, resasByProperty, months, withHistory);
  // revenu net et Net RevPAN sur exactement les mêmes mois et les mêmes logements que l'occupation (fonctions de metrics/kpi.ts)
  const net = portfolioNet(props, resasByProperty, months, withHistory);
  const periode = `du ${fmtDate(net.period.from)} au ${fmtDate(periodLastDay(net.period))}`;
  const dash = <Vq>—</Vq>;
  const netWhy = net.status === "NO_HISTORY" ? "Aucun historique de réservations lu" : net.status === "NONE" ? "Aucune nuit vendue sur la période" : net.status === "UNKNOWN" ? "Commission inconnue sur toutes les nuits vendues" : "";
  const capped = opps.length >= 200; // listOpportunities plafonne à 200 dossiers
  const kill = (["superhote", "pricelabs"] as const).some((p) => facts[p].killSwitch);

  if (props.length === 0) {
    return (
      <Page title="Tableau de bord" sub="Portefeuille" crumbs={[{ label: "Tableau de bord" }]}>
        <div className="page-head"><h1>Votre portefeuille est vide</h1><p>Le tableau de bord se remplit dès le premier logement.</p></div>
        <div className="empty"><h3>Aucun logement</h3>{can(user.role, "property.manage") ? <><p style={{ marginBottom: 16 }}>Ajoutez votre premier logement pour commencer.</p><Link className="btn btn-primary" href="/logements/nouveau">Ajouter un logement</Link></> : <p>{denyMessage(user.role, "property.manage")}</p>}</div>
      </Page>
    );
  }
  if (poche) {
    const [review, alerts, trends] = await Promise.all([lastReview(user.tenantId), openAlertCount(user.tenantId), monthTrends(user.tenantId, props.map((p) => p.id))]);
    return (
      <Page title="Tableau de bord" sub={review ? `Revue du ${fmtDateTime(review.startedAt)}` : "Aucune revue encore lancée"} crumbs={[{ label: "Tableau de bord" }]}>
        <PocketHome summary={s} priority={opps.find((o) => pname.has(o.propertyId)) ?? null} trends={trends} alerts={alerts} today={today} kill={kill} capped={capped} />
      </Page>
    );
  }
  return (
    <Page title="Tableau de bord" sub={`${s.properties} logement${s.properties > 1 ? "s" : ""}`} crumbs={[{ label: "Tableau de bord" }]}>
      <div className="page-head">
        <h1>{s.open === 0 ? "Rien à arbitrer sur le portefeuille" : `${s.open} situation${s.open > 1 ? "s" : ""} à arbitrer sur ${s.properties} logement${s.properties > 1 ? "s" : ""}`}</h1>
        {capped && <Banner role="tech" title="Portefeuille volumineux" style={{ marginBottom: 14 }}>Les listes sont limitées à 200 dossiers : les totaux ci-dessous peuvent être partiels.</Banner>}
        <p>Vue d'ensemble : ce qui attend une décision, ce qui attend une exécution ou une vérification, et l'état des connexions. Chaque chiffre mène à la liste qui le détaille.</p>
      </div>
      {kill && <Banner role="attention" title="Coupe-circuit actif" style={{ marginBottom: 14 }}>L'écriture automatique par API est bloquée sur au moins une intégration. <Link href="/integrations">Voir les intégrations</Link></Banner>}

      <section className="section" aria-labelledby="pf-decider">
        <h2 id="pf-decider">À décider</h2>
        <div className="synth" data-testid="pf-decider">
          <Link href="/" className="metric-link"><Metric label="Situations ouvertes" value={s.open} source="Ouvrir la boîte d'opportunités" /></Link>
          <Link href="/?u=veto" className="metric-link"><Metric label="Sous veto" value={s.vetoes} tone={s.vetoes ? "veto" : undefined} source="Décision économique bloquée" /></Link>
          <Link href="/?u=urgent" className="metric-link"><Metric label="Séjours urgents" value={s.urgent} source="En cours ou sous 14 jours" /></Link>
          <Link href="/?u=renforcee" className="metric-link"><Metric label="Validation renforcée" value={s.reinforced} source="L'auditeur demande un commentaire" /></Link>
        </div>
      </section>

      <section className="section" aria-labelledby="pf-actions">
        <h2 id="pf-actions">Actions en attente</h2>
        <div className="synth synth-fit" data-testid="pf-actions">
          <Metric label="À exécuter" value={s.actions.toExecute} source="Approuvées, pas encore appliquées" />
          <Metric label="À vérifier" value={s.actions.toVerify} source="Exécutées, relecture externe attendue" />
          <Metric label="En échec" value={s.actions.failed} tone={s.actions.failed ? "veto" : undefined} source="Exécution ou vérification échouée" />
        </div>
        {sortedActs.length > waiting.length && <p className="foot" style={{ margin: "10px 0 0" }}>Et {sortedActs.length - waiting.length} autre{sortedActs.length - waiting.length > 1 ? "s" : ""} action{sortedActs.length - waiting.length > 1 ? "s" : ""} en attente : les plus récentes sont listées.</p>}
        {waiting.length === 0 ? <p className="muted" style={{ margin: "10px 0 0" }}>Aucune action n'attend d'exécution ni de vérification.</p> : (
          <ul className="timeline" style={{ marginTop: 12 }}>{waiting.map((a) => (
            <li key={a.opportunityId + a.status}><span className={`tl-dot ${a.status === "FAILED" ? "is-attention" : "is-tech"}`} aria-hidden="true" /><div>
              <span className="tl-when">{pname.get(a.propertyId) ?? "Logement"} · {fmtDateTime(a.updatedAt)}</span>
              <p className="tl-what">{codes.get(a.opportunityId) ? <Link href={`/dossier/${codes.get(a.opportunityId)}`}>{a.label}</Link> : a.label}</p>
              <p className="tl-who"><State role={a.status === "FAILED" ? "attention" : "tech"}>{STATE_LABEL[a.status as ActionState]}</State></p></div></li>
          ))}</ul>
        )}
      </section>

      <section className="section" aria-labelledby="pf-logements">
        <h2 id="pf-logements">Logements</h2>
        <p className="section-note">Classés : veto d'abord, puis urgence, puis nombre de situations ouvertes. Revenu net : {periode}. « — » : inconnu (pas d'historique, aucune nuit vendue ou commission inconnue).</p>
        <div className="table-wrap"><table className="econ" data-testid="pf-logements">
          <thead><tr><th scope="col">Logement</th><th scope="col">État</th><th scope="col" className="num">Ouvertes</th><th scope="col" className="num">Veto</th><th scope="col" className="num">Urgentes</th><th scope="col" className="num">Revenu net · 3 mois</th></tr></thead>
          <tbody>{s.rows.map((r) => { const [label] = STATUS[r.status] ?? STATUS.ONBOARDING; return (
            <tr key={r.id}><th scope="row"><Link href={`/logements/${r.id}`}>{r.name}</Link>{r.isDemo && <span className="src">démonstration</span>}</th><td>{label}</td>
              <td className="num">{r.open > 0 ? <Link href={`/?p=${r.id}`}>{r.open}</Link> : 0}</td><td className="num">{r.vetoes > 0 ? <Link href={`/?p=${r.id}&u=veto`}>{r.vetoes}</Link> : 0}</td><td className="num">{r.urgent > 0 ? <Link href={`/?p=${r.id}&u=urgent`}>{r.urgent}</Link> : 0}</td>
              <td className="num" data-testid="pf-net">{(() => {
                const n = net.byProperty[r.id];
                if (n?.netCents != null) return <>{euro(n.netCents)}{n.status === "PARTIAL" && <span className="muted"> · partiel</span>}</>;
                // motif court en texte visible (lisible au toucher et au lecteur d'écran), jamais dans un simple title
                const why = r.status === "ONBOARDING" ? "Logement en saisie : non observé" : !n ? "Aucun historique lu" : n.status === "NONE" ? "Aucune nuit vendue" : "Commission inconnue";
                return <><span role="img" aria-label="Revenu net inconnu"><Vq>—</Vq></span><small className="muted" data-testid="pf-net-why" style={{ display: "block" }}>{why}</small></>;
              })()}</td></tr>
          ); })}</tbody></table></div>
      </section>

      <section className="section" aria-labelledby="pf-kpi">
        <h2 id="pf-kpi">Performance récente</h2>
        <div className="synth synth-fit" data-testid="pf-kpi">
          <Metric label="Occupation · 3 derniers mois" value={occ.rate !== null ? pct(occ.rate) : <Vq>inconnue</Vq>} source={occ.rate !== null ? `${occ.nights} nuits vendues sur ${occ.available} disponibles · ${occ.properties} logement${occ.properties > 1 ? "s" : ""} avec historique` : "Aucun historique de réservations lu"} />
          <Metric label={<><Term id="revenu-net">Revenu net</Term> · 3 derniers mois</>} value={net.netCents !== null ? <>{euro(net.netCents)}{net.status === "PARTIAL" && <span className="muted"> · partiel</span>}</> : dash}
            source={net.netCents !== null ? `${periode} · ${net.properties} logement${net.properties > 1 ? "s" : ""}${net.status === "PARTIAL" ? ` · commission inconnue sur certaines nuits vendues (${net.incomplete} logement${net.incomplete > 1 ? "s" : ""}), net sous-évalué` : ""}` : `${periode} · ${netWhy}`} />
          <Metric label={<><Term id="revpar">Net RevPAN</Term> · 3 derniers mois</>} value={net.netRevpanCents !== null ? euro(net.netRevpanCents) : dash}
            source={net.netRevpanCents !== null ? `${periode} · revenu net total ÷ ${net.availableNights} nuits disponibles` : `${periode} · ${net.status === "PARTIAL" ? "Inconnu tant que le net n'est pas connu pour toutes les nuits vendues" : netWhy}`} />
        </div>
        <p className="foot">Période : {periode}, les trois derniers mois complets, la même pour l'occupation, le revenu net et le Net RevPAN. Revenu net = hébergement après remises, moins commissions et frais de paiement, hors ménage et taxes de séjour ; Net RevPAN = revenu net total ÷ nuits disponibles totales. Le détail par logement et la tendance sont dans chaque fiche logement. <Link href="/bilan">Bilan mensuel</Link> · <Link href="/rapports">Rapports mensuels</Link></p>
      </section>

      <section className="section" aria-labelledby="pf-integr">
        <h2 id="pf-integr">Santé des intégrations</h2>
        <div className="table-wrap"><table className="econ" data-testid="pf-integrations">
          <thead><tr><th scope="col">Intégration</th><th scope="col">État</th><th scope="col">Dernière synchronisation</th></tr></thead>
          <tbody>{(["superhote", "pricelabs"] as const).map((p) => { const f = facts[p]; const [label, role] = ST[providerStatus(p, f)]; return (
            <tr key={p}><th scope="row">{PROVIDER_INFO[p].name}</th><td><State role={f.killSwitch ? "attention" : role}>{f.killSwitch ? "Coupe-circuit actif" : label}</State></td><td>{f.lastSyncAt ? fmtDateTime(f.lastSyncAt) : <Vq>aucune</Vq>}</td></tr>
          ); })}</tbody></table></div>
        <p className="foot">{ingestErrors > 0 ? <><State role="attention">{ingestErrors} erreur{ingestErrors > 1 ? "s" : ""} d'ingestion SuperHote</State> <Link href="/integrations/erreurs">Les examiner</Link></> : "Aucune erreur d'ingestion SuperHote en attente."} <Link href="/integrations">Détail des intégrations</Link></p>
      </section>
    </Page>
  );
}
