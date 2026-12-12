import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { VERSION_COMPLETE } from "./helpers/view";

// fiche agent (écran complet) aux trois largeurs : bureau, 390 et 360 px
test.use({ ...VERSION_COMPLETE, actionTimeout: 20_000 });

// Incident : hors dossier, Lina répondait « aucun logement dans les faits fournis ». Chaque agent reçoit désormais les faits de son périmètre.
async function poser(page: import("@playwright/test").Page, agent: string, question: string) {
  await page.goto(`/equipe/${agent}?tab=conversation`);
  await page.locator("#q").fill(question);
  await page.getByRole("button", { name: /Envoyer/ }).click();
  return page.getByRole("log");
}

test("Lina connaît les logements de l'espace (plus de « aucun logement dans les faits fournis »)", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim(), "base locale seulement");
  // logements de démonstration permanents (d'autres tests créent et suppriment des logements dans le même espace : on ne compare pas la liste entière)
  const log = await poser(page, "direction", "quels sont les noms de logement connus ?");
  await expect(log).toContainText("Châtillon", { timeout: 30_000 });
  await expect(log).toContainText("Évry");
  await expect(log).not.toContainText("Aucun nom de logement");
  await expect(log).not.toContainText("faits fournis");
  await expectNoHorizontalOverflow(page, "chat : Lina connaît les logements");
  await page.screenshot({ path: test.info().outputPath("lina-logements.png"), fullPage: true });
  await test.info().attach("lina-logements", { path: test.info().outputPath("lina-logements.png"), contentType: "image/png" });
});

test("Chaque agent ne reçoit que son périmètre : Lina voit celui des autres, l'analyste marché non", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim() || !process.env.ANTHROPIC_API_BASE, "base locale et faux serveur de modèle seulement");
  const lina = await poser(page, "direction", "liste les sections de ton périmètre de données");
  await expect(lina).toContainText("Sections reçues", { timeout: 30_000 });
  await expect(lina).toContainText("stratégie tarifaire et actions");
  await expect(lina).toContainText("promotions");
  await expect(lina).toContainText("signaux de marché");
  const noor = await poser(page, "marche", "liste les sections de ton périmètre de données");
  await expect(noor).toContainText("Sections reçues", { timeout: 30_000 });
  await expect(noor).toContainText("signaux de marché");
  await expect(noor).not.toContainText("stratégie tarifaire et actions");
  await expect(noor).not.toContainText("promotions");
  await expectNoHorizontalOverflow(page, "chat : périmètre de l'analyste marché");
  await page.screenshot({ path: test.info().outputPath("noor-perimetre.png"), fullPage: true });
  await test.info().attach("noor-perimetre", { path: test.info().outputPath("noor-perimetre.png"), contentType: "image/png" });
});
