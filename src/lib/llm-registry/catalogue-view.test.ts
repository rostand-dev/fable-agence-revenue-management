import { describe, expect, it } from "vitest";
import { CATALOG } from "./catalog";
import { activeFilters, DEFAULT_QUERY, facetCounts, filterRows, hrefFor, normalize, pageNumbers, paginate, parseQuery, returnHref, sortRows } from "./catalogue-view";
import type { ModelRow, ModelState } from "./overview";

type Row = Pick<ModelRow, "price">;

const st: Record<string, ModelState> = { "claude-haiku-5-5": "qualifie", "claude-sonnet-5-5": "disponible", "gpt-6-luna": "prix_a_verifier", "gpt-6.1-terra": "indisponible", "mistral-small-2603": "deprecie" };
const price = (v: number): Row["price"] => ({ inputPerMtok: v, outputPerMtok: v * 5 }) as NonNullable<Row["price"]>;
const rows = CATALOG.map((m, i) => ({ model: m, state: st[m.modelId] ?? "indisponible", price: m.modelId === "claude-haiku-5-5" ? price(1) : m.modelId === "gpt-6-luna" ? price(0.2) : null, evaluatedAt: i === 1 ? new Date("2026-12-01") : i === 0 ? new Date("2026-12-03") : null }));
const Q = (o: Partial<typeof DEFAULT_QUERY> = {}) => ({ ...DEFAULT_QUERY, ...o });
const ids = (r: { model: { modelId: string } }[]) => r.map((x) => x.model.modelId);

describe("adresse de la page", () => {
  it("lit les paramètres ; une valeur inconnue ou hors limites retombe sur le défaut", () => {
    expect(parseQuery({})).toEqual(DEFAULT_QUERY);
    expect(parseQuery({ q: " haiku ", fournisseur: "openai", etat: "qualifie", niveau: "premium", tri: "prix", page: "3", taille: "6" })).toEqual({ q: "haiku", fournisseur: "openai", etat: "qualifie", niveau: "premium", tri: "prix", page: 3, taille: 6 });
    expect(parseQuery({ fournisseur: "x", etat: "y", niveau: "z", tri: "w", page: "-2", taille: "7" })).toEqual(DEFAULT_QUERY);
    expect(parseQuery({ page: "abc" }).page).toBe(1);
    expect([parseQuery({ page: "1.5" }).page, parseQuery({ page: "1e3" }).page, parseQuery({ page: "5000" }).page, parseQuery({ page: "0" }).page]).toEqual([1, 999, 999, 1]);
    expect(parseQuery({ q: "x".repeat(500) }).q).toHaveLength(60);
    expect(parseQuery({ fournisseur: ["anthropic", "openai"] }).fournisseur).toBe("anthropic");
  });
  it("les liens omettent les défauts et conservent les filtres ; changer un filtre ramène à la page 1", () => {
    expect(hrefFor(DEFAULT_QUERY)).toBe("/modeles/catalogue");
    const q = Q({ q: "claude", fournisseur: "anthropic", page: 2, taille: 6 });
    expect(hrefFor(q, { etat: "qualifie" })).toBe("/modeles/catalogue?q=claude&fournisseur=anthropic&etat=qualifie&taille=6");
    expect(hrefFor(q, { page: 3 })).toBe("/modeles/catalogue?q=claude&fournisseur=anthropic&taille=6&page=3");
    expect(hrefFor(q, { fournisseur: "" })).toBe("/modeles/catalogue?q=claude&taille=6");
    expect(hrefFor(Q(), {}, { prix: "valide" }, "m-x")).toBe("/modeles/catalogue?prix=valide#m-x");
  });
  it("activeFilters compte la recherche et les trois filtres, pas le tri", () => {
    expect(activeFilters(Q({ q: "a", etat: "qualifie", tri: "prix", taille: 6 }))).toBe(2);
  });
  it("l'adresse de retour reprend les filtres revalidés, jamais un texte arbitraire", () => {
    expect(returnHref("?fournisseur=openai&page=2", "valide", "gpt-6-luna")).toBe("/modeles/catalogue?fournisseur=openai&page=2&prix=valide#m-gpt-6-luna");
    expect(returnHref("etat=<script>&evil=1", "refuse", "../x")).toBe("/modeles/catalogue?prix=refuse");
    expect(returnHref("", "valide", "claude-haiku-5-5")).toBe("/modeles/catalogue?prix=valide#m-claude-haiku-5-5");
  });
});

describe("recherche et filtres", () => {
  it("la recherche ignore casse et accents et porte sur le nom, l'identifiant et le fournisseur", () => {
    expect(normalize("Économique ÉLÈVE")).toBe("economique eleve");
    expect(ids(filterRows(rows, Q({ q: "HAIKU" })))).toEqual(["claude-haiku-5-5"]);
    expect(ids(filterRows(rows, Q({ q: "gpt-6.1" })))).toEqual(["gpt-6.1-terra"]);
    // plusieurs mots : tous doivent se retrouver, dans n'importe quel ordre
    expect(ids(filterRows(rows, Q({ q: "haiku anthropic" })))).toEqual(["claude-haiku-5-5"]);
    expect(ids(filterRows(rows, Q({ q: "5.5 claude" })))).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    expect(filterRows(rows, Q({ q: "haiku openai" }))).toEqual([]);
    expect(filterRows(rows, Q({ q: "   " }))).toHaveLength(rows.length);
    expect(filterRows(rows, Q({ q: "agnes" })).every((r) => r.model.provider === "agnes")).toBe(true);
    expect(filterRows(rows, Q({ q: "zzz" }))).toEqual([]);
  });
  it("les filtres se combinent", () => {
    expect(filterRows(rows, Q({ fournisseur: "openai" })).map((r) => r.model.provider)).toEqual(["openai", "openai"]);
    expect(ids(filterRows(rows, Q({ fournisseur: "openai", etat: "prix_a_verifier" })))).toEqual(["gpt-6-luna"]);
    expect(ids(filterRows(rows, Q({ niveau: "premium" })))).toEqual(["claude-sonnet-5-5"]);
  });
  it("les compteurs ignorent leur propre filtre mais respectent les autres", () => {
    const c = facetCounts(rows, Q({ fournisseur: "openai" }));
    expect(c.fournisseur.anthropic).toBe(2); // le filtre fournisseur n'est pas appliqué à son propre compteur
    expect(c.etat.prix_a_verifier).toBe(1); expect(c.etat.qualifie).toBe(0); // l'état est compté parmi les modèles OpenAI seulement
    expect(facetCounts(rows, Q({ q: "claude" })).fournisseur.openai).toBe(0);
  });
});

describe("tri et pagination", () => {
  it("par état : ce qui demande une action d'abord, puis fournisseur pour départager", () => {
    expect(sortRows(rows, "etat").map((r) => r.state).slice(0, 3)).toEqual(["prix_a_verifier", "qualifie", "disponible"]);
  });
  it("par prix : croissant, prix inconnu en dernier ; par évaluation : la plus récente d'abord, jamais évalué en dernier", () => {
    expect(ids(sortRows(rows, "prix")).slice(0, 2)).toEqual(["gpt-6-luna", "claude-haiku-5-5"]);
    expect(sortRows(rows, "prix").slice(2).every((r) => r.price === null)).toBe(true);
    expect(ids(sortRows(rows, "evaluation")).slice(0, 2)).toEqual(["claude-haiku-5-5", "gpt-6-luna"]);
  });
  it("départage stable : à critère égal, fournisseur, niveau puis nom", () => {
    const egaux = rows.map((r) => ({ ...r, price: null, evaluatedAt: null, state: "disponible" as ModelState }));
    const a = ids(sortRows(egaux, "prix")), b = ids(sortRows([...egaux].reverse(), "prix"));
    expect(a).toEqual(b);
    expect(a.slice(0, 3)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "gpt-6-luna"]);
  });
  it("par fournisseur : l'ordre du catalogue des fournisseurs", () => {
    const s = sortRows(rows, "fournisseur").map((r) => r.model.provider);
    expect(s[0]).toBe("anthropic"); expect(s[s.length - 1]).toBe("agnes");
  });
  it("ne modifie pas la liste d'origine", () => { const before = ids(rows); sortRows(rows, "prix"); expect(ids(rows)).toEqual(before); });
  it("pagination : bornes, page hors limites ramenée à la dernière, aucun résultat", () => {
    expect(paginate(8, 1, 12)).toEqual({ page: 1, pages: 1, from: 1, to: 8, total: 8 });
    expect(paginate(8, 2, 6)).toEqual({ page: 2, pages: 2, from: 7, to: 8, total: 8 });
    expect(paginate(8, 99, 6).page).toBe(2);
    expect(paginate(0, 1, 12)).toEqual({ page: 1, pages: 1, from: 0, to: 0, total: 0 });
  });
  it("numéros de page : voisines, première et dernière, trous marqués", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(5, 10)).toEqual([1, null, 4, 5, 6, null, 10]);
    expect(pageNumbers(2, 10)).toEqual([1, 2, 3, null, 10]);
  });
});
