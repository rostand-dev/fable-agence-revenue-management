import { ActionScope } from "@/components/pending";
import Link from "next/link";
import { benchModelAction, decidePriceAction } from "@/app/actions/llm";
import { CapBanner } from "@/components/CapBanner";
import { ActionForm, Submit } from "@/components/forms";
import { GetForm } from "@/components/GetForm";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Banner, Recap, State, Vq } from "@/components/ui";
import { PROVIDER_LABEL } from "@/lib/agents/owner-keys";
import { PROVIDERS } from "@/lib/llm-registry/catalog";
import { requireUser } from "@/lib/auth";
import { fmtDateTime } from "@/lib/dates";
import { isLlmAdmin } from "@/lib/llm-registry/admin";
import { BENCH_HOURLY_LIMIT, BENCH_MODEL_COOLDOWN_MIN, QUALIFY_THRESHOLD, TASK_LABELS } from "@/lib/llm-registry/bench";
import { fmtEur } from "@/lib/llm-registry/cap-message";
import { getCapState, usdToEur } from "@/lib/llm-registry/cap-state";
import { modelsOverview, MODEL_STATE_LABEL, type ModelRow, type ModelState } from "@/lib/llm-registry/overview";
import type { PriceEntry } from "@/lib/llm-registry/prices";
import { activeFilters, facetCounts, filterRows, hrefFor, PAGE_SIZES, pageNumbers, paginate, parseQuery, SORTS, sortRows, STATES, TIERS, type CatalogueQuery } from "@/lib/llm-registry/catalogue-view";

export const metadata = { title: "Catalogue des modèles" };

const ROLE: Record<ModelState, "sain" | "tech" | "attention" | "neutre"> = { qualifie: "sain", disponible: "tech", prix_a_verifier: "attention", deprecie: "attention", indisponible: "neutre" };
const TIER = { eco: "Économique", intermediaire: "Intermédiaire", premium: "Premium" } as const;
const usd = (v: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(v);
const price = (p: PriceEntry) => `${usd(p.inputPerMtok)} entrée · ${usd(p.outputPerMtok)} sortie`;

function ModelCard({ r, admin, back }: { r: ModelRow; admin: boolean; back: string }) {
  const m = r.model, bench = r.benchEstimateUsd;
  return (
    <ActionScope as="article" className="stratum" id={`m-${m.modelId}`} data-testid={`model-${m.modelId}`} data-state={r.state} style={{ scrollMarginTop: 80 }}>
      <header>
        <h3>{m.label}</h3><span className="metric-source">{PROVIDER_LABEL[m.provider]} · {TIER[m.tier]}</span>
        <span style={{ marginLeft: "auto" }}><State role={ROLE[r.state]}>{r.state === "qualifie" && <span aria-hidden="true">✓ </span>}{MODEL_STATE_LABEL[r.state]}</State></span>
      </header>
      <div className="stratum-body">
        <Recap rows={[
          ["Qualification", r.tasksTotal === 0 ? <Vq kind="nonchiffrable">aucune tâche concernée</Vq> : `${r.tasksQualified} tâche${r.tasksQualified > 1 ? "s" : ""} qualifiée${r.tasksQualified > 1 ? "s" : ""} sur ${r.tasksTotal}${r.tasksSuspended ? ` · ${r.tasksSuspended} suspendue${r.tasksSuspended > 1 ? "s" : ""}` : ""}`],
          ["Prix validé ($ par million de jetons)", r.price ? price(r.price) : <Vq>inconnu : le modèle n'est pas routé</Vq>],
        ]} />
        <details data-testid="details-modele" style={{ margin: "10px 0 0" }}>
          <summary style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center", gap: 8, textDecoration: "underline" }}>Détails du modèle</summary>
          <Recap rows={[
            ["Identifiant", m.modelId, true],
            ["Votre clé", r.hasKey ? (r.available ? "Le modèle figure dans la liste" : <Vq>absent de la liste de votre clé</Vq>) : <Vq>pas de clé {PROVIDER_LABEL[m.provider]}</Vq>],
            ["Cycle de vie", r.lifecycle === "UNKNOWN" ? <Vq>pas encore relevé</Vq> : r.lifecycle === "ACTIVE" ? "Actif" : r.lifecycle === "DEPRECATED" ? `Déprécié${r.retiresAt ? ` · retrait le ${fmtDateTime(r.retiresAt)}` : ""}` : r.lifecycle === "RETIRED" ? "Retiré" : "Plus listé par le fournisseur"],
            ["Dernière évaluation", r.evaluatedAt ? fmtDateTime(r.evaluatedAt) : <Vq>jamais évalué</Vq>],
          ]} />
        </details>
        {r.suspensions.length > 0 && (
          <details data-testid="suspensions" style={{ margin: "10px 0 0" }}>
            <summary style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center", gap: 8, textDecoration: "underline" }}><span aria-hidden="true" className="suspension-arrow" />Pourquoi {r.suspensions.length > 1 ? `${r.suspensions.length} tâches sont suspendues` : "une tâche est suspendue"}</summary>
            <ul className="muted" style={{ margin: "6px 0 0", paddingLeft: 18, overflowWrap: "anywhere" }}>
              {r.suspensions.map((x) => (
                <li key={x.task} style={{ margin: "0 0 8px" }}>
                  <strong>{TASK_LABELS[x.task] ?? x.task}</strong>
                  {x.ok !== null && x.total !== null ? ` : ${x.ok} cas réussi${x.ok > 1 ? "s" : ""} sur ${x.total}` : x.reason ? ` : ${x.reason}` : ""}
                  {x.failures.length > 0 && <> ; échecs : {x.failures.map((f) => `${f.count} × ${f.label}`).join(", ")}</>}
                  {x.sample && <><br />Exemple{x.failures[0] ? ` (${x.failures[0].label})` : ""} : {x.sample}</>}
                </li>
              ))}
            </ul>
          </details>
        )}
        {r.pending && (
          <div data-testid="price-pending">
            <Banner role="attention" title="Nouveau prix détecté : à valider">
              <p style={{ margin: 0 }}>{r.price ? <>Le prix passerait de <strong>{price(r.price)}</strong> à <strong>{price(r.pending)}</strong>.</> : <>Premier prix relevé : <strong>{price(r.pending)}</strong>.</>} Tant qu'il n'est pas validé, il ne sert à aucun calcul de coût ni de plafond.</p>
            </Banner>
            {admin ? (
              <ActionForm action={decidePriceAction} hidden={{ modelId: m.modelId, snapshotId: r.pendingId ?? "", retour: back }} style={{ marginTop: 10 }}>
                <div className="btn-row">
                  <Submit name="decision" value="valider" icon="check" pendingLabel="Validation…">Valider le nouveau prix</Submit>
                  <Submit name="decision" value="refuser" className="btn btn-ghost" icon="cross" pendingLabel="Refus…">Refuser</Submit>
                </div>
              </ActionForm>
            ) : <p className="muted" style={{ margin: "10px 0 0" }}>La validation est réservée à l'exploitant de la plateforme : ce prix est partagé par tous les comptes.</p>}
          </div>
        )}
        {r.hasKey && r.available && r.tasksTotal > 0 && r.state !== "deprecie" && r.state !== "prix_a_verifier" && (
          <ActionForm action={benchModelAction} hidden={{ modelId: m.modelId }}>
            <p className="muted" style={{ margin: "0 0 10px" }}>
              Le test appelle ce modèle avec <strong>votre clé</strong> sur des cas synthétiques (aucune donnée de logement n'est envoyée) : {r.benchCalls} appel{r.benchCalls > 1 ? "s" : ""}, seuil de qualification {Math.round(QUALIFY_THRESHOLD * 100)} %.{" "}
              {bench === null ? <strong>Coût non chiffrable : le prix est inconnu, le test est refusé.</strong> : <>Coût estimé : <strong data-testid="bench-estimate">≈ {fmtEur(usdToEur(bench))}</strong> (au plus {fmtEur(usdToEur(r.benchMaxUsd ?? bench))} si des corrections sont nécessaires), compté dans votre plafond.</>}{admin && <>{" "}Si le fournisseur limite le débit de votre offre, le test patiente puis reprend ; il s'arrête au bout de 10 minutes au plus.</>}
            </p>
            {admin ? <Submit className="btn" icon="signal" pendingLabel="Test en cours (de quelques minutes à dix minutes)…">Tester ce modèle</Submit> : <span className="muted">Le lancement d'un test est réservé à l'exploitant de la plateforme : son verdict est partagé par tous les comptes.</span>}
          </ActionForm>
        )}
      </div>
    </ActionScope>
  );
}

/** Rangée de pastilles d'un filtre : « Tous », puis chaque valeur avec son compteur ; cliquer la valeur active retire le filtre. */
function FacetChips({ label, q, field, options }: { label: string; q: CatalogueQuery; field: "fournisseur" | "etat" | "niveau"; options: { value: string; label: string; count: number }[] }) {
  const current = q[field];
  return (
    <div className="cat-facet" role="group" aria-label={label} data-testid={`filtre-${field}`}>
      <span className="cat-facet-label">{label}</span>
      <div className="filters cat-chips">
        <Link className="chip" href={hrefFor(q, { [field]: "" })} aria-current={!current ? "true" : undefined} scroll={false}>Tous</Link>
        {options.filter((o) => o.count > 0 || o.value === current).map((o) => (
          <Link key={o.value} className="chip" href={hrefFor(q, { [field]: o.value === current ? "" : o.value } as Partial<CatalogueQuery>)} aria-current={o.value === current ? "true" : undefined} scroll={false} data-testid={`puce-${field}-${o.value}`}>{o.label} <span className="cat-count">{o.count}</span></Link>
        ))}
      </div>
    </div>
  );
}

export default async function Catalogue({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const prix = typeof raw.prix === "string" ? raw.prix : undefined;
  const q = parseQuery(raw);
  const user = await requireUser();
  const admin = isLlmAdmin(user.email);
  const [cap, rows] = await Promise.all([getCapState(user.tenantId), modelsOverview(user.tenantId)]);
  const count = (s: ModelState) => rows.filter((r) => r.state === s).length;
  const filtered = sortRows(filterRows(rows, q), q.tri);
  const info = paginate(filtered.length, q.page, q.taille);
  const shown = filtered.slice(info.from === 0 ? 0 : info.from - 1, info.to);
  const counts = facetCounts(rows, q);
  const nbFilters = activeFilters(q);
  const here = { ...q, page: info.page };
  // adresse conservée pour revenir au même endroit après une décision de prix
  const back = hrefFor(q, { page: info.page }).split("?")[1] ?? "";
  return (
    <Page title="Catalogue des modèles" sub="Disponibilité, prix et qualification" crumbs={[{ label: "Paramètres", href: "/parametres" }, { label: "IA & modèles", href: "/modeles" }, { label: "Catalogue" }]}>
      <p style={{ margin: "0 0 16px" }}><Link className="btn btn-ghost btn-sm" href="/modeles"><Icon name="back" />Retour à IA &amp; modèles</Link></p>
      <div className="page-head"><h1>Catalogue des modèles</h1><p>Le routeur choisit, parmi vos fournisseurs, le modèle le moins cher qui convient à chaque tâche. Un choix manuel fait dans « Agents » prime toujours.</p></div>
      {(prix === "valide" || prix === "refuse") && <div data-testid="prix-decide" style={{ margin: "0 0 16px" }}><Banner role="sain" title={prix === "valide" ? "Nouveau prix validé" : "Changement de prix refusé : l'ancien prix reste en vigueur"} /></div>}
      <CapBanner cap={cap} />

      <section className="section" id="modeles" data-testid="liste-modeles" style={{ marginTop: 0 }}>
        <h2>Modèles du catalogue</h2>
        <p className="section-note" data-testid="modeles-synthese">
          {count("qualifie")} qualifié{count("qualifie") > 1 ? "s" : ""} · {count("disponible")} disponible{count("disponible") > 1 ? "s" : ""} · {count("prix_a_verifier")} au prix à vérifier · {count("deprecie")} déprécié{count("deprecie") > 1 ? "s" : ""} ou retiré{count("deprecie") > 1 ? "s" : ""} · {count("indisponible")} non disponible{count("indisponible") > 1 ? "s" : ""} avec vos clés.
          {" "}Le routeur n'utilise un modèle que s'il est qualifié pour la tâche, au prix validé, et présent dans la liste de votre clé. Un test coûte : au plus un par modèle toutes les {BENCH_MODEL_COOLDOWN_MIN} minutes et {BENCH_HOURLY_LIMIT} par heure.
          {" "}Les clés se saisissent dans <Link href="/modeles/cles">Clés fournisseurs</Link>.
        </p>

        <GetForm action="/modeles/catalogue" className="inbox-filters cat-search" data-testid="catalogue-filtres" aria-label="Rechercher et trier les modèles">
          {q.fournisseur && <input type="hidden" name="fournisseur" value={q.fournisseur} />}
          {q.etat && <input type="hidden" name="etat" value={q.etat} />}
          {q.niveau && <input type="hidden" name="niveau" value={q.niveau} />}
          {q.taille !== 12 && <input type="hidden" name="taille" value={q.taille} />}
          <label>Rechercher un modèle
            <input type="search" name="q" defaultValue={q.q} maxLength={60} placeholder="Nom, identifiant ou fournisseur" autoComplete="off" enterKeyHint="search" />
          </label>
          <label>Tri
            <select name="tri" defaultValue={q.tri}>{SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <div className="inbox-filters-actions">
            <Submit className="btn btn-primary btn-sm" pendingLabel="Application…">Appliquer</Submit>
            {(nbFilters > 0 || q.tri !== "etat") && <Link className="btn btn-ghost btn-sm" href={hrefFor({ ...q, q: "", fournisseur: "", etat: "", niveau: "", tri: "etat" })} data-testid="catalogue-effacer">Tout effacer</Link>}
          </div>
        </GetForm>

        <FacetChips label="Fournisseur" q={q} field="fournisseur" options={PROVIDERS.map((p) => ({ value: p, label: PROVIDER_LABEL[p], count: counts.fournisseur[p] }))} />
        <FacetChips label="État" q={q} field="etat" options={STATES.map((e) => ({ value: e, label: MODEL_STATE_LABEL[e], count: counts.etat[e] }))} />
        <FacetChips label="Niveau" q={q} field="niveau" options={TIERS.map((n) => ({ value: n, label: TIER[n], count: counts.niveau[n] }))} />

        <p className="muted" id="resultats" role="status" aria-live="polite" data-testid="catalogue-resultats" style={{ margin: "4px 0 12px", scrollMarginTop: 80 }}>
          {filtered.length === 0 ? "Aucun modèle ne correspond." : info.pages > 1 ? `Modèles ${info.from} à ${info.to} sur ${filtered.length}` : `${filtered.length} modèle${filtered.length > 1 ? "s" : ""}`}
          {filtered.length !== rows.length && ` (${rows.length} au catalogue)`}
        </p>

        {filtered.length === 0 ? (
          <div data-testid="catalogue-vide" style={{ padding: 20, border: "1px dashed var(--line-strong)", borderRadius: 12 }}>
            <p style={{ margin: "0 0 12px" }}>Aucun modèle ne correspond à votre recherche ou à vos filtres.</p>
            <div className="btn-row">
              <Link className="btn btn-sm" href={hrefFor({ ...q, q: "", fournisseur: "", etat: "", niveau: "" })}>Tout effacer</Link>
              {!rows.some((r) => r.hasKey) && <Link className="btn btn-ghost btn-sm" href="/modeles/cles">Saisir une clé fournisseur</Link>}
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16 }}>
            {shown.map((r) => <ModelCard key={r.model.modelId} r={r} admin={admin} back={back} />)}
          </div>
        )}

        {(info.pages > 1 || filtered.length > PAGE_SIZES[0]) && (
          <nav className="cat-pager" aria-label="Pagination du catalogue" data-testid="catalogue-pagination">
            {info.pages > 1 && (
              <div className="cat-pages">
                {info.page > 1 ? <Link className="btn btn-ghost btn-sm" rel="prev" href={hrefFor(here, { page: info.page - 1 }, {}, "resultats")}>Précédent</Link> : <span className="btn btn-ghost btn-sm" role="link" aria-disabled="true">Précédent</span>}
                {pageNumbers(info.page, info.pages).map((n, i) => n === null ? <span key={`t${i}`} aria-hidden="true">…</span> : <Link key={n} className="chip" href={hrefFor(here, { page: n }, {}, "resultats")} aria-current={n === info.page ? "page" : undefined} aria-label={`Page ${n}`}>{n}</Link>)}
                {info.page < info.pages ? <Link className="btn btn-ghost btn-sm" rel="next" href={hrefFor(here, { page: info.page + 1 }, {}, "resultats")}>Suivant</Link> : <span className="btn btn-ghost btn-sm" role="link" aria-disabled="true">Suivant</span>}
              </div>
            )}
            <div className="cat-size" role="group" aria-label="Modèles par page">
              <span className="muted">Par page</span>
              {PAGE_SIZES.map((n) => <Link key={n} className="chip" href={hrefFor(q, { taille: n })} aria-current={n === q.taille ? "true" : undefined} scroll={false}>{n}</Link>)}
            </div>
          </nav>
        )}
      </section>
    </Page>
  );
}
