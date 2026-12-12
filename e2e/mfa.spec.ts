import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { codeCourant, creerEspace, PASSWORD, prochainCode, saisirIdentifiants, type Espace } from "./helpers/mfa";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Double authentification par application (US-010, PR 1) : activation (QR, confirmation, codes de secours), connexion en deux temps,
 * anti-rejeu, code de secours, « Rester connecté », second facteur des actions sensibles, désactivation. Le code TOTP est calculé dans le test
 * (RFC 6238) à partir du secret affiché à l'écran. Chaque test a son propre espace. Captures (bureau, 390 px, 360 px) jointes aux résultats.
 */
const capture = (page: Page, nom: string) => page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled", fullPage: true });
/** Erreurs de console et exceptions de la page : il ne doit y en avoir aucune (le 403 d'un export refusé est attendu). */
function surveiller(page: Page) {
  const erreurs: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.endsWith("/favicon.ico") && !(m.location().url.endsWith("/api/compte/export") && /403/.test(m.text()))) erreurs.push(m.text()); });
  page.on("pageerror", (e) => erreurs.push(String(e)));
  return erreurs;
}
const evenements = async (tenant: string) => (await sql("select type from audit_events where tenant_id = $1", [tenant])).rows.map((r) => r.type as string);

test.describe("Double authentification", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : espaces de test non créables sur cet environnement");
  test.use({ ...VERSION_COMPLETE, storageState: { cookies: [], origins: [] } });
  let espace: Espace;
  test.afterEach(async () => { await espace?.drop(); });

  test("parcours complet : activer, se déconnecter, se reconnecter avec un code, code de secours, régénérer, désactiver", async ({ page }, info) => {
    test.setTimeout(150_000);
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: false });
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));

    // --- activation ---
    await page.goto("/parametres/compte#securite");
    await page.getByRole("button", { name: "Activer la double authentification" }).click();
    await expect(page.getByTestId("mfa-qr").locator("svg")).toBeVisible();
    const secret = ((await page.getByTestId("mfa-secret").innerText()).replace(/\s/g, ""));
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    espace.suivi.secret = secret;
    await expectNoHorizontalOverflow(page, "activation");
    await capture(page, "activation-qr");
    // sans mot de passe, ou avec un mauvais, même un bon code n'active rien (et n'est pas consommé)
    await page.getByLabel("Code à 6 chiffres").fill(codeCourant(espace.suivi));
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /saisissez votre mot de passe/ })).toBeVisible();
    await page.locator("#mfa-confirm-password").fill("pas-le-bon-mot-de-passe");
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Mot de passe incorrect/ })).toBeVisible();
    expect((await sql("select confirmed_at from user_mfa_factors where user_id = $1", [espace.userId])).rows[0].confirmed_at).toBeNull();
    // un code faux ne confirme rien
    await page.locator("#mfa-confirm-password").fill(PASSWORD);
    await page.getByLabel("Code à 6 chiffres").fill("000000");
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Code incorrect/ })).toBeVisible();
    expect((await sql("select confirmed_at from user_mfa_factors where user_id = $1", [espace.userId])).rows[0].confirmed_at).toBeNull();
    await page.locator("#mfa-confirm-password").fill(PASSWORD);
    await page.getByLabel("Code à 6 chiffres").fill(codeCourant(espace.suivi));
    await page.getByRole("button", { name: "Confirmer et activer" }).click();
    const codes = page.getByTestId("mfa-codes");
    await expect(codes).toBeVisible();
    await expect(codes.locator("li")).toHaveCount(10);
    const premiers = await codes.locator("li").allInnerTexts();
    await expectNoHorizontalOverflow(page, "codes de secours");
    await capture(page, "codes-de-secours");
    const [fichier] = await Promise.all([page.waitForEvent("download"), codes.getByRole("button", { name: /Télécharger/ }).click()]);
    expect(fichier.suggestedFilename()).toBe("nuitsignal-codes-de-secours.txt");
    expect(readFileSync(await fichier.path(), "utf8")).toContain(premiers[0]);
    await expect(codes.getByRole("button", { name: /Copier/ })).toBeVisible();
    await codes.getByRole("button", { name: "J'ai conservé mes codes" }).click();
    await expect(page.getByTestId("mfa-codes")).toHaveCount(0);
    await expect(page.getByTestId("mfa-active")).toContainText("Double authentification activée");
    await expect(page.getByTestId("mfa-recovery-left")).toContainText("10 codes de secours restants");
    await capture(page, "mfa-activee");
    // les codes de secours sont hachés en base
    const stockes = (await sql("select code_hash from mfa_recovery_codes where user_id = $1", [espace.userId])).rows.map((r) => r.code_hash as string);
    expect(stockes).toHaveLength(10);
    for (const c of premiers) expect(stockes.join(" ")).not.toContain(c.replace("-", ""));
    expect(await evenements(espace.tenant)).toContain("mfa.enabled");

    // --- reconnexion avec un code de secours ---
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    // en attente : aucune page du cockpit n'est accessible
    await page.goto("/");
    await page.waitForURL(/\/connexion/);
    await page.goto("/connexion/verification");
    await page.getByRole("button", { name: "Utiliser un code de secours" }).click();
    await page.getByLabel("Code de secours").fill(premiers[0]);
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect(await evenements(espace.tenant)).toContain("mfa.recovery_used");

    // --- régénération des codes (mot de passe + un code de secours) ---
    await page.goto("/parametres/compte#securite");
    await expect(page.getByTestId("mfa-recovery-left")).toContainText("9 codes de secours restants");
    await page.getByText("Régénérer les codes de secours").click();
    await page.locator("#regen-password").fill(PASSWORD);
    await page.locator("#regen-code").fill(premiers[1]);
    await page.getByRole("button", { name: "Générer de nouveaux codes" }).click();
    await expect(page.getByTestId("mfa-codes").locator("li")).toHaveCount(10);
    const nouveaux = await page.getByTestId("mfa-codes").locator("li").allInnerTexts();
    expect(nouveaux).not.toContain(premiers[2]);
    await page.getByRole("button", { name: "J'ai conservé mes codes" }).click();
    expect(await evenements(espace.tenant)).toContain("mfa.recovery_regenerated");
    // l'ancien code de secours ne marche plus
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    await page.getByRole("button", { name: "Utiliser un code de secours" }).click();
    await page.getByLabel("Code de secours").fill(premiers[2]);
    await page.getByRole("button", { name: "Vérifier" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Code incorrect/ })).toBeVisible();

    // --- connexion avec le code de l'application, puis désactivation ---
    await page.getByRole("button", { name: "Utiliser le code de mon application" }).click();
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await page.goto("/parametres/compte#securite");
    await page.getByText("Désactiver la double authentification").first().click();
    await page.locator("#disable-password").fill("pas-le-bon-mot-de-passe");
    await page.locator("#disable-code").fill("000000"); // le mot de passe est contrôlé d'abord : ce code n'est jamais lu
    await page.getByTestId("mfa-panel").getByRole("button", { name: "Désactiver", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Mot de passe incorrect/ })).toBeVisible();
    await page.locator("#disable-password").fill(PASSWORD);
    await page.locator("#disable-code").fill(await prochainCode(espace.suivi));
    await page.getByTestId("mfa-panel").getByRole("button", { name: "Désactiver", exact: true }).click();
    await expect(page.getByRole("button", { name: "Activer la double authentification" })).toBeVisible();
    expect(await evenements(espace.tenant)).toContain("mfa.disabled");
    expect(Number((await sql("select count(*)::int as n from user_mfa_factors where user_id = $1", [espace.userId])).rows[0].n)).toBe(0);
    // sans MFA, le mot de passe suffit de nouveau
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("connexion : session en attente inaccessible, code faux refusé, rejeu refusé, code accepté", async ({ page }, info) => {
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: true });
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    const champ = page.getByLabel("Code à 6 chiffres");
    await expect(champ).toHaveAttribute("autocomplete", "one-time-code");
    await expect(champ).toHaveAttribute("inputmode", "numeric");
    await expect(page.getByTestId("mfa-login")).toContainText("10 minutes");
    await expectNoHorizontalOverflow(page, "vérification");
    await capture(page, "verification");
    // la session ne donne accès à rien
    expect((await page.request.post("/api/session/touch", { failOnStatusCode: false })).status()).toBe(401);
    await page.goto("/parametres/compte");
    await page.waitForURL(/\/connexion/);
    await page.goto("/connexion/verification");
    await page.getByLabel("Code à 6 chiffres").fill("123456");
    await page.getByRole("button", { name: "Vérifier" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /Code incorrect/ })).toBeVisible();
    await expectNoHorizontalOverflow(page, "vérification en erreur");
    // bon code, avec un espace au milieu (copié-collé)
    const code = await prochainCode(espace.suivi);
    await page.getByLabel("Code à 6 chiffres").fill(`${code.slice(0, 3)} ${code.slice(3)}`);
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect(await evenements(espace.tenant)).toContain("account.login");
    // rejeu : le même code, pour une nouvelle connexion, est refusé
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    await page.getByLabel("Code à 6 chiffres").fill(code);
    await page.getByRole("button", { name: "Vérifier" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /déjà utilisé/ })).toBeVisible();
    // le code suivant passe
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("session en attente échue : retour à la connexion avec un message clair", async ({ page }, info) => {
    espace = await creerEspace(info, { mfa: true });
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    await sql("update sessions set expires_at = now() - interval '1 minute' where user_id = $1", [espace.userId]);
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL(/\/connexion\?verification=expiree/);
    await expect(page.getByTestId("mfa-expiree")).toBeVisible();
    await expectNoHorizontalOverflow(page, "vérification expirée");
    await capture(page, "verification-expiree");
  });

  test("« Rester connecté » : pas de jeton avant le code, appareil reconnu sans code, actions sensibles avec code", async ({ page, context }, info) => {
    test.setTimeout(90_000);
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: true });
    await saisirIdentifiants(page, espace.email, true);
    await page.waitForURL(/\/connexion\/verification/);
    // case reportée sur l'écran du code, jeton pas encore posé : sans le code, il rouvrirait une session complète
    await expect(page.getByLabel("Rester connecté sur cet appareil")).toBeChecked();
    expect((await context.cookies()).some((c) => c.name === "ns_remember")).toBe(false);
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect((await context.cookies()).some((c) => c.name === "ns_remember")).toBe(true);
    // la session expire par inactivité : l'appareil reconnu rouvre une session SANS second facteur
    await sql("delete from sessions where user_id = $1", [espace.userId]);
    await page.goto("/parametres/compte");
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion")); // la route de restauration renvoie à l'accueil
    await page.goto("/parametres/compte");
    await expect(page.getByRole("heading", { name: "Données personnelles" })).toBeVisible();
    expect((await sql("select mfa_verified_at from sessions where user_id = $1", [espace.userId])).rows[0].mfa_verified_at).toBeNull();
    expect(await evenements(espace.tenant)).toContain("account.login_remembered");
    // export : le code est exigé en plus du mot de passe (champ obligatoire), un code faux est refusé par le serveur
    const form = page.getByTestId("export-donnees");
    await expect(form.getByLabel(/Code de vérification/)).toBeVisible();
    await expect(form.getByLabel(/Code de vérification/)).toHaveAttribute("required", "");
    await form.getByLabel("Votre mot de passe").fill(PASSWORD);
    await form.getByLabel(/Code de vérification/).fill("000000");
    await form.getByRole("button", { name: "Exporter mes données" }).click();
    await expect(form.getByRole("alert")).toContainText("Code incorrect");
    await expectNoHorizontalOverflow(page, "export avec code");
    await capture(page, "export-code-demande");
    await form.getByLabel(/Code de vérification/).fill(espace.codes[0]);
    const [dl] = await Promise.all([page.waitForEvent("download"), form.getByRole("button", { name: "Exporter mes données" }).click()]);
    expect(dl.suggestedFilename()).toMatch(/^nuitsignal-donnees-.*\.zip$/);
    // le second facteur est maintenant vérifié pour cette session : le champ devient facultatif au rechargement
    await page.reload();
    await expect(page.getByTestId("export-donnees").getByLabel(/facultatif/)).toBeVisible();
    expect(erreurs, "erreurs de console").toEqual([]);
  });
});

test.describe("Compte de démonstration", () => {
  test("jamais de double authentification", async ({ page }) => {
    test.skip(!hasDatabase(), "DATABASE_URL absent : compte de démo non vérifiable sur cet environnement");
    await page.context().addCookies([{ name: "ns_vue", value: "complet", url: test.info().project.use.baseURL! }]);
    await page.goto("/parametres/compte#securite");
    await expect(page.getByTestId("mfa-demo")).toContainText("jamais de double authentification");
    await expect(page.getByRole("button", { name: "Activer la double authentification" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "compte de démo");
  });
});
