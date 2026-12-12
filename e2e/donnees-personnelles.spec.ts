import { expect, test, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { loginNewTenant, sql } from "./helpers/tenant";
import { annonce } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Données personnelles (US-123) : export du compte, demande de suppression et annulation (par reconnexion et par lien),
 * politique de confidentialité publique, rapport de conservation de l'exploitant. Chaque test crée son propre espace : le compte de démo n'est jamais supprimé.
 * Les captures (bureau, 390 px, 360 px) sont jointes aux résultats.
 */
const PASSWORD = "e2e-poche-passw0rd";
const capture = (page: Page, nom: string) => page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled", fullPage: true });
/** Erreurs de console et exceptions de la page : il ne doit y en avoir aucune. */
function surveiller(page: Page) {
  const erreurs: string[] = [];
  // /favicon.ico absent (navigateur hors PWA) et le refus attendu d'un mauvais mot de passe (403) ne comptent pas
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.endsWith("/favicon.ico") && !(m.location().url.endsWith("/api/compte/export") && /403/.test(m.text()))) erreurs.push(m.text()); });
  page.on("pageerror", (e) => erreurs.push(String(e)));
  return erreurs;
}
const tenantOf = async (tenant: string) => (await sql("select id, email from users where tenant_id = $1", [tenant])).rows[0] as { id: string; email: string };

test.describe("Compte : export et suppression", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : espace de test non modifiable sur cet environnement");
  test.use({ ...VERSION_COMPLETE, storageState: { cookies: [], origins: [] } });
  let tenant: string, drop: () => Promise<void>;
  test.beforeEach(async ({ page }, info) => { ({ tenant, drop } = await loginNewTenant(page, info, "Test données personnelles")); });
  test.afterEach(async () => { await drop?.(); });

  test("export : mot de passe exigé, archive ZIP téléchargée, événement d'audit écrit", async ({ page }) => {
    const erreurs = surveiller(page);
    await page.goto("/parametres/compte");
    const section = page.getByTestId("donnees-personnelles");
    await expect(section.getByRole("heading", { name: "Données personnelles" })).toBeVisible();
    await expect(section.getByRole("link", { name: "Politique de confidentialité" })).toHaveAttribute("href", "/confidentialite");
    await expectNoHorizontalOverflow(page, "compte");
    await capture(page, "compte-donnees-personnelles");

    const form = page.getByTestId("export-donnees");
    await form.getByLabel("Votre mot de passe").fill("pas-le-bon-mot-de-passe");
    await form.getByRole("button", { name: "Exporter mes données" }).click();
    await expect(form.getByRole("alert")).toContainText("Export impossible");

    await form.getByLabel("Votre mot de passe").fill(PASSWORD);
    const [download] = await Promise.all([page.waitForEvent("download"), form.getByRole("button", { name: "Exporter mes données" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^nuitsignal-donnees-\d{4}-\d{2}-\d{2}\.zip$/);
    const bytes = readFileSync(await download.path());
    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    const text = bytes.toString("latin1");
    for (const n of ["manifeste.json", "donnees.json", "csv/compte.csv", "LISEZ-MOI.txt"]) expect(text, n).toContain(n);
    await expect(form.getByRole("status")).toContainText("téléchargée");

    const u = await tenantOf(tenant);
    await expect.poll(async () => Number((await sql("select count(*)::int as n from audit_events where tenant_id = $1 and type = 'account.data_exported'", [tenant])).rows[0].n)).toBe(1);
    const ev = (await sql("select summary, payload from audit_events where tenant_id = $1 and type = 'account.data_exported'", [tenant])).rows[0];
    expect(JSON.stringify(ev)).not.toContain(u.email);
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("suppression : demande, déconnexion, annulation en se reconnectant", async ({ page }) => {
    const erreurs = surveiller(page);
    await page.goto("/parametres/compte");
    const suppression = page.getByRole("button", { name: "Supprimer mon compte" });
    await page.locator("#delete-password").fill(PASSWORD);
    await page.locator("#delete-confirmation").fill("supprimer pas");
    await suppression.click();
    await expect(page.getByRole("alert").filter({ hasText: /SUPPRIMER/ })).toBeVisible(); // mot de confirmation incorrect : rien n'est demandé
    expect(Number((await sql("select count(*)::int as n from account_deletions where tenant_id = $1", [tenant])).rows[0].n)).toBe(0);

    await page.locator("#delete-password").fill(PASSWORD);
    await page.locator("#delete-confirmation").fill("SUPPRIMER");
    await suppression.click();
    await page.waitForURL(/\/connexion\?suppression=demandee/);
    await expect(page.getByTestId("suppression-demandee")).toContainText("30 jours");
    await expectNoHorizontalOverflow(page, "connexion après demande");
    await capture(page, "suppression-demandee");
    const [pending] = (await sql("select purge_at, requested_at from account_deletions where tenant_id = $1 and cancelled_at is null and purged_at is null", [tenant])).rows;
    expect(Math.round((+pending.purge_at - +pending.requested_at) / 86_400_000)).toBe(30);
    // session fermée
    await page.goto("/parametres/compte");
    await page.waitForURL(/\/connexion/);

    // se reconnecter annule la suppression, mais la personne en est d'abord avertie et doit confirmer
    const u = await tenantOf(tenant);
    await page.getByLabel("Adresse e-mail").fill(u.email);
    await page.getByLabel("Mot de passe").fill(PASSWORD);
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    const avertissement = page.getByTestId("connexion-annule-suppression");
    await expect(avertissement).toContainText("Vous connecter annule cette suppression");
    expect((await sql("select cancelled_at from account_deletions where tenant_id = $1", [tenant])).rows[0].cancelled_at).toBeNull(); // rien n'est annulé avant la confirmation
    await expectNoHorizontalOverflow(page, "connexion pendant le délai de grâce");
    await capture(page, "connexion-delai-de-grace");
    await page.getByLabel("Mot de passe").fill(PASSWORD);
    await page.getByRole("button", { name: "Me connecter et annuler la suppression" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/connexion"));
    await expect(annonce(page, "suppression de votre compte est annulée")).toBeVisible();
    await expect.poll(async () => (await sql("select cancelled_via from account_deletions where tenant_id = $1", [tenant])).rows[0]?.cancelled_via).toBe("LOGIN");
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("suppression échue : la connexion est refusée entre l'échéance et la purge, la demande n'est pas annulée", async ({ page, context }) => {
    const erreurs = surveiller(page);
    const u = await tenantOf(tenant);
    await sql("insert into account_deletions (id, tenant_id, user_id, purge_at) values ($1, $2, $3, now() - interval '1 hour')", [`del_e2e_${randomBytes(4).toString("hex")}`, tenant, u.id]);
    await context.clearCookies(); // la personne n'a plus de session : elle se reconnecte
    await page.goto("/connexion");
    await page.getByLabel("Adresse e-mail").fill(u.email);
    await page.getByLabel("Mot de passe").fill(PASSWORD);
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Compte en cours de suppression définitive" })).toBeVisible();
    await expect(page).toHaveURL(/\/connexion/);
    await expectNoHorizontalOverflow(page, "connexion refusée (suppression échue)");
    await capture(page, "connexion-refusee-suppression-echue");
    expect((await sql("select cancelled_at from account_deletions where tenant_id = $1", [tenant])).rows[0].cancelled_at).toBeNull();
    await page.goto("/parametres/compte");
    await page.waitForURL(/\/connexion/); // aucune session ouverte
    expect(erreurs, "erreurs de console").toEqual([]);
  });

  test("export et suppression réservés au propriétaire du compte : un administrateur voit le motif, la route refuse (403)", async ({ page }) => {
    const erreurs = surveiller(page);
    await sql("update users set role = 'TENANT_ADMIN' where tenant_id = $1", [tenant]);
    await page.goto("/parametres/compte");
    const section = page.getByTestId("donnees-personnelles");
    await expect(page.getByTestId("donnees-reservees")).toContainText("Réservé au propriétaire du compte");
    await expect(section.getByRole("button", { name: "Supprimer mon compte" })).toHaveCount(0);
    await expect(page.getByTestId("export-donnees")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "compte (administrateur)");
    await capture(page, "compte-donnees-reservees-proprietaire");
    const res = await page.request.post("/api/compte/export", { form: { password: PASSWORD } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.message).toContain("propriétaire du compte");
    await expect.poll(async () => Number((await sql("select count(*)::int as n from audit_events where tenant_id = $1 and type = 'access.denied'", [tenant])).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(erreurs.filter((e) => !/status of 403/.test(e)), "erreurs de console").toEqual([]);
  });

  test("suppression : annulation par le lien de l'e-mail (aperçu sans effet, puis clic)", async ({ page, context }) => {
    const erreurs = surveiller(page);
    const u = await tenantOf(tenant);
    const token = randomBytes(32).toString("base64url");
    await sql("insert into account_deletions (id, tenant_id, user_id, purge_at, cancel_token_hash) values ($1, $2, $3, now() + interval '30 days', $4)", [`del_e2e_${randomBytes(4).toString("hex")}`, tenant, u.id, createHash("sha256").update(token).digest("hex")]);
    await context.clearCookies(); // la personne ouvre le lien depuis son téléphone, sans session
    await page.goto(`/compte/annulation/${token}`);
    await expect(page.getByRole("heading", { name: "Annuler la suppression de votre compte" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "lien d'annulation");
    await capture(page, "annulation-par-lien");
    expect((await sql("select cancelled_at from account_deletions where tenant_id = $1", [tenant])).rows[0].cancelled_at).toBeNull(); // l'ouverture seule n'annule rien
    await page.getByRole("button", { name: "Annuler la suppression" }).click();
    await expect(page.getByTestId("suppression-annulee")).toBeVisible();
    expect((await sql("select cancelled_via from account_deletions where tenant_id = $1", [tenant])).rows[0].cancelled_via).toBe("LINK");
    // le même lien ne sert plus
    await page.goto(`/compte/annulation/${token}`);
    await expect(page.getByRole("heading", { name: "Lien non valable" })).toBeVisible();
    await page.goto("/compte/annulation/pas-un-jeton");
    await expect(page.getByRole("heading", { name: "Lien non valable" })).toBeVisible();
    expect(erreurs.filter((e) => !/status of 40[0-9]/.test(e)), "erreurs de console").toEqual([]);
  });
});

test.describe("Politique de confidentialité (publique)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test("lisible sans compte, sommaire, tableaux sans défilement horizontal", async ({ page }) => {
    const erreurs = surveiller(page);
    await page.goto("/connexion");
    await page.getByRole("link", { name: /confidentialité/i }).first().click();
    await page.waitForURL(/\/confidentialite$/);
    const racine = page.getByTestId("politique-confidentialite");
    await expect(racine.getByRole("heading", { level: 1 })).toContainText("confidentialité");
    await expect(racine).toContainText("3 ans");
    await expect(racine).toContainText("30 jours");
    await expect(racine).toContainText("à confirmer"); // les points non établis ne sont pas inventés
    const toc = racine.getByRole("navigation").first();
    await expect(toc.getByRole("link").first()).toBeVisible();
    await expectNoHorizontalOverflow(page, "confidentialité");
    await capture(page, "politique-de-confidentialite");
    // un lien du sommaire mène à sa section
    const lien = toc.getByRole("link").nth(1);
    const href = await lien.getAttribute("href");
    await lien.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expectNoHorizontalOverflow(page, "confidentialité (ancre)");
    expect(erreurs, "erreurs de console").toEqual([]);
  });
});

test.describe("Compte de démonstration et exploitant", () => {
  test.use(VERSION_COMPLETE);
  test("le compte de démo ne peut ni exporter ni supprimer ; l'exploitant voit le rapport de conservation à blanc", async ({ page }) => {
    test.skip(!process.env.E2E_EMAIL, "compte de démo absent");
    const erreurs = surveiller(page);
    await page.goto("/parametres/compte");
    const section = page.getByTestId("donnees-personnelles");
    await expect(section).toContainText("compte de démonstration ne peut ni être exporté ni être supprimé");
    await expect(page.getByTestId("export-donnees")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Supprimer mon compte" })).toHaveCount(0);
    // la route refuse aussi directement
    const res = await page.request.post("/api/compte/export", { form: { password: process.env.E2E_PASSWORD ?? "" } });
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect(res.headers()["content-type"] ?? "").not.toContain("zip");

    const panneau = page.getByTestId("conservation-exploitant");
    const exploitant = (process.env.LLM_ADMIN_EMAILS ?? "").toLowerCase().split(",").map((e) => e.trim()).includes((process.env.E2E_EMAIL ?? "").toLowerCase());
    if (exploitant) {
      await expect(panneau).toBeVisible();
      await expect(panneau).toContainText(/Rapport à blanc|Aucun passage enregistré/);
      await panneau.scrollIntoViewIfNeeded();
    } else await expect(panneau).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "compte démo");
    await capture(page, "compte-demo-exploitant");
    expect(erreurs, "erreurs de console").toEqual([]);
  });
});
