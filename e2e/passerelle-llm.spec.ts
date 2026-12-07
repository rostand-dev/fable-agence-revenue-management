import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";
import { serialiserEtatModeles } from "./helpers/verrou-modeles";

// écrans réservés à l'ordinateur : testés en version complète à toutes les largeurs
test.use(VERSION_COMPLETE);

// Routeur LLM : la carte « Modèles de langage » de « IA & modèles › Clés fournisseurs » propose une clé par fournisseur (Anthropic, OpenAI, Mistral, Agnes AI, 1min.AI), saisie par le propriétaire.
// Le serveur ne détient aucune clé : sur le compte de démo de la CI, seule la clé Anthropic factice est enregistrée (DEMO_ACCOUNT_LLM_KEY, faux serveur de modèle).
// Bureau, mobile 390 et 360 px.
// état global des modèles et clés du compte de démo : un test à la fois (voir helpers/verrou-modeles.ts)
serialiserEtatModeles(test);

test("Clés fournisseurs : la carte des modèles de langage propose une clé par fournisseur, sans débordement", async ({ page }) => {
  await page.goto("/modeles/cles");
  const carte = page.locator("article.stratum", { has: page.getByRole("heading", { name: "Modèles de langage" }) });
  await expect(carte).toBeVisible();
  await expect(carte).toContainText("propre clé");
  for (const [p, label] of [["anthropic", "Anthropic"], ["openai", "OpenAI"], ["mistral", "Mistral"], ["agnes", "Agnes AI"], ["oneminai", "1min.AI"]] as const) {
    const s = carte.locator(`section[data-provider="${p}"]`);
    await expect(s).toBeVisible();
    await expect(s.getByRole("heading", { name: new RegExp(label) })).toBeVisible();
    await expect(s.locator(`input[name="apiKey"]`)).toBeVisible();
  }
  // Agnes AI : avertissement de confidentialité (entraînement possible en offre gratuite, données hors UE) affiché avant la saisie, et seulement pour Agnes
  const avert = carte.locator('[data-warning="agnes"]');
  await expect(avert).toBeVisible();
  await expect(avert).toContainText("entraîner leurs modèles");
  await expect(avert).toContainText("hors de l'Union européenne");
  // 1min.AI (agrégateur) : avertissement sur le relais des données, lui aussi avant la saisie ; aucun autre fournisseur n'en a
  const avert1min = carte.locator('[data-warning="oneminai"]');
  await expect(avert1min).toBeVisible();
  await expect(avert1min).toContainText("plusieurs sociétés");
  await expect(carte.locator("[data-warning]")).toHaveCount(2);
  await expect(carte.locator('section[data-provider="agnes"]').locator("[data-warning]")).toHaveCount(1);
  // compte de démo de la CI : clé Anthropic enregistrée (factice) ; les autres fournisseurs sont modifiés par le test suivant (état partagé entre les 3 formats d'écran : on ne l'assert pas ici)
  // sur la Preview (E2E_BASE_URL) il n'y a ni faux serveur ni clé de démo : on ne vérifie que l'affichage
  if (!process.env.E2E_BASE_URL?.trim()) await expect(carte.locator('section[data-provider="anthropic"]')).toContainText("Votre clé");
  await expectNoHorizontalOverflow(page, "clés : modèles de langage");
  await carte.scrollIntoViewIfNeeded();
  await carte.screenshot({ path: test.info().outputPath("llm-carte.png") });
  await test.info().attach("llm-carte", { path: test.info().outputPath("llm-carte.png"), contentType: "image/png" });
});

// Saisie d'une clé : vérifiée auprès du faux serveur (liste de modèles), enregistrée chiffrée, jamais réaffichée en entier ; puis supprimée.
// Les trois formats d'écran partagent le compte de démo : chacun utilise son propre fournisseur pour ne pas se marcher dessus.
// Agnes AI (360 px) : le faux serveur n'a pas de liste des modèles (repli prévu si Agnes la retire) ; la clé est vérifiée par sondage des 3 modèles du catalogue.
const PROVIDER_BY_PROJECT: Record<string, "openai" | "mistral" | "agnes"> = { bureau: "openai", "mobile-390": "mistral", "mobile-360": "agnes" };
test("Clés fournisseurs : saisir puis supprimer une clé de fournisseur", async ({ page }, info) => {
  const provider = PROVIDER_BY_PROJECT[info.project.name];
  test.skip(!provider, "ce format d'écran n'a pas de fournisseur dédié");
  test.skip(!!process.env.E2E_BASE_URL?.trim(), "la vérification de la clé exige le faux serveur de modèle (absent de la Preview : elle interrogerait le vrai fournisseur)");
  const key = `sk-e2e-${provider}-0123456789abcdef`;
  await page.goto("/modeles/cles");
  const s = page.locator(`section[data-provider="${provider}"]`);
  await s.locator('input[name="apiKey"]').fill(key);
  await s.getByRole("button", { name: /Vérifier et enregistrer/ }).click();
  await expect(s).toContainText("Votre clé", { timeout: 20_000 });
  await expect(s).not.toContainText(key);
  if (provider === "agnes") await expect(s).toContainText(/Modèles disponibles\s*3/);
  await expectNoHorizontalOverflow(page, `clé ${provider} enregistrée`);
  await s.getByRole("button", { name: /Supprimer ma clé/ }).click();
  await expect(page).toHaveURL(/\/modeles\/cles\?llm=supprimee$/, { timeout: 20_000 });
  await expect(page.getByText("Clé supprimée", { exact: true })).toBeVisible();
  await expect(page.locator(`section[data-provider="${provider}"]`)).toContainText("Pas de clé", { timeout: 20_000 });
});
