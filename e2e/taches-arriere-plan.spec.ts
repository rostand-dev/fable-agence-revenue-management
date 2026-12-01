import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { loginNewTenant } from "./helpers/tenant";
import { annonce } from "./helpers/toasts";
import { versionComplete } from "./helpers/view";

/**
 * Retours visuels — tâches en arrière-plan : le bouton répond aussitôt, un panneau montre les étapes, on peut changer de page,
 * et la fin s'annonce par notification où que l'on soit. La lecture PriceLabs passe par le faux serveur, ralenti pour qu'on la suive.
 */
const FAKE = (() => { try { const u = new URL(process.env.PRICELABS_API_BASE ?? ""); return u.hostname === "127.0.0.1" ? u.origin : null; } catch { return null; } })();
const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled" });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};

test.skip(!hasDatabase() || !FAKE, "Base de données et faux serveur PriceLabs requis");
test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(120_000);

let drop = async () => {}, key = "";
test.beforeEach(async ({ page }, info) => {
  ({ drop } = await loginNewTenant(page, info, "Test tâches en arrière-plan"));
  await versionComplete(page.context());
});
test.afterEach(async ({ page }) => {
  if (key) await page.request.post(`${FAKE}/__delay?ms=0&key=${key}`).catch(() => {});
  await drop();
});

async function linked(page: Page, info: TestInfo) {
  const suffix = `${info.project.name.replace(/[^a-z0-9]/gi, "")}${Date.now().toString(36)}`.padEnd(12, "0");
  const res = await page.request.post("/api/v1/properties", { data: { name: `Tâche ${suffix}`, city: "Châtillon", kind: "T3", bedrooms: 2, capacity: 4 } });
  expect(res.status(), await res.text()).toBe(201);
  const id = (await res.json()).id as string;
  await page.goto(`/logements/${id}?tab=pricelabs`);
  key = `fake-nominal-${suffix}`;
  await page.getByLabel(/Clé API PriceLabs/).fill(key);
  await page.getByRole("button", { name: "Vérifier et connecter" }).click();
  await page.getByRole("button", { name: /rattacher/i }).click();
  await expect(page.getByText("réussie")).toBeVisible({ timeout: 60_000 });
  return id;
}

test("Lecture PriceLabs : réponse immédiate, étapes visibles, la page peut changer, la fin s'annonce ailleurs", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  const id = await linked(page, info);
  await page.request.post(`${FAKE}/__delay?ms=2500&key=${key}`); // ralentit cette clé seulement : les autres tests tournent en parallèle

  const lire = page.getByRole("button", { name: "Relire PriceLabs maintenant" });
  await lire.click();
  // le bouton n'attend pas la fin : il est de nouveau utilisable, la tâche tourne à part
  await expect(annonce(page, "Lecture PriceLabs lancée en arrière-plan.")).toBeVisible();
  await expect(lire).toBeEnabled();
  const panneau = page.getByTestId("taches-panneau");
  await expect(panneau).toBeVisible();
  const tache = panneau.getByTestId("tache");
  await expect(tache).toContainText("Lecture PriceLabs");
  await expect(tache.getByRole("progressbar")).toBeVisible();
  await expect(tache.getByText("Lecture de la grille de prix PriceLabs")).toBeVisible();
  await expect(tache).toContainText("Vous pouvez quitter cette page");
  await expectNoHorizontalOverflow(page, "tâche en cours");
  await capture(page, "taches-panneau");

  // une seule tâche du même type par logement
  await lire.click();
  await expect(page.getByText(/Une lecture PriceLabs est déjà en cours pour ce logement/).first()).toBeVisible();

  // on quitte la page : le panneau suit, la fin s'annonce sur l'autre page
  await page.goto("/logements");
  await expect(page.getByRole("heading", { level: 1, name: "Vos logements" })).toBeVisible();
  await expect(annonce(page, /Lecture terminée : \d+ jours de grille/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("tache")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "fin de tâche annoncée");
  await capture(page, "taches-fin");

  // la fin n'est annoncée qu'une fois : revenir sur la page ne la rejoue pas
  await page.goto(`/logements/${id}?tab=pricelabs`);
  await expect(page.getByRole("button", { name: "Relire PriceLabs maintenant" })).toBeVisible();
  await expect(annonce(page, /Lecture terminée/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
