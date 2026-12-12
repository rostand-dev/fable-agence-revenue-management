import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { creerEspace, PASSWORD, prochainCode, saisirIdentifiants, type Espace } from "./helpers/mfa";
import { ajouterAuthentificateur, baseAdresseIp, baseLocalhost } from "./helpers/passkeys";
import { hasDatabase } from "./helpers/roles";
import { sql } from "./helpers/tenant";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Passkeys (US-010, PR 2) avec l'authentificateur virtuel de Chromium : ajout (mot de passe exigé), codes de secours au premier facteur, renommage,
 * connexion sans mot de passe, passkey comme second facteur, rejeu (compteur), retrait avec preuve par passkey, passkeys désactivées hors des origines déclarées.
 * Chromium refuse une adresse IP comme RP ID : ces tests s'ouvrent sur `localhost` (WEBAUTHN_RP_ID=localhost, WEBAUTHN_ORIGINS=http://localhost:PORT),
 * le reste de la suite reste sur 127.0.0.1 où les passkeys sont désactivées comme sur une preview. Captures (bureau, 390 px, 360 px) jointes aux résultats.
 */
const LOCAL = baseLocalhost();
const capture = (page: Page, nom: string) => page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled", fullPage: true });
function surveiller(page: Page) {
  const erreurs: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.endsWith("/favicon.ico")) erreurs.push(m.text()); });
  page.on("pageerror", (e) => erreurs.push(String(e)));
  return erreurs;
}
const evenements = async (tenant: string) => (await sql("select type from audit_events where tenant_id = $1", [tenant])).rows.map((r) => r.type as string);
const credential = async (userId: string) => (await sql("select * from webauthn_credentials where user_id = $1 order by created_at", [userId])).rows;
const GENERIC = /n'a pas pu être vérifiée/;

test.describe("Passkeys", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : espaces de test non créables sur cet environnement");
  test.use({ ...VERSION_COMPLETE, baseURL: LOCAL, storageState: { cookies: [], origins: [] } });
  let espace: Espace;
  test.afterEach(async () => { await espace?.drop(); });

  test("parcours complet : ajouter, renommer, connexion sans mot de passe, rejeu refusé, second facteur, retirer avec une passkey", async ({ page }, info) => {
    test.setTimeout(180_000);
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: false });
    const virtuel = await ajouterAuthentificateur(page);
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));

    // --- ajout : mot de passe exigé ---
    await page.goto("/parametres/compte#securite");
    const panneau = page.getByTestId("passkey-panel");
    await expect(panneau).toBeVisible();
    await expect(page.getByTestId("passkey-aucune")).toBeVisible();
    await expectNoHorizontalOverflow(page, "passkeys vides");
    await capture(page, "passkeys-vide");
    await expect(page.locator("#passkey-name")).toBeVisible(); // aucune passkey : le formulaire d'ajout est ouvert
    await page.locator("#passkey-name").fill("Mon téléphone");
    await page.getByRole("button", { name: "Ajouter cette passkey" }).click();
    await expect(panneau.getByRole("alert").filter({ hasText: /saisissez votre mot de passe/ })).toBeVisible();
    await page.locator("#passkey-password").fill("pas-le-bon-mot-de-passe");
    await page.getByRole("button", { name: "Ajouter cette passkey" }).click();
    await expect(panneau.getByRole("alert").filter({ hasText: /Mot de passe incorrect/ })).toBeVisible();
    expect(await credential(espace.userId)).toHaveLength(0);
    await page.locator("#passkey-password").fill(PASSWORD);
    await page.getByRole("button", { name: "Ajouter cette passkey" }).click();
    // premier facteur du compte : dix codes de secours, montrés une seule fois
    const codes = page.getByTestId("mfa-codes");
    await expect(codes).toBeVisible();
    await expect(codes.locator("li")).toHaveCount(10);
    await expectNoHorizontalOverflow(page, "codes de secours après passkey");
    await capture(page, "passkeys-codes-de-secours");
    await codes.getByRole("button", { name: "J'ai conservé mes codes" }).click();
    const liste = page.getByTestId("passkey-liste");
    await expect(liste.getByTestId("passkey-nom")).toContainText("Mon téléphone");
    await expectNoHorizontalOverflow(page, "passkey ajoutée");
    await capture(page, "passkeys-liste");
    const [ligne] = await credential(espace.userId);
    expect(ligne).toMatchObject({ name: "Mon téléphone" });
    const compteurInitial = Number(ligne.counter); // l'authentificateur virtuel annonce déjà 1 à la création
    expect((await virtuel.identifiants())).toHaveLength(1);
    expect(await evenements(espace.tenant)).toContain("passkey.added");

    // --- renommage ---
    await liste.getByText("Renommer", { exact: true }).click();
    await page.getByLabel("Nouveau nom").fill("Téléphone de Léa");
    await liste.getByRole("button", { name: "Enregistrer le nom" }).click();
    await expect(liste.getByTestId("passkey-nom")).toContainText("Téléphone de Léa");

    // --- connexion sans mot de passe ---
    await page.context().clearCookies();
    await page.goto("/connexion");
    const bouton = page.getByRole("button", { name: "Se connecter avec une passkey" });
    await expect(bouton).toBeVisible();
    await expectNoHorizontalOverflow(page, "connexion avec bouton passkey");
    await capture(page, "passkeys-connexion");
    await bouton.click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    const [s] = (await sql("select mfa_verified_at, password_verified_at, mfa_pending from sessions where user_id = $1 order by created_at desc", [espace.userId])).rows;
    expect(s.mfa_verified_at).not.toBeNull();
    expect(s.password_verified_at).toBeNull();
    expect(s.mfa_pending).toBe(false);
    expect(await evenements(espace.tenant)).toContain("passkey.login");
    expect(Number((await credential(espace.userId))[0].counter)).toBeGreaterThan(compteurInitial);
    // la session est complète : la page Compte s'ouvre
    await page.goto("/parametres/compte#securite");
    await expect(page.getByTestId("passkey-liste")).toBeVisible();

    // --- rejeu : un compteur qui ne progresse pas (authentificateur cloné) est refusé, avec le message unique ---
    await sql("update webauthn_credentials set counter = 100000 where user_id = $1", [espace.userId]);
    await page.context().clearCookies();
    await page.goto("/connexion");
    await page.getByRole("button", { name: "Se connecter avec une passkey" }).click();
    await expect(page.getByRole("alert").filter({ hasText: GENERIC })).toBeVisible();
    await expect(page).toHaveURL(/\/connexion/);
    expect(Number((await credential(espace.userId))[0].counter)).toBe(100000);
    await expectNoHorizontalOverflow(page, "connexion refusée");
    await capture(page, "passkeys-connexion-refusee");
    await sql("update webauthn_credentials set counter = $2 where user_id = $1", [espace.userId, compteurInitial]);
    // le virtuel garde son propre compteur, plus grand : la connexion repasse
    await page.getByRole("button", { name: "Se connecter avec une passkey" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));

    // --- second facteur : mot de passe, puis passkey ---
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    await expect(page.getByTestId("passkey-second-facteur")).toBeVisible();
    await expect(page.getByLabel("Code de secours")).toBeVisible(); // pas d'application d'authentification : seuls les codes de secours
    await expectNoHorizontalOverflow(page, "vérification avec passkey");
    await capture(page, "passkeys-verification");
    expect((await page.request.post("/api/session/touch", { failOnStatusCode: false })).status()).toBe(401); // session en attente : aucun accès
    await page.getByTestId("passkey-second-facteur").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    expect((await evenements(espace.tenant)).filter((t) => t === "account.login").length).toBeGreaterThan(0);

    // --- retrait : mot de passe puis passkey vérifiée (à la place du code) ---
    await page.goto("/parametres/compte#securite");
    const item = page.getByTestId("passkey-item").first();
    await item.getByText("Retirer", { exact: true }).click();
    await item.locator('input[name="password"]').fill(PASSWORD);
    await item.getByRole("button", { name: "Retirer cette passkey" }).click();
    await expect(item.getByRole("alert")).toBeVisible(); // second facteur manquant : refusé
    expect(await credential(espace.userId)).toHaveLength(1);
    await item.getByRole("button", { name: "Vérifier avec ma passkey" }).click();
    await expect(item.getByText("Passkey vérifiée")).toBeVisible();
    await item.locator('input[name="password"]').fill(PASSWORD); // le formulaire s'est vidé après le refus
    await expectNoHorizontalOverflow(page, "retrait avec passkey");
    await capture(page, "passkeys-retrait");
    await item.getByRole("button", { name: "Retirer cette passkey" }).click();
    await expect(page.getByTestId("passkey-aucune")).toBeVisible();
    expect(await credential(espace.userId)).toHaveLength(0);
    expect(await evenements(espace.tenant)).toContain("passkey.removed");
    expect(Number((await sql("select count(*)::int as n from mfa_recovery_codes where user_id = $1", [espace.userId])).rows[0].n)).toBe(0);
    // plus de second facteur : le mot de passe suffit de nouveau
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion") && !u.pathname.startsWith("/connexion/verification"));
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("avec l'application d'authentification : l'écran propose la passkey ET le code ; la passkey s'ajoute sans nouveaux codes", async ({ page }, info) => {
    test.setTimeout(120_000);
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: true });
    await ajouterAuthentificateur(page);
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    // pas encore de passkey : seul le code
    await expect(page.getByTestId("passkey-second-facteur")).toHaveCount(0);
    await page.getByLabel("Code à 6 chiffres").fill(await prochainCode(espace.suivi));
    await page.getByRole("button", { name: "Vérifier" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));

    // second facteur frais : seul le mot de passe est demandé pour ajouter une passkey
    await page.goto("/parametres/compte#securite");
    await page.locator("#passkey-password").fill(PASSWORD); // aucune passkey : le formulaire d'ajout est ouvert
    await page.getByRole("button", { name: "Ajouter cette passkey" }).click();
    await expect(page.getByTestId("passkey-liste").getByTestId("passkey-nom")).toBeVisible();
    await expect(page.getByTestId("mfa-codes")).toHaveCount(0); // l'application d'authentification a déjà ses codes
    await expect(page.getByTestId("mfa-recovery-left")).toContainText("10 codes de secours restants");

    // reconnexion : passkey ou code, au choix
    await page.context().clearCookies();
    await saisirIdentifiants(page, espace.email);
    await page.waitForURL(/\/connexion\/verification/);
    await expect(page.getByTestId("passkey-second-facteur")).toBeVisible();
    await expect(page.getByLabel("Code à 6 chiffres")).toBeVisible();
    await expectNoHorizontalOverflow(page, "vérification passkey et code");
    await capture(page, "passkeys-verification-et-code");
    await page.getByTestId("passkey-second-facteur").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));

    // actions « à chaque fois » (désactiver l'application) : la passkey vérifiée remplace le code
    await page.goto("/parametres/compte#securite");
    await page.getByText("Désactiver la double authentification").first().click();
    await page.locator("#disable-password").fill(PASSWORD);
    await page.getByTestId("mfa-active").getByRole("button", { name: "Vérifier avec ma passkey" }).last().click();
    await expect(page.getByTestId("mfa-active").getByText("Passkey vérifiée").last()).toBeVisible();
    await page.getByTestId("mfa-panel").getByRole("button", { name: "Désactiver", exact: true }).click();
    await expect(page.getByRole("button", { name: "Activer la double authentification" })).toBeVisible();
    expect(await evenements(espace.tenant)).toContain("mfa.disabled");
    // la passkey garde le compte protégé : codes de secours conservés
    expect(Number((await sql("select count(*)::int as n from mfa_recovery_codes where user_id = $1", [espace.userId])).rows[0].n)).toBe(10);
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("adresse non déclarée (preview) : passkeys masquées avec un message, le TOTP reste disponible", async ({ page }, info) => {
    const erreurs = surveiller(page);
    espace = await creerEspace(info, { mfa: false });
    const ip = baseAdresseIp();
    await page.context().addCookies([{ name: "ns_vue", value: "complet", url: ip }]);
    await page.goto(`${ip}/connexion`);
    await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Se connecter avec une passkey" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "connexion sans passkey");
    await page.getByLabel("Adresse e-mail").fill(espace.email);
    await page.getByLabel("Mot de passe").fill(PASSWORD);
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await page.goto(`${ip}/parametres/compte#securite`);
    await expect(page.getByTestId("passkeys-indisponibles")).toContainText("Passkeys indisponibles sur cette adresse");
    await expect(page.getByRole("button", { name: "Ajouter une passkey" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Activer la double authentification" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "passkeys indisponibles");
    await capture(page, "passkeys-indisponibles");
    // les actions refusent aussi, quelle que soit l'interface
    expect(erreurs, "erreurs de console").toEqual([]);
  });
});

test.describe("Compte de démonstration", () => {
  test("jamais de passkey", async ({ page }) => {
    test.skip(!hasDatabase(), "DATABASE_URL absent : compte de démo non vérifiable sur cet environnement");
    await page.context().addCookies([{ name: "ns_vue", value: "complet", url: test.info().project.use.baseURL! }]);
    await page.goto("/parametres/compte#securite");
    await expect(page.getByTestId("passkey-demo")).toContainText("jamais de passkey");
    await expect(page.getByRole("button", { name: "Ajouter une passkey" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "compte de démo");
  });
});
