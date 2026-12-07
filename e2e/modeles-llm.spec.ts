import { expect, test } from "@playwright/test";
import pg from "pg";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";
import { annonce } from "./helpers/toasts";
import { serialiserEtatModeles } from "./helpers/verrou-modeles";

// écrans réservés à l'ordinateur : testés en version complète à toutes les largeurs
test.use(VERSION_COMPLETE);
// état global des modèles et clés du compte de démo : un test à la fois (voir helpers/verrou-modeles.ts)
serialiserEtatModeles(test);

// « IA & modèles » : budget (plafond mensuel en euros, coût par agent avec tendance) et catalogue (état, prix, qualification, test).
// Bureau, mobile 390 et 360 px. Les trois formats partagent le compte de démo : le plafond posé (large, sans effet sur les agents) est retiré à la fin de chaque test.
test("Budget : plafond et coûts par agent, sans débordement", async ({ page }) => {
  await page.goto("/modeles/budget");
  await expect(page.getByRole("heading", { level: 1, name: "Budget" })).toBeVisible();
  // plafond : taux de conversion affiché à côté
  const plafond = page.locator("#plafond");
  await expect(plafond).toContainText("LLM_USD_EUR_RATE");
  await expect(plafond.getByLabel("Plafond mensuel (€)")).toBeVisible();
  // coûts : une ligne par agent + total
  const couts = page.getByTestId("couts-agents");
  for (const t of ["Directrice du revenue management", "Total"]) await expect(couts).toContainText(t);
  await expect(couts.locator("tbody tr").first()).toContainText(/Aucune dépense|Croissante|Stable|Décroissante/);
  await expectNoHorizontalOverflow(page, "budget");
  await page.screenshot({ path: test.info().outputPath("budget.png"), fullPage: true });
  await test.info().attach("budget", { path: test.info().outputPath("budget.png"), contentType: "image/png" });
});

test("Catalogue : les modèles, leur état et la synthèse, sans débordement", async ({ page }) => {
  await page.goto("/modeles/catalogue");
  await expect(page.getByRole("heading", { level: 1, name: "Catalogue des modèles" })).toBeVisible();
  // modèles du catalogue : un par fournisseur, état lisible, synthèse
  const liste = page.getByTestId("liste-modeles");
  await expect(liste.locator("article")).toHaveCount(8);
  // Agnes AI : 3 modèles, prix officiel connu ; sans clé Agnes sur le compte de démo, ils ne sont pas proposés au routeur
  for (const id of ["agnes-3.0-flash", "agnes-3.0-pro", "agnes-2.5-pro"]) await expect(page.getByTestId(`model-${id}`)).toContainText("Agnes AI");
  await expect(page.getByTestId("model-claude-haiku-5-5")).toContainText("Claude Haiku 5.5");
  await expect(page.getByTestId("modeles-synthese")).toContainText("non disponible");
  await expect(page.getByTestId("model-gpt-6-luna")).toHaveAttribute("data-state", /indisponible|deprecie|prix_a_verifier/);
  await expectNoHorizontalOverflow(page, "catalogue");
  await page.screenshot({ path: test.info().outputPath("catalogue.png"), fullPage: true });
  await test.info().attach("catalogue", { path: test.info().outputPath("catalogue.png"), contentType: "image/png" });
});

test("Modèles : fixer puis retirer le plafond mensuel ; une saisie invalide est refusée avec un message clair", async ({ page }) => {
  test.skip(!!process.env.E2E_BASE_URL?.trim(), "sur la Preview (E2E_BASE_URL) on ne modifie pas les réglages d'un espace partagé : la saisie est couverte par la CI sur base éphémère");
  await page.goto("/modeles/budget");
  const f = page.locator("#plafond");
  // un champ rempli pendant que la réponse précédente le restaure serait écrasé : on ressaisit jusqu'à obtenir la réponse attendue
  const saisir = async (valeur: string, reponse: string) => expect(async () => {
    await f.getByLabel("Plafond mensuel (€)").fill(valeur);
    await f.getByRole("button", { name: "Enregistrer le plafond" }).click();
    // un refus reste près du formulaire, une réussite s'annonce en notification
    await expect(f.getByRole("alert").or(annonce(page, reponse)).filter({ hasText: reponse })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
  await saisir("-5", "supérieur à 0");
  await saisir("12,345", "2 décimales au plus");
  await saisir("5000,5", "Plafond enregistré");
  await expectNoHorizontalOverflow(page, "modèles : plafond enregistré");
  await saisir("", "Plafond retiré");
});

test("Modèles : « Tester ce modèle » annonce le coût avant le clic ; sans prix connu, il est refusé et rien n'est inventé", async ({ page }) => {
  await page.goto("/modeles/catalogue");
  // le compte de démo de la CI a une clé Anthropic factice (faux serveur) ; sur la Preview il n'y en a pas
  const carte = page.getByTestId("model-claude-haiku-5-5");
  const bouton = carte.getByRole("button", { name: "Tester ce modèle" });
  test.skip(!(await bouton.count()), "pas de clé Anthropic sur ce compte (Preview) : aucun test à lancer");
  await expect(carte).toContainText(/Coût estimé|Coût non chiffrable/);
  // l'attente en cas de limite de débit est annoncée avant le clic, sans débordement sur mobile
  await expect(carte).toContainText("limite le débit de votre offre");
  await expectNoHorizontalOverflow(page, "modèles : annonce du test");
  if (await carte.getByTestId("bench-estimate").count()) return; // prix connu : le lancement réel appellerait un modèle, il est couvert par les tests de base de données
  await bouton.click();
  await expect(carte).toContainText("prix de ce modèle n'est pas connu");
  await expectNoHorizontalOverflow(page, "modèles : test refusé");
});

test("Fiche agent : « Automatique » est le choix par défaut du modèle, et les clés renvoient au catalogue", async ({ page }) => {
  await page.goto("/equipe/direction");
  const sel = page.locator("select#agent-model");
  test.skip(!(await sel.count()), "pas de clé sur ce compte : la liste de modèles n'est pas proposée");
  await expect(sel.locator("option").first()).toContainText("Automatique");
  await expect(sel).toHaveValue("");
  await page.goto("/modeles/cles");
  await page.locator("#llm-keys").getByRole("link", { name: "Catalogue" }).click();
  await expect(page).toHaveURL(/\/modeles\/catalogue$/);
});

test("Catalogue : une tâche suspendue explique pourquoi (cas réussis, cause des échecs), lisible et sans débordement", async ({ page }, info) => {
  // un modèle par format d'écran : les trois formats tournent en parallèle sur la même base
  const model = ({ bureau: "agnes-3.0-flash", "mobile-390": "agnes-3.0-pro", "mobile-360": "agnes-2.5-pro" } as Record<string, string>)[info.project.name];
  test.skip(!model || !process.env.DATABASE_URL, "base de données non accessible depuis ce test (Preview)");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  try {
    await db.query("insert into llm_models (model_id, provider, label, tier) values ($1,'agnes',$1,'eco') on conflict (model_id) do nothing", [model]);
    await db.query("delete from llm_qualifications where model_id = $1", [model]);
    await db.query(
      "insert into llm_qualifications (model_id, task, status, bench_score, bench_cases, reason, details, evaluated_by) values ($1,'direction.explain_action','SUSPENDED',0.5,8,'banc insuffisant : 4 cas réussis sur 8 (seuil 95 %)',$2::jsonb,'e2e')",
      [model, JSON.stringify({ ok: 4, total: 8, threshold: 0.95, failures: { INVALID_JSON: 3, SCHEMA: 1 }, sample: "Aucun objet JSON dans la réponse." })],
    );
    await page.goto("/modeles/catalogue");
    const carte = page.getByTestId(`model-${model}`);
    const bloc = carte.getByTestId("suspensions");
    await expect(bloc).toContainText("Pourquoi une tâche est suspendue");
    await expect(bloc).not.toHaveAttribute("open", "");
    await bloc.locator("summary").click();
    await expect(bloc).toHaveAttribute("open", "");
    await expect(bloc.locator("li").first()).toBeVisible();
    for (const t of ["Direction : explication d'une action", "4 cas réussis sur 8", "3 × JSON absent ou invalide", "1 × schéma ou garde-fou non respecté", "Exemple (JSON absent ou invalide) : Aucun objet JSON dans la réponse."]) await expect(bloc).toContainText(t);
    await expectNoHorizontalOverflow(page, "catalogue : tâche suspendue");
    await bloc.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("suspension.png"), fullPage: true });
    await test.info().attach("suspension", { path: test.info().outputPath("suspension.png"), contentType: "image/png" });
  } finally { await db.query("delete from llm_qualifications where model_id = $1", [model]); await db.end(); }
});
