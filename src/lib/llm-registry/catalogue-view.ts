/**
 * Vue du Catalogue des modèles : recherche, filtres (fournisseur, état, niveau), tri et pagination, pilotés par l'adresse de la page.
 * Pur : aucune base, aucun réseau. La page n'affiche que le résultat ; les liens conservent toujours les filtres en cours.
 */
import { PROVIDERS, TIER_RANK, type ProviderKey, type Tier } from "./catalog";
import type { ModelRow, ModelState } from "./overview";

export const CATALOGUE_PATH = "/modeles/catalogue";
export const STATES: readonly ModelState[] = ["prix_a_verifier", "qualifie", "disponible", "indisponible", "deprecie"];
export const TIERS: readonly Tier[] = ["eco", "intermediaire", "premium"];
export const SORTS = [["etat", "État (à traiter d'abord)"], ["fournisseur", "Fournisseur"], ["prix", "Prix d'entrée croissant"], ["evaluation", "Dernière évaluation"]] as const;
export type SortKey = (typeof SORTS)[number][0];
export const PAGE_SIZES = [6, 12, 24] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_SIZE: PageSize = 12;

export type CatalogueQuery = { q: string; fournisseur: ProviderKey | ""; etat: ModelState | ""; niveau: Tier | ""; tri: SortKey; page: number; taille: PageSize };
export const DEFAULT_QUERY: CatalogueQuery = { q: "", fournisseur: "", etat: "", niveau: "", tri: "etat", page: 1, taille: DEFAULT_SIZE };

type Raw = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Lit les paramètres d'adresse ; toute valeur inconnue ou hors limites retombe sur la valeur par défaut (jamais d'erreur). */
export function parseQuery(raw: Raw): CatalogueQuery {
  const f = one(raw.fournisseur), e = one(raw.etat), n = one(raw.niveau), t = one(raw.tri), p = Number(one(raw.page)), s = Number(one(raw.taille));
  return {
    q: one(raw.q).trim().slice(0, 60),
    fournisseur: (PROVIDERS as readonly string[]).includes(f) ? (f as ProviderKey) : "",
    etat: (STATES as readonly string[]).includes(e) ? (e as ModelState) : "",
    niveau: (TIERS as readonly string[]).includes(n) ? (n as Tier) : "",
    tri: SORTS.some(([k]) => k === t) ? (t as SortKey) : "etat",
    page: Number.isInteger(p) && p >= 1 ? Math.min(p, 999) : 1,
    taille: (PAGE_SIZES as readonly number[]).includes(s) ? (s as PageSize) : DEFAULT_SIZE,
  };
}

/** Adresse de la page pour une requête : les valeurs par défaut sont omises ; changer un filtre ramène à la page 1. */
export function hrefFor(q: CatalogueQuery, patch: Partial<CatalogueQuery> = {}, extra: Record<string, string> = {}, hash = ""): string {
  const n: CatalogueQuery = { ...q, ...patch, page: "page" in patch ? patch.page! : 1 };
  const sp = new URLSearchParams();
  if (n.q) sp.set("q", n.q);
  if (n.fournisseur) sp.set("fournisseur", n.fournisseur);
  if (n.etat) sp.set("etat", n.etat);
  if (n.niveau) sp.set("niveau", n.niveau);
  if (n.tri !== DEFAULT_QUERY.tri) sp.set("tri", n.tri);
  if (n.taille !== DEFAULT_SIZE) sp.set("taille", String(n.taille));
  if (n.page > 1) sp.set("page", String(n.page));
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  const s = sp.toString();
  return `${CATALOGUE_PATH}${s ? "?" + s : ""}${hash ? "#" + hash : ""}`;
}

/** Nombre de filtres actifs (la recherche compte ; le tri et la taille de page non). */
export const activeFilters = (q: CatalogueQuery) => [q.q, q.fournisseur, q.etat, q.niveau].filter(Boolean).length;

/** Texte sans accents ni majuscules, pour une recherche tolérante. */
export const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

type Row = Pick<ModelRow, "model" | "state" | "price" | "evaluatedAt">;
type Facet = "fournisseur" | "etat" | "niveau";

/** Filtre les lignes ; `skip` ignore un filtre (pour compter les valeurs d'un filtre comme s'il n'était pas posé). */
export function filterRows<T extends Row>(rows: readonly T[], q: CatalogueQuery, skip?: Facet): T[] {
  // tous les mots saisis doivent se retrouver (dans n'importe quel ordre) : « haiku anthropic » ou « claude 5.5 » trouvent leur modèle
  const words = normalize(q.q).split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const hay = normalize(`${r.model.label} ${r.model.modelId} ${r.model.provider}`);
    return words.every((w) => hay.includes(w));
  }).filter((r) =>
    (skip === "fournisseur" || !q.fournisseur || r.model.provider === q.fournisseur) &&
    (skip === "etat" || !q.etat || r.state === q.etat) &&
    (skip === "niveau" || !q.niveau || r.model.tier === q.niveau));
}

/** Compteurs de chaque valeur de filtre : les autres filtres et la recherche s'appliquent, le filtre compté non. */
export function facetCounts(rows: readonly Row[], q: CatalogueQuery) {
  const count = <K extends string>(facet: Facet, keys: readonly K[], get: (r: Row) => string) => {
    const base = filterRows(rows, q, facet), out = {} as Record<K, number>;
    for (const k of keys) out[k] = base.filter((r) => get(r) === k).length;
    return out;
  };
  return {
    fournisseur: count("fournisseur", PROVIDERS, (r) => r.model.provider),
    etat: count("etat", STATES, (r) => r.state),
    niveau: count("niveau", TIERS, (r) => r.model.tier),
  };
}

/** Tri stable : le critère choisi, puis fournisseur, niveau et nom pour départager. */
export function sortRows<T extends Row>(rows: readonly T[], tri: SortKey): T[] {
  const prov = (r: Row) => PROVIDERS.indexOf(r.model.provider);
  const tie = (a: Row, b: Row) => prov(a) - prov(b) || TIER_RANK[a.model.tier] - TIER_RANK[b.model.tier] || a.model.label.localeCompare(b.model.label, "fr");
  const cmp: Record<SortKey, (a: Row, b: Row) => number> = {
    etat: (a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state),
    fournisseur: () => 0,
    prix: (a, b) => (a.price?.inputPerMtok ?? Infinity) - (b.price?.inputPerMtok ?? Infinity) || 0,
    evaluation: (a, b) => (b.evaluatedAt?.getTime() ?? -Infinity) - (a.evaluatedAt?.getTime() ?? -Infinity) || 0,
  };
  return [...rows].sort((a, b) => { const d = cmp[tri](a, b); return Number.isNaN(d) || d === 0 ? tie(a, b) : d; });
}

export type PageInfo = { page: number; pages: number; from: number; to: number; total: number };
/** Pagination : une page hors limites est ramenée à la dernière. `from` et `to` sont des positions 1-based (0 si aucun résultat). */
export function paginate(total: number, page: number, size: number): PageInfo {
  const pages = Math.max(1, Math.ceil(total / size)), p = Math.min(Math.max(1, page), pages);
  return { page: p, pages, from: total === 0 ? 0 : (p - 1) * size + 1, to: Math.min(total, p * size), total };
}

/** Numéros de page à afficher : première, dernière et voisines de la page courante, avec « … » (null) pour les trous. */
export function pageNumbers(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const out: (number | null)[] = [];
  for (const n of [...keep].sort((a, b) => a - b)) { const last = out[out.length - 1]; if (typeof last === "number" && n - last > 1) out.push(null); out.push(n); }
  return out;
}

/**
 * Adresse de retour après une décision de prix : les filtres en cours (relus et revalidés, donc jamais une adresse arbitraire),
 * la confirmation et l'ancre de la carte concernée.
 */
export function returnHref(rawQuery: string, prix: "valide" | "refuse", modelId: string): string {
  const sp = new URLSearchParams(rawQuery.replace(/^\?/, "").slice(0, 400));
  const q = parseQuery(Object.fromEntries(sp.entries()));
  return hrefFor(q, { page: q.page }, { prix }, /^[a-z0-9._-]{1,80}$/i.test(modelId) ? `m-${modelId}` : "");
}
