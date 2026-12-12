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
const cleCouple = (email: string, ip: string) => createHmac("sha256", process.env.APP_SECRET || "nuitsignal-dev").update("email-ip\0" + `${email.trim().toLowerCase()}|${ip}`).digest("hex");
/** Chaque test se présente avec sa propre adresse IP (en-tête X-Forwarded-For, dernier saut de confiance) : ses compteurs ne se mélangent ni à ceux des autres tests, ni à ceux des autres largeurs d'écran. */
const ipDuTest = () => `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
const cleIp = (ip: string) => createHmac("sha256", process.env.APP_SECRET || "nuitsignal-dev").update("ip\0" + ip).digest("hex");
// on efface SEULEMENT les tentatives de cette adresse e-mail et de cette IP
const effacer = (email: string, ip: string) => sql("delete from auth_attempts where key_hash in ($1, $2, $3)", [cleAdresse(email), cleCouple(email, ip), cleIp(ip)]);
const essai = async (page: Page, email: string, mdp: string) => {
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(mdp);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
};

test.describe("Limitation des tentatives de connexion", () => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL, "DATABASE_URL absent ou environnement externe : le test écrit en base");
  test.use({ ...VERSION_COMPLETE, storageState: { cookies: [], origins: [] } });

  test("10 échecs depuis la même adresse bloquent le compte (même avec le bon mot de passe), les autres comptes restent libres", async ({ page }, info) => {
    test.setTimeout(120_000);
    const ip = ipDuTest(); await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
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
      // une autre adresse n'est pas touchée (le plafond par IP est loin)
      const autre = await creerEspace(info, { mfa: false });
      try {
        await saisirIdentifiants(page, autre.email);
        await expect(page).not.toHaveURL(/\/connexion/);
      } finally { await autre.drop(); }
      // la limite retombe avec le temps : on efface les tentatives, la connexion normale revient
      await effacer(espace.email, ip);
      await page.context().clearCookies();
      await saisirIdentifiants(page, espace.email);
      await expect(page).not.toHaveURL(/\/connexion/);
    } finally { await effacer(espace.email, ip); await espace.drop(); }
  });

  test("un échec sur un compte inconnu affiche le même message qu'un mauvais mot de passe", async ({ page }) => {
    const ip = ipDuTest(); await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
    const inconnu = `inconnu-${Date.now()}@example.test`;
    try {
      await essai(page, inconnu, "peu-importe-12345");
      await expect(page.getByText("Adresse ou mot de passe incorrect.")).toBeVisible();
      await expectNoHorizontalOverflow(page, "échec de connexion");
    } finally { await effacer(inconnu, ip); }
  });
  test("un succès pardonne les fautes de frappe précédentes", async ({ page }, info) => {
    const ip = ipDuTest(); await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
    const espace = await creerEspace(info, { mfa: false });
    try {
      for (let i = 1; i <= 8; i++) { await essai(page, espace.email, `faute-${i}`); await expect(page.getByText("Adresse ou mot de passe incorrect.")).toBeVisible(); }
      await saisirIdentifiants(page, espace.email);
      await expect(page).not.toHaveURL(/\/connexion/);
      expect((await sql("select count(*)::int as n from auth_attempts where key_hash in ($1, $2)", [cleAdresse(espace.email), cleCouple(espace.email, ip)])).rows[0].n).toBe(0);
    } finally { await effacer(espace.email, ip); await espace.drop(); }
  });
});
