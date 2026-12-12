import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { creerEspace, PASSWORD, saisirIdentifiants } from "./helpers/mfa";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Connexion par mot de passe : limitation des tentatives ratées (audit sécurité SEC-001). 10 échecs par adresse e-mail et par quart d'heure :
 * le 11e essai est refusé avec un message clair, même avec le bon mot de passe, puis la limite retombe (on efface les tentatives pour le test).
 * Ignoré sans base (il crée un espace propre pour ne pas bloquer le compte de démonstration). Captures bureau et téléphones jointes aux résultats ; E2E_CAPTURES_DIR en écrit une copie.
 */
const capture = async (page: Page, nom: string) => {
  const info = test.info(), file = `${nom}.png`;
  await page.screenshot({ path: info.outputPath(file), animations: "disabled", fullPage: true });
  const dir = process.env.E2E_CAPTURES_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, `${info.project.name}-${file}`), animations: "disabled", fullPage: true }); }
};
/** Même empreinte que rateKey() (src/lib/password-reset.ts) : permet d'effacer SEULEMENT les tentatives de cette adresse, sans fausser les tests qui tournent en parallèle. */
const cleAdresse = (email: string) => createHmac("sha256", process.env.APP_SECRET || "nuitsignal-dev").update("email\0" + email.trim().toLowerCase()).digest("hex");
const effacer = (email: string) => sql("delete from auth_attempts where kind = 'login-email' and key_hash = $1", [cleAdresse(email)]);
const essai = async (page: Page, email: string, mdp: string) => {
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(mdp);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
};

test.describe("Limitation des tentatives de connexion", () => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL, "DATABASE_URL absent ou environnement externe : le test écrit en base");
  test.use({ ...VERSION_COMPLETE, storageState: { cookies: [], origins: [] } });

  test("10 échecs bloquent le compte (même avec le bon mot de passe), les autres comptes restent libres", async ({ page }, info) => {
    test.setTimeout(120_000);
    const espace = await creerEspace(info, { mfa: false });
    try {
      for (let i = 1; i <= 10; i++) {
        await essai(page, espace.email, `mauvais-mot-de-passe-${i}`);
        await expect(page.getByText("Adresse ou mot de passe incorrect.")).toBeVisible();
      }
      // le 11e essai, avec le BON mot de passe, est refusé : la limite protège aussi contre un mot de passe deviné
      await essai(page, espace.email, PASSWORD);
      await expect(page.getByText(/Trop de tentatives de connexion/)).toBeVisible();
      await expect(page).toHaveURL(/\/connexion/);
      await expectNoHorizontalOverflow(page, "connexion bloquée");
      await capture(page, "connexion-limitee");
      // une autre adresse n'est pas touchée (le compteur par IP est loin du plafond)
      const autre = await creerEspace(info, { mfa: false });
      try {
        await saisirIdentifiants(page, autre.email);
        await expect(page).not.toHaveURL(/\/connexion/);
      } finally { await autre.drop(); }
      // la limite retombe avec le temps : on efface les tentatives, la connexion normale revient
      await effacer(espace.email);
      await page.context().clearCookies();
      await saisirIdentifiants(page, espace.email);
      await expect(page).not.toHaveURL(/\/connexion/);
    } finally { await effacer(espace.email); await espace.drop(); }
  });

  test("un échec sur un compte inconnu ne révèle rien et ne coûte pas plus cher", async ({ page }) => {
    const inconnu = `inconnu-${Date.now()}@example.test`;
    await essai(page, inconnu, "peu-importe-12345");
    await expect(page.getByText("Adresse ou mot de passe incorrect.")).toBeVisible();
    await expectNoHorizontalOverflow(page, "échec de connexion");
    await effacer(inconnu);
  });
});
