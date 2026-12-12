import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { creerEspace, PASSWORD, prochainCode, saisirIdentifiants, type Espace } from "./helpers/mfa";
import { baseAdresseIp, baseLocalhost } from "./helpers/passkeys";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Connexion avec Google (US-010, PR 3) contre le faux fournisseur OpenID Connect local (scripts/fake-oidc-server.ts, lancé par Playwright) : aucun appel à Google.
 * Google n'étant proposé que depuis l'adresse déclarée (APP_URL, ou OIDC_GOOGLE_ORIGIN), ces tests s'ouvrent sur `localhost` comme ceux des passkeys ; l'adresse IP joue le rôle d'une preview.
 * Ignoré sans faux fournisseur (OIDC_GOOGLE_ISSUER local, voir playwright.config.ts) ou sans base. Captures (bureau, 390 px, 360 px) jointes aux résultats ;
 * E2E_CAPTURES_DIR en écrit aussi une copie dans ce dossier.
 */
const LOCAL = baseLocalhost();
const FAKE = process.env.E2E_OIDC_FAKE_URL;
const capture = async (page: Page, nom: string) => {
  const info = test.info(), file = `${nom}.png`;
  await page.screenshot({ path: info.outputPath(file), animations: "disabled", fullPage: true });
  const dir = process.env.E2E_CAPTURES_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, `${info.project.name}-${file}`), animations: "disabled", fullPage: true }); }
};
function surveiller(page: Page) {
  const erreurs: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.endsWith("/favicon.ico")) erreurs.push(m.text()); });
  page.on("pageerror", (e) => erreurs.push(String(e)));
  return erreurs;
}
const tag = () => `${test.info().project.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const evenements = async (tenant: string) => (await sql("select type from audit_events where tenant_id = $1", [tenant])).rows.map((r) => r.type as string);
const identites = async (userId: string) => (await sql("select * from user_identities where user_id = $1", [userId])).rows;
const parEmail = async (email: string) => (await sql("select id, tenant_id, password_hash from users where email = $1", [email])).rows[0] as { id: string; tenant_id: string; password_hash: string | null } | undefined;
/** Sur la page du faux fournisseur : choisit la personne et autorise (ou refuse). */
async function chezGoogle(page: Page, who: { email: string; name?: string; sub?: string; verifie?: boolean }) {
  await page.waitForURL((u) => u.origin === FAKE && u.pathname === "/authorize");
  await page.getByLabel("Adresse e-mail Google").fill(who.email);
  if (who.name) await page.getByLabel("Nom").fill(who.name);
  if (who.sub) await page.getByLabel("Identifiant (sub, facultatif)").fill(who.sub);
  if (who.verifie === false) await page.getByLabel("Adresse e-mail vérifiée").uncheck();
  await page.getByRole("button", { name: "Autoriser" }).click();
}
const boutonGoogle = (page: Page) => page.getByRole("link", { name: "Continuer avec Google" });

test.describe("Connexion avec Google", () => {
  test.skip(!hasDatabase() || !FAKE || !!process.env.E2E_BASE_URL, "faux fournisseur OIDC (OIDC_GOOGLE_ISSUER local) ou DATABASE_URL absent");
  test.use({ ...VERSION_COMPLETE, baseURL: LOCAL, storageState: { cookies: [], origins: [] } });
  const nettoyage: Array<() => Promise<void>> = [];
  test.afterEach(async () => { for (const f of nettoyage.splice(0)) await f(); });
  const supprimerCompte = (email: string) => nettoyage.push(async () => { const u = await parEmail(email); if (u) await sql("delete from tenants where id = $1", [u.tenant_id]); });

  test("boutons « Continuer avec Google » : présents sur l'adresse déclarée, absents ailleurs, sans débordement", async ({ page }) => {
    const erreurs = surveiller(page);
    for (const [url, nom] of [["/connexion", "connexion"], ["/inscription", "inscription"]] as const) {
      await page.goto(url);
      await expect(boutonGoogle(page)).toBeVisible();
      await expect(boutonGoogle(page)).toHaveAttribute("href", /\/api\/auth\/google\/start/);
      const box = (await boutonGoogle(page).boundingBox())!;
      expect(box.height, "cible tactile").toBeGreaterThanOrEqual(44);
      await expectNoHorizontalOverflow(page, `${nom} avec Google`);
      await capture(page, `${nom}-google`);
    }
    // adresse non déclarée (preview) : aucun bouton, aucun lien, et les routes refusent proprement
    const ailleurs = baseAdresseIp();
    await page.goto(`${ailleurs}/connexion`);
    await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
    await expect(boutonGoogle(page)).toHaveCount(0);
    await page.goto(`${ailleurs}/api/auth/google/start`);
    await page.waitForURL(/\/connexion\?google=indisponible/);
    await expect(page.getByTestId("google-message")).toContainText("n'est pas disponible sur cette adresse");
    await expectNoHorizontalOverflow(page, "Google indisponible");
    await capture(page, "google-indisponible");
    expect(erreurs).toEqual([]);
  });

  test("inscription par Google, déconnexion, reconnexion : un seul compte, sans mot de passe", async ({ page }) => {
    const erreurs = surveiller(page);
    const email = `e2e-google-${tag()}@example.test`;
    supprimerCompte(email);
    await page.goto("/inscription");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email, name: "Gaëlle Google" });
    await page.waitForURL((u) => u.origin === LOCAL && !u.pathname.startsWith("/connexion") && !u.pathname.startsWith("/api/"));
    const u = (await parEmail(email))!;
    expect(u.password_hash).toBeNull();
    expect((await identites(u.id))[0]).toMatchObject({ provider: "google", email });
    expect(await evenements(u.tenant_id)).toEqual(expect.arrayContaining(["account.created", "account.login"]));
    await expect(page.locator("body")).toContainText("Gaëlle Google");
    await expectNoHorizontalOverflow(page, "accueil après inscription Google");
    await capture(page, "inscription-reussie");
    // l'accès aux données sensibles de la page Sécurité : aucun champ mot de passe, Google déjà lié
    await page.goto("/parametres/compte#securite");
    await expect(page.getByTestId("google-lie")).toContainText(email);
    await expect(page.getByTestId("sans-mot-de-passe")).toContainText("n'a pas de mot de passe");
    await expect(page.getByTestId("google-dernier-moyen")).toContainText("dernier moyen de connexion");
    await expectNoHorizontalOverflow(page, "Sécurité : compte Google seul");
    await capture(page, "securite-compte-google-seul");
    // déconnexion puis reconnexion avec le même compte Google
    await page.context().clearCookies();
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email, name: "Gaëlle Google" });
    await page.waitForURL((url) => url.origin === LOCAL && !url.pathname.startsWith("/connexion") && !url.pathname.startsWith("/api/"));
    expect((await sql("select count(*)::int as n from users where email = $1", [email])).rows[0].n).toBe(1);
    expect((await identites(u.id))[0].last_login_at).not.toBeNull();
    expect(erreurs).toEqual([]);
  });

  test("l'e-mail existe déjà : refus, rien n'est lié (jamais de liaison automatique)", async ({ page }, info) => {
    const erreurs = surveiller(page);
    const espace: Espace = await creerEspace(info, { mfa: false });
    nettoyage.push(espace.drop);
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email: espace.email, name: "Intrus" });
    await page.waitForURL(/\/connexion\?google=email-existant/);
    const message = page.getByTestId("google-message");
    await expect(message).toContainText("Connectez-vous d'abord avec votre mot de passe");
    await expect(message).toContainText("liez Google dans Paramètres");
    await expect(message).not.toContainText(espace.email);
    expect(await identites(espace.userId)).toHaveLength(0);
    await expectNoHorizontalOverflow(page, "refus : e-mail existant");
    await capture(page, "refus-email-existant");
    // aucune session : une page du cockpit renvoie vers la connexion
    await page.goto("/");
    await page.waitForURL(/\/connexion/);
    expect(erreurs).toEqual([]);
  });

  test("e-mail non vérifié chez Google : refus, aucun compte créé", async ({ page }) => {
    const email = `e2e-google-nv-${tag()}@example.test`;
    supprimerCompte(email);
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email, verifie: false });
    await page.waitForURL(/\/connexion\?google=non-verifie/);
    await expect(page.getByTestId("google-message")).toContainText("n'a pas confirmé cette adresse e-mail");
    expect(await parEmail(email)).toBeUndefined();
  });

  test("refus chez Google : retour sur la connexion avec un message simple", async ({ page }) => {
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await page.waitForURL((u) => u.origin === FAKE);
    await page.getByLabel("Adresse e-mail Google").fill("x@example.test");
    await page.getByRole("button", { name: "Refuser" }).click();
    await page.waitForURL(/\/connexion\?google=annule/);
    await expect(page.getByTestId("google-message")).toContainText("annulée");
  });

  test("lier depuis Sécurité (mot de passe exigé), se connecter avec Google, puis délier", async ({ page }, info) => {
    test.setTimeout(120_000);
    const erreurs = surveiller(page);
    const espace = await creerEspace(info, { mfa: false });
    nettoyage.push(espace.drop);
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await page.goto("/parametres/compte#securite");
    const panneau = page.getByTestId("google-panel");
    await expect(page.getByTestId("google-aucun")).toBeVisible();
    await expectNoHorizontalOverflow(page, "Google non lié");
    await capture(page, "securite-google-non-lie");
    await panneau.getByText("Lier mon compte Google").click();
    // mot de passe exigé : sans lui ou avec un mauvais, on ne part pas chez Google
    await panneau.getByRole("button", { name: "Continuer vers Google" }).click();
    await expect(panneau.getByRole("alert")).toContainText("saisissez votre mot de passe");
    await panneau.getByLabel("Votre mot de passe").fill("mauvais-mot-de-passe-12");
    await panneau.getByRole("button", { name: "Continuer vers Google" }).click();
    await expect(panneau.getByRole("alert")).toContainText("Mot de passe incorrect");
    await expectNoHorizontalOverflow(page, "liaison refusée");
    await capture(page, "liaison-mot-de-passe-refuse");
    await panneau.getByLabel("Votre mot de passe").fill(PASSWORD);
    await panneau.getByRole("button", { name: "Continuer vers Google" }).click();
    // adresse Google différente de celle du compte : permis, c'est la personne connectée qui lie
    const gmail = `perso-${tag()}@example.test`;
    await chezGoogle(page, { email: gmail, name: "Personne Liée" });
    await page.waitForURL(/\/parametres\/compte\?google=lie/);
    await expect(page.getByTestId("google-notice")).toContainText("Votre compte Google est lié");
    await expect(page.getByTestId("google-email")).toHaveText(gmail);
    expect((await identites(espace.userId))[0]).toMatchObject({ email: gmail });
    expect(await evenements(espace.tenant)).toContain("identity.linked");
    await expectNoHorizontalOverflow(page, "Google lié");
    await capture(page, "securite-google-lie");

    // connexion avec Google sur ce compte (déjà lié) : même espace
    await page.context().clearCookies();
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email: gmail, name: "Personne Liée" });
    await page.waitForURL((u) => u.origin === LOCAL && !u.pathname.startsWith("/connexion") && !u.pathname.startsWith("/api/"));
    expect((await sql("select u.id from sessions s join users u on u.id = s.user_id order by s.created_at desc limit 1")).rows[0].id).toBe(espace.userId);
    expect(await evenements(espace.tenant)).toContain("account.login");

    // déliaison : un compte avec mot de passe peut délier ; mot de passe redemandé
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await page.goto("/parametres/compte#securite");
    await page.getByTestId("google-panel").getByText("Délier Google", { exact: true }).click();
    await page.getByTestId("google-panel").getByRole("button", { name: "Délier mon compte Google" }).click();
    await expect(page.getByTestId("google-panel").getByRole("alert")).toContainText("saisissez votre mot de passe");
    await page.getByTestId("google-panel").getByLabel("Votre mot de passe").fill(PASSWORD);
    await page.getByTestId("google-panel").getByRole("button", { name: "Délier mon compte Google" }).click();
    await expect(page.getByTestId("google-aucun")).toBeVisible();
    expect(await identites(espace.userId)).toHaveLength(0);
    expect(await evenements(espace.tenant)).toContain("identity.unlinked");
    await capture(page, "securite-google-delie");
    expect(erreurs).toEqual([]);
  });

  test("double authentification après Google : session en attente, code demandé, puis accès", async ({ page }, info) => {
    test.setTimeout(120_000);
    const erreurs = surveiller(page);
    const espace = await creerEspace(info, { mfa: true });
    nettoyage.push(espace.drop);
    const gmail = `mfa-${tag()}@example.test`;
    await sql("insert into user_identities (id, user_id, provider, subject, email) values ($1, $2, 'google', $3, $4)", [`idn_e2e_${tag()}`.slice(0, 60), espace.userId, `sub-mfa-${tag()}`, gmail]);
    const sub = (await sql("select subject from user_identities where user_id = $1", [espace.userId])).rows[0].subject as string;
    await page.goto("/connexion");
    await page.getByLabel("Rester connecté sur cet appareil").check();
    await boutonGoogle(page).click();
    await chezGoogle(page, { email: gmail, sub });
    await page.waitForURL(/\/connexion\/verification\?memoriser=1/);
    // en attente : le cockpit reste fermé et aucun jeton « Rester connecté » n'a été posé
    expect((await sql("select count(*)::int as n from remember_tokens where user_id = $1", [espace.userId])).rows[0].n).toBe(0);
    await expectNoHorizontalOverflow(page, "vérification après Google");
    await capture(page, "mfa-apres-google");
    expect(await evenements(espace.tenant)).not.toContain("account.login");
    await page.getByLabel("Code à 6 chiffres").fill("000000");
    await page.getByRole("button", { name: "Vérifier" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Code incorrect/ })).toBeVisible();
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect(await evenements(espace.tenant)).toContain("account.login");
    // « Rester connecté » honoré après le second facteur
    expect((await sql("select count(*)::int as n from remember_tokens where user_id = $1", [espace.userId])).rows[0].n).toBe(1);
    expect(erreurs).toEqual([]);
  });

  test("compte sans mot de passe : « Confirmer avec Google » ouvre les actions sensibles (export, liaison…)", async ({ page }) => {
    test.setTimeout(120_000);
    const erreurs = surveiller(page);
    const email = `e2e-google-reauth-${tag()}@example.test`;
    supprimerCompte(email);
    await page.goto("/connexion");
    await boutonGoogle(page).click();
    await chezGoogle(page, { email, name: "Rita Reauth" });
    await page.waitForURL((u) => u.origin === LOCAL && !u.pathname.startsWith("/connexion") && !u.pathname.startsWith("/api/"));
    const u = (await parEmail(email))!;
    await page.goto("/parametres/compte#securite");
    // connexion Google toute fraîche : identité déjà confirmée, aucun champ mot de passe
    await expect(page.getByTestId("export-donnees").getByTestId("reauth-google-ok")).toBeVisible();
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    // la confirmation vieillit : on la rend ancienne en base
    await sql("update sessions set idp_verified_at = now() - interval '10 minutes' where user_id = $1", [u.id]);
    await page.reload();
    const export_ = page.getByTestId("export-donnees");
    await expect(export_.getByTestId("google-reauth")).toBeVisible();
    await expectNoHorizontalOverflow(page, "confirmer avec Google");
    await capture(page, "confirmer-avec-google");
    await export_.getByRole("button", { name: "Exporter mes données" }).click();
    await expect(export_.getByRole("alert")).toContainText("confirmez d'abord votre identité avec Google");
    // Google redemande la connexion (prompt=select_account) ; un autre compte Google est refusé
    await export_.getByTestId("google-reauth").click();
    await page.waitForURL((url) => url.origin === FAKE && url.pathname === "/authorize");
    expect(new URL(page.url()).searchParams.get("prompt")).toBe("select_account");
    const sub = (await identites(u.id))[0].subject as string;
    await chezGoogle(page, { email, sub: "sub-autre-compte" });
    await page.waitForURL(/google=autre-compte/);
    await expect(page.getByTestId("google-notice")).toContainText("Ce n'est pas le compte Google lié");
    await page.getByTestId("export-donnees").getByTestId("google-reauth").click();
    await chezGoogle(page, { email, sub });
    await page.waitForURL(/\/parametres\/compte/);
    await expect(page.getByTestId("export-donnees").getByTestId("reauth-google-ok")).toBeVisible();
    const [archive] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-donnees").getByRole("button", { name: "Exporter mes données" }).click()]);
    expect(archive.suggestedFilename()).toMatch(/\.zip$/);
    // le seul message de console attendu est le 403 de l'export refusé tant que Google n'avait pas confirmé l'identité
    expect(erreurs.filter((e) => !/status of 403/.test(e))).toEqual([]);
  });
});
