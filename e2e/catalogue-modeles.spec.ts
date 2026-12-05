import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { CATALOG } from "../src/lib/llm-registry/catalog";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { VERSION_COMPLETE } from "./helpers/view";

// écran réservé à l'ordinateur : testé en version complète à toutes les largeurs (bureau, 390 et 360 px)
test.use(VERSION_COMPLETE);

// Catalogue des modèles : recherche, pastilles filtrantes avec compteurs, tri, pagination, cartes compactes, retour sur les mêmes filtres.
const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`), fullPage: true });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};
const cartes = (page: Page) => page.getByTestId("liste-modeles").locator("article");
const resultats = (page: Page) => page.getByTestId("catalogue-resultats");
// effectifs dérivés du catalogue : ajouter un modèle ne casse pas ces tests
const TOTAL = CATALOG.length;
const NB = (p: string) => CATALOG.filter((m) => m.provider === p).length;

test("Catalogue : recherche, filtres par pastilles, effacement, sans débordement", async ({ page }) => {
  await page.goto("/modeles/catalogue");
  await expect(cartes(page)).toHaveCount(TOTAL);
  await expect(resultats(page)).toContainText(`${TOTAL} modèles`);

  // recherche : tolérante à la casse, sur le fournisseur
  await page.getByLabel("Rechercher un modèle").fill("AGNES");
  await page.getByRole("button", { name: "Appliquer" }).click();
  await expect(cartes(page)).toHaveCount(NB("agnes"));
  await expect(page).toHaveURL(/q=AGNES/);
  await expect(resultats(page)).toContainText(`${NB("agnes")} modèles`);
  await expect(resultats(page)).toContainText(`${TOTAL} au catalogue`);
  await expectNoHorizontalOverflow(page, "catalogue : recherche");

  // plusieurs mots : tous doivent se retrouver, dans n'importe quel ordre
  await page.getByLabel("Rechercher un modèle").fill("claude 5.5");
  await page.getByRole("button", { name: "Appliquer" }).click();
  await expect(cartes(page)).toHaveCount(CATALOG.filter((m) => m.provider === "anthropic").length);

  // aucun résultat : message et sortie claire
  await page.getByLabel("Rechercher un modèle").fill("zzzz");
  await page.getByRole("button", { name: "Appliquer" }).click();
  await expect(page.getByTestId("catalogue-vide")).toBeVisible();
  await expect(cartes(page)).toHaveCount(0);
  await page.getByTestId("catalogue-vide").getByRole("link", { name: "Tout effacer" }).click();
  await expect(cartes(page)).toHaveCount(TOTAL);

  // pastille fournisseur : compteur, état actif, retrait au second clic
  const openai = page.getByTestId("puce-fournisseur-openai");
  await expect(openai).toHaveText(new RegExp(`OpenAI\\s*${NB("openai")}`));
  await openai.click();
  await expect(cartes(page)).toHaveCount(NB("openai"));
  await expect(page.getByTestId("puce-fournisseur-openai")).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/fournisseur=openai/);
  // les compteurs des autres filtres se recalculent : parmi les modèles OpenAI, aucun n'est premium
  await expect(page.getByTestId("puce-niveau-premium")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "catalogue : filtre fournisseur");
  await capture(page, "catalogue-filtre-fournisseur");
  await page.getByTestId("puce-fournisseur-openai").click();
  await expect(cartes(page)).toHaveCount(TOTAL);
  await expect(page).not.toHaveURL(/fournisseur=/);

  // niveau + recherche combinés
  await page.getByTestId("puce-niveau-premium").click();
  await expect(cartes(page)).toHaveCount(1);
  await expect(cartes(page).first()).toContainText("Claude Sonnet 5.5");
  await page.getByTestId("catalogue-effacer").click();
  await expect(cartes(page)).toHaveCount(TOTAL);
  await expect(page).toHaveURL(/\/modeles\/catalogue$/);
});

test("Catalogue : tri, pagination et taille de page conservent les filtres ; page hors limites ramenée à la dernière", async ({ page }) => {
  await page.goto("/modeles/catalogue?taille=6");
  await expect(cartes(page)).toHaveCount(6);
  const pagination = page.getByTestId("catalogue-pagination");
  await expect(pagination).toBeVisible();
  await expect(resultats(page)).toContainText(`Modèles 1 à 6 sur ${TOTAL}`);
  await expect(pagination.getByRole("link", { name: "Page 1" })).toHaveAttribute("aria-current", "page");
  await expect(pagination.getByText("Précédent")).toHaveAttribute("aria-disabled", "true");
  await expectNoHorizontalOverflow(page, "catalogue : page 1");
  await capture(page, "catalogue-page-1");

  await pagination.getByRole("link", { name: "Suivant" }).click();
  await expect(cartes(page)).toHaveCount(TOTAL - 6);
  await expect(resultats(page)).toContainText(`Modèles 7 à ${TOTAL} sur ${TOTAL}`);
  // la page suivante s'ouvre en haut de la liste, pas en bas de page
  await expect(resultats(page)).toBeInViewport();
  await expect(pagination.getByRole("link", { name: "Page 2" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/taille=6/);
  await expect(page).toHaveURL(/page=2/);
  await expect(pagination.getByText("Suivant")).toHaveAttribute("aria-disabled", "true");
  await pagination.getByRole("link", { name: "Précédent" }).click();
  await expect(cartes(page)).toHaveCount(6);

  // une page trop grande est ramenée à la dernière, sans erreur
  await page.goto("/modeles/catalogue?taille=6&page=99");
  await expect(cartes(page)).toHaveCount(TOTAL - 6);
  await expect(resultats(page)).toContainText(`Modèles 7 à ${TOTAL} sur ${TOTAL}`);
  // un paramètre invalide retombe sur les valeurs par défaut
  await page.goto("/modeles/catalogue?taille=7&page=abc&tri=nimporte&fournisseur=inconnu");
  await expect(cartes(page)).toHaveCount(TOTAL);

  // taille de page : 24 puis retour à 12 (valeur par défaut, absente de l'adresse)
  await page.goto("/modeles/catalogue?taille=6");
  await page.getByRole("group", { name: "Modèles par page" }).getByRole("link", { name: "12" }).click();
  await expect(cartes(page)).toHaveCount(TOTAL);
  await expect(page).not.toHaveURL(/taille=/);

  // tri : le choix est conservé dans la liste et dans l'adresse
  await page.locator(`select[name="tri"]`).selectOption("fournisseur");
  await page.getByRole("button", { name: "Appliquer" }).click();
  await expect(page).toHaveURL(/tri=fournisseur/);
  await expect(page.locator(`select[name="tri"]`)).toHaveValue("fournisseur");
  await expect(cartes(page).first()).toContainText("Anthropic");
  await expectNoHorizontalOverflow(page, "catalogue : tri");
});

test("Catalogue : cartes compactes (détails repliés) et « Qualifié » bien visible", async ({ page }) => {
  await page.goto("/modeles/catalogue");
  const carte = page.getByTestId("model-claude-haiku-5-5");
  const details = carte.getByTestId("details-modele");
  await expect(carte).toContainText("Qualification");
  await expect(carte).toContainText("Prix validé");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  for (const t of ["Identifiant", "Votre clé", "Cycle de vie", "Dernière évaluation"]) await expect(details).toContainText(t);
  await expectNoHorizontalOverflow(page, "catalogue : détails ouverts");
  // les modèles qualifiés portent « ✓ Qualifié » (aucun en base vierge : on vérifie le filtre d'état qui y mène)
  await page.goto("/modeles/catalogue?etat=qualifie");
  await expect(page.getByTestId("puce-etat-qualifie")).toHaveAttribute("aria-current", "true");
  // « ✓ Qualifié » : le filtre d'état mène aux modèles qualifiés ; sans aucun qualifié, l'état vide explique et propose de tout effacer
  const n = await cartes(page).count();
  if (n === 0) await expect(page.getByTestId("catalogue-vide")).toBeVisible();
  for (const c of await cartes(page).all()) await expect(c).toContainText("✓ Qualifié");
});

test("Catalogue : après une décision de prix, retour sur la même carte avec les mêmes filtres", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim(), "base locale seulement : le test écrit un prix en attente");
  test.setTimeout(120_000);
  const MODEL = "agnes-2.5-pro", LOCK = 7420018, id = `price_e2e_catalogue_${test.info().project.name}`;
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  let locked = false;
  try {
    await db.query("select pg_advisory_lock($1)", [LOCK]); locked = true;
    await db.query("insert into llm_models (model_id, provider, label, tier) values ($1,'agnes',$1,'eco') on conflict (model_id) do nothing", [MODEL]);
    await db.query("delete from llm_price_snapshots where id = $1", [id]);
    await db.query("insert into llm_price_snapshots (id, model_id, input_usd_per_mtok, output_usd_per_mtok, source, status) values ($1,$2,9,18,'e2e','PENDING')", [id, MODEL]);
    await page.goto("/modeles/catalogue?fournisseur=agnes&taille=6");
    await expect(cartes(page)).toHaveCount(NB("agnes"));
    const carte = page.getByTestId(`model-${MODEL}`);
    await expect(carte.getByTestId("price-pending")).toBeVisible();
    await carte.getByRole("button", { name: "Refuser" }).click();
    await expect(page).toHaveURL(/\/modeles\/catalogue\?fournisseur=agnes&taille=6&prix=refuse#m-agnes-2\.5-pro$/);
    await expect(page.getByTestId("prix-decide")).toContainText("refusé");
    await expect(page.getByTestId(`model-${MODEL}`)).toBeInViewport(); // retour sur la bonne carte
    await expect(cartes(page)).toHaveCount(NB("agnes")); // les filtres sont conservés
    await expect(page.getByTestId("puce-fournisseur-agnes")).toHaveAttribute("aria-current", "true");
    await expectNoHorizontalOverflow(page, "catalogue : retour après décision");
  } finally {
    await db.query("delete from llm_price_snapshots where id = $1", [id]);
    if (locked) await db.query("select pg_advisory_unlock($1)", [LOCK]);
    await db.end();
  }
});
