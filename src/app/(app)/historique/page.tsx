import { Submit } from "@/components/forms";
import { GetForm } from "@/components/GetForm";
import Link from "next/link";
import { Term } from "@/components/Term";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { PocketHistory } from "@/components/PocketHistory";
import { Banner, Metric, OppStatus, State, Vq } from "@/components/ui";
import { agentName } from "@/lib/agents/registry";
import { withTenant } from "@/db/tenant";
import { ACTOR_KINDS, isActorKind, listAuditEvents, parseDay } from "@/lib/audit/query";
import { AUDIT_CATEGORIES, AUDIT_CATEGORY_ORDER, auditLabel, isAuditCategory } from "@/lib/audit/types";
import { requireUser } from "@/lib/auth";
import { can, denyMessage, rolesWith, ROLE_LABEL } from "@/lib/rbac";
import { fmtDateTime, fmtDay } from "@/lib/dates";
import { STATE_LABEL, type ActionState } from "@/lib/engine/stateMachine";
import { signedEuro } from "@/lib/format";
import { OUTCOME } from "@/lib/labels";
import { listOpportunities, listProperties, recentDecisions } from "@/lib/queries";
import { getViewContext } from "@/lib/view-mode";

export const metadata = { title: "Historique" };

const PAGE = 30;
export default async function Historique({ searchParams }: { searchParams: Promise<{ cat?: string; apres?: string; de?: string; au?: string; qui?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const cat = isAuditCategory(sp.cat) ? sp.cat : undefined;
  let de = parseDay(sp.de), au = parseDay(sp.au);
  if (de && au && de > au) [de, au] = [au, de];
  const qui = isActorKind(sp.qui) ? sp.qui : undefined;
  const nbFiltres = [de, au, qui].filter(Boolean).length;
  const names = user.settings.agentNames ?? null;
  // US-084 : le journal d'audit est réservé à certains rôles ; la requête n'est même pas lancée pour les autres
  const canAudit = can(user.role, "audit.read");
  const view = await getViewContext();
  // mode poche : les dernières décisions seulement ; ni tableau, ni journal, ni leurs lectures
  if (view.mode === "poche") {
    const [props, decisions] = await Promise.all([listProperties(user.tenantId), recentDecisions(user.tenantId)]);
    return (
      <Page title="Historique" sub="Dernières décisions" crumbs={[{ label: "Historique" }]}>
        <PocketHistory decisions={decisions} names={new Map(props.map((p) => [p.id, p.name]))} audit={canAudit ? null : denyMessage(user.role, "audit.read")} journalReturn={`${view.current.split("#")[0]}#journal`} />
      </Page>
    );
  }
  const [props, opps, journal] = await Promise.all([listProperties(user.tenantId), listOpportunities(user.tenantId, ["DECIDED", "DEFERRED", "EXPIRED"]), canAudit ? withTenant(user.tenantId, (tx) => listAuditEvents(user.tenantId, { category: cat, from: de, to: au, actorKind: qui, limit: PAGE, cursor: sp.apres ?? null }, tx)) : Promise.resolve({ events: [], nextCursor: null as string | null })]);
  const events = journal.events;
  const href = (c?: string, apres?: string | null) => `/historique?${[c ? `cat=${c}` : "", de ? `de=${de}` : "", au ? `au=${au}` : "", qui ? `qui=${qui}` : "", apres ? `apres=${apres}` : ""].filter(Boolean).join("&")}#journal`;
  const pname = new Map(props.map((p) => [p.id, p.name]));
  const acts = opps.filter((o) => o.action).sort((a, b) => +b.action!.createdAt - +a.action!.createdAt);
  const measured = acts.filter((o) => o.action!.measurement);
  const count = (k: string) => measured.filter((o) => o.action!.measurement.outcome === k).length;
  const who = (actor: string) => actor.startsWith("agent:") ? agentName(actor.slice(6), names) : actor.startsWith("user:") ? "Vous" : actor === "demo" ? "Historique de démonstration" : "Système";
  return (
    <Page title="Historique" sub="Actions, mesures et journal d'audit" crumbs={[{ label: "Historique" }]}>
      <div className="page-head">
        <h1>Ce qui a été décidé, et ce que cela a produit</h1>
        <p>Chaque action garde son hypothèse, son exécution, sa vérification et son résultat mesuré. Exécuté, vérifié et réussi sont trois choses distinctes ; une réservation survenue après une action n'est pas présentée comme causée par elle.</p>
      </div>
      <div className="synth">
        <Metric label="Actions approuvées" value={acts.length} source="Toutes périodes" />
        <Metric label="Mesurées" value={measured.length} source={`${count("POSITIVE")} positive(s) · ${count("NEUTRAL")} neutre(s) · ${count("NEGATIVE")} négative(s) · ${count("INCONCLUSIVE")} non concluante(s)`} />
        <Metric label="Inactions retenues" value={opps.filter((o) => o.decision === "NO_ACTION").length} source="Ne rien faire est une décision" />
        <Metric label={<><Term id="effet-incremental">Effet incrémental</Term> attribué</>} value={<Vq>Inconnu</Vq>} source="Aucune période témoin : aucun gain n'est attribué" />
      </div>
      <section className="section">
        <h2>Actions et expériences</h2>
        <p className="section-note">Mémoire des playbooks : ce qui a été tenté, sur quel logement, avec quel résultat.</p>
        {acts.length === 0 ? <div className="empty"><h3>Aucune action</h3><p>Les actions approuvées apparaîtront ici avec leur mesure.</p></div> : (
          <div className="table-wrap"><table className="econ hist-actions">
            <thead><tr><th scope="col">Action</th><th scope="col">Logement</th><th scope="col">Playbook</th><th scope="col" className="num">Simulé</th><th scope="col">État</th><th scope="col">Résultat mesuré</th></tr></thead>
            <tbody>{acts.map((o) => { const a = o.action!, m = a.measurement; return (
              <tr key={a.id}><th scope="row"><Link href={`/dossier/${o.code}`}>{a.label}</Link><span className="src">{o.code} · {fmtDay(o.stayFrom)} → {fmtDay(o.stayTo)}</span></th>
                <td>{pname.get(o.propertyId)}</td><td>{o.playbook}</td>
                <td className="num sim-cell">{a.simulation.expectedDeltaCents === null ? "n. c." : signedEuro(a.simulation.expectedDeltaCents)}</td>
                <td>{STATE_LABEL[a.status as ActionState]}</td>
                <td>{m ? <><State role={OUTCOME[m.outcome]?.[1] ?? "neutre"}>{OUTCOME[m.outcome]?.[0] ?? m.outcome}</State><span className="src">{m.observed}</span></> : <Vq>pas encore mesuré</Vq>}</td></tr>
            ); })}</tbody></table></div>
        )}
      </section>
      <section className="section">
        <h2>Autres décisions</h2>
        <ul className="timeline">{opps.filter((o) => !o.action).slice(0, 20).map((o) => (
          <li key={o.id}><span className="tl-dot is-tech"><Icon name="dot" /></span><div><span className="tl-when">{o.code} · {fmtDateTime(o.createdAt)} · {pname.get(o.propertyId)}</span><p className="tl-what"><Link href={`/dossier/${o.code}`}>{o.title}</Link></p><p className="tl-who"><OppStatus status={o.status} decision={o.decision} /></p></div></li>
        ))}{opps.filter((o) => !o.action).length === 0 && <li><div><p className="tl-who">Aucune.</p></div></li>}</ul>
      </section>
      <section className="section" id="journal">
        <h2>Journal d'audit</h2>
        <p className="section-note">Journal en ajout seul : chaque approbation, exécution, vérification et changement de réglage y est inscrit au moment où il a lieu, et personne ne peut le modifier ni l'effacer, pas même l'application.</p>
        {!canAudit ? <div data-testid="journal-reserve"><Banner role="tech" icon="shield" title="Journal réservé">{denyMessage(user.role, "audit.read")} Il est lisible par : {rolesWith("audit.read").map((r) => ROLE_LABEL[r].toLowerCase()).join(", ")}.</Banner></div> : <>
        <div className="filters filters-scroll" role="group" aria-label="Filtrer le journal par famille">
          <Link className="chip" href={href()} aria-current={!cat ? "true" : undefined} scroll={false}>Tout</Link>
          {AUDIT_CATEGORY_ORDER.map((c) => <Link key={c} className="chip" href={href(c)} aria-current={cat === c ? "true" : undefined} scroll={false} title={AUDIT_CATEGORIES[c].hint}>{AUDIT_CATEGORIES[c].label}</Link>)}
        </div>
        <GetForm action="/historique#journal" className="inbox-filters" data-testid="journal-filtres" aria-label="Affiner le journal">
          {cat && <input type="hidden" name="cat" value={cat} />}
          <label>Du<input type="date" name="de" defaultValue={de ?? ""} max={au} /></label>
          <label>Au<input type="date" name="au" defaultValue={au ?? ""} min={de} /></label>
          <label>Auteur
            <select name="qui" defaultValue={qui ?? ""}><option value="">Tous</option>{Object.entries(ACTOR_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <div className="inbox-filters-actions">
            <Submit className="btn btn-primary btn-sm" pendingLabel="Application…">Appliquer</Submit>
            {nbFiltres > 0 && <Link className="btn btn-ghost btn-sm" href={cat ? `/historique?cat=${cat}#journal` : "/historique#journal"} data-testid="journal-reinit">Réinitialiser</Link>}
          </div>
        </GetForm>
        {events.length === 0 ? <div className="empty" style={{ marginTop: 14 }}><h3>Aucun événement</h3><p>{nbFiltres > 0 || cat ? "Aucun événement ne correspond à ces filtres. Ce n'est pas une confirmation que rien ne s'est passé : élargissez la période, la famille ou l'auteur." : "Les événements apparaîtront ici dès la première action."}</p></div> : (
          <ul className="timeline" style={{ marginTop: 14 }}>{events.map((e) => (
            <li key={e.id}><span className={`tl-dot ${e.type.includes("fail") || e.type.includes("rolled") ? "is-attention" : e.type.startsWith("action") ? "is-sain" : "is-tech"}`}><Icon name={e.type.startsWith("action") ? "check" : "dot"} /></span>
              <div><span className="tl-when" title={e.type}>{fmtDateTime(e.createdAt)} · {auditLabel(e.type)}</span><p className="tl-what">{e.summary}</p><p className="tl-who">{who(e.actor)}</p></div></li>
          ))}</ul>
        )}
        <div className="journal-nav">
          {sp.apres && <Link className="btn btn-ghost btn-sm" href={href(cat)} scroll={false}>Revenir aux plus récents</Link>}
          {journal.nextCursor && <Link className="btn btn-ghost btn-sm" href={href(cat, journal.nextCursor)} scroll={false}>Événements plus anciens</Link>}
        </div>
        </>}
      </section>
    </Page>
  );
}
