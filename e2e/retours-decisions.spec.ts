import { expect, test, type Locator, type Page } from "@playwright/test";
import { deplierDossier } from "./helpers/dossier";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { loginNewTenant, sql } from "./helpers/tenant";
import { annonce, couper, pret, retenirActions } from "./helpers/toasts";
import { versionComplete } from "./helpers/view";

/**
 * Retours visuels des actions — décisions instantanées : la carte change avant la réponse du serveur, un refus la rétablit,
 * « Annuler » défait un report, un rejet ou une prise en compte. Version complète sur ordinateur, mode poche sur téléphone.
 * Chaque test a son propre espace et sa propre démonstration : les décisions ne touchent pas les données partagées.
 */
const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled" });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};

test.skip(!hasDatabase(), "DATABASE_URL absent : espace de test non créable sur cet environnement");
test.use({ storageState: { cookies: [], origins: [] } });

let tenant = "", drop = async () => {};
test.beforeEach(async ({ page, isMobile }, info) => {
  ({ tenant, drop } = await loginNewTenant(page, info, "Test décisions instantanées"));
  await versionComplete(page.context());
  await page.goto("/parametres/demo");
  await page.getByRole("button", { name: "Réinstaller la démonstration à la date du jour" }).click();
  await expect(page.getByText("Démonstration réinstallée à la date du jour.")).toBeVisible({ timeout: 30_000 });
  if (isMobile) await page.context().clearCookies({ name: "ns_vue" });
});
test.afterEach(() => drop());

type Option = { type: string; executionMode: string; audit: { verdict: string } };
type Dossier = { code: string; veto: boolean; selected: number; candidates: Option[] };
const ouverts = async (): Promise<Dossier[]> => (await sql("select code, veto, selected, candidates from opportunities where tenant_id = $1 and status = 'OPEN' order by code", [tenant])).rows;
const etat = async (code: string) => (await sql("select status, decision from opportunities where tenant_id = $1 and code = $2", [tenant, code])).rows[0];
/** Lignes du journal écrites pour un dossier, dans l'ordre. */
const journal = async (code: string): Promise<string[]> => (await sql("select type from audit_events where tenant_id = $1 and payload->>'code' = $2 and type like 'opportunity.%' order by created_at", [tenant, code])).rows.map((r) => r.type);

const cartes = (page: Page) => page.locator('[data-testid="situation"], article.sit');
const carte = (page: Page, code: string) => cartes(page).filter({ hasText: code });
const provisoire = (zone: Page | Locator) => zone.getByTestId("decision-provisoire");
/** Bouton « Différer » d'une carte de la file : sur téléphone, il est rangé dans le menu « … ». */
async function differerCarte(page: Page, code: string, isMobile: boolean): Promise<Locator> {
  const c = carte(page, code);
  if (isMobile) { await pret(c.locator("summary")); await c.locator("summary").click(); }
  const b = c.getByRole("button", { name: "Différer de 3 jours" });
  await pret(b);
  return b;
}
const zoneDecision = (page: Page, isMobile: boolean) => (isMobile ? page.getByTestId("barre-decision") : page.locator("#decision"));

test("Différer depuis la file : la carte change avant la réponse ; « Annuler » rétablit et le journal garde les deux lignes", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => !x.veto)!;
  await page.goto("/");
  const bouton = await differerCarte(page, o.code, isMobile);
  const retenue = await retenirActions(page);
  await bouton.click();
  const c = carte(page, o.code);
  await expect(provisoire(c)).toContainText("Différé");
  await expect(provisoire(c)).toContainText("En cours de confirmation");
  await expect(provisoire(c), "la décision s'affiche là où l'on regarde").toBeInViewport();
  await expect(c.getByRole("button", { name: /^(Approuver|Retenir l'inaction|Différer de 3 jours)$/ })).toHaveCount(0);
  expect((await etat(o.code)).status, "le serveur n'a encore rien reçu").toBe("OPEN");
  await expectNoHorizontalOverflow(page, "décision provisoire");
  await capture(page, "retours-decision-provisoire");
  await retenue.ouvrir();
  await expect(carte(page, o.code)).toHaveCount(0);
  const toast = annonce(page, `Dossier ${o.code} différé de 3 jours.`);
  await expect(toast).toBeVisible();
  await expectNoHorizontalOverflow(page, "notification avec annulation");
  const annuler = toast.getByRole("button", { name: "Annuler" });
  expect(Math.min((await annuler.boundingBox())!.height, (await annuler.boundingBox())!.width), "cible tactile").toBeGreaterThanOrEqual(43.5);
  await capture(page, "retours-decision-annuler");
  expect((await etat(o.code)).status).toBe("DEFERRED");
  await annuler.click();
  await expect(annonce(page, "Dossier rouvert.")).toBeVisible();
  await expect(carte(page, o.code)).toHaveCount(1);
  await expect(provisoire(page)).toHaveCount(0);
  expect((await etat(o.code)).status).toBe("OPEN");
  expect(await journal(o.code)).toEqual(["opportunity.deferred", "opportunity.reopened"]);
});

test("Rejeter un dossier sous veto, puis « Annuler » : rouvert, les deux lignes au journal", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => x.veto)!;
  await page.goto(`/dossier/${o.code}`);
  const zone = zoneDecision(page, isMobile);
  const rejeter = zone.getByRole("button", { name: "Rejeter la proposition" });
  await pret(rejeter);
  const retenue = await retenirActions(page);
  await rejeter.click();
  await expect(provisoire(zone)).toContainText("Rejeté");
  await expect(provisoire(zone)).toBeInViewport();
  await expect(rejeter).toBeHidden();
  expect((await etat(o.code)).status).toBe("OPEN");
  await capture(page, "retours-decision-dossier");
  await retenue.ouvrir();
  await expect(page.getByText("Proposition rejetée", { exact: true }).first()).toBeVisible();
  const toast = annonce(page, `Proposition rejetée (${o.code}).`);
  await toast.getByRole("button", { name: "Annuler" }).click();
  await expect(zone.getByRole("button", { name: "Rejeter la proposition" })).toBeVisible();
  await expect(annonce(page, "Dossier rouvert.")).toBeVisible();
  expect(await etat(o.code)).toMatchObject({ status: "OPEN", decision: null });
  expect(await journal(o.code)).toEqual(["opportunity.rejected", "opportunity.reopened"]);
});

test("« Annuler » disparaît dès qu'un autre geste porte sur le même dossier", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => !x.veto)!;
  await page.goto(`/dossier/${o.code}`);
  const zone = zoneDecision(page, isMobile);
  const differer = zone.getByRole("button", { name: "Différer de 3 jours" });
  await pret(differer);
  await differer.click();
  const toast = annonce(page, `Dossier ${o.code} différé de 3 jours.`);
  await expect(toast).toBeVisible();
  const rouvrir = isMobile ? zone.getByRole("button", { name: "Rouvrir le dossier" }) : page.getByRole("button", { name: "Rouvrir le dossier" });
  await rouvrir.click();
  await expect(toast).toHaveCount(0);
});

test("Refus du serveur : la carte revient en arrière et l'erreur s'affiche", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => !x.veto)!;
  await page.goto("/");
  const bouton = await differerCarte(page, o.code, isMobile);
  const retenue = await retenirActions(page);
  await bouton.click();
  const c = carte(page, o.code);
  await expect(provisoire(c)).toContainText("Différé");
  // entre-temps, le dossier a été tranché ailleurs : le serveur refusera
  await sql("update opportunities set status = 'EXPIRED' where tenant_id = $1 and code = $2", [tenant, o.code]);
  await retenue.ouvrir();
  await expect(c.getByRole("alert")).toContainText("Ce dossier n'est plus ouvert.");
  await expect(provisoire(c)).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Différer de 3 jours" })).toBeVisible();
  await expect(c.getByRole("button", { name: "Différer de 3 jours" }), "le focus revient au geste refusé").toBeFocused();
  await expect(annonce(page, "différé de 3 jours")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "refus après affichage optimiste");
  await capture(page, "retours-decision-refus");
});

test("Refus dans un menu refermé entre-temps : il s'annonce par notification", async ({ page, isMobile }) => {
  test.skip(!isMobile, "menu « … » du mode poche");
  const o = (await ouverts()).find((x) => !x.veto)!;
  await page.goto("/");
  const bouton = await differerCarte(page, o.code, true);
  const retenue = await retenirActions(page);
  await bouton.click();
  await expect(provisoire(carte(page, o.code))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(carte(page, o.code).locator("details")).not.toHaveAttribute("open", "");
  await sql("update opportunities set status = 'EXPIRED' where tenant_id = $1 and code = $2", [tenant, o.code]);
  await retenue.ouvrir();
  await expect(annonce(page, "Ce dossier n'est plus ouvert.")).toBeVisible();
});

test("Connexion perdue : la carte revient ; « Réessayer » la change de nouveau et aboutit", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => x.veto)!;
  await page.goto(`/dossier/${o.code}`);
  const zone = zoneDecision(page, isMobile);
  const rejeter = zone.getByRole("button", { name: "Rejeter la proposition" });
  await pret(rejeter);
  const reseau = await couper(page);
  await rejeter.click();
  await expect(zone.getByRole("alert")).toContainText("Le serveur est injoignable");
  await expect(rejeter).toBeVisible();
  await expect(provisoire(zone)).toHaveCount(0);
  reseau.retablir();
  const retenue = await retenirActions(page);
  await annonce(page, "Connexion perdue").getByRole("button", { name: "Réessayer" }).click();
  await expect(provisoire(zone)).toContainText("Rejeté");
  await retenue.ouvrir();
  await expect(annonce(page, `Proposition rejetée (${o.code}).`)).toBeVisible();
  expect((await etat(o.code)).decision).toBe("REJECTED");
});

test("Approuver : affiché aussitôt, rien à annuler ; l'écriture montre sa progression dans le bloc verrouillé", async ({ page, isMobile }) => {
  const o = (await ouverts()).find((x) => { const c = x.candidates[x.selected]; return !x.veto && c.executionMode === "API_PRICELABS" && c.type !== "NO_ACTION" && c.audit.verdict !== "REJECT"; });
  expect(o, "la démonstration doit comporter une option écrite chez PriceLabs").toBeTruthy();
  await page.goto(`/dossier/${o!.code}`);
  const zone = zoneDecision(page, isMobile);
  const approuver = zone.getByRole("button", { name: "Approuver", exact: true });
  await pret(approuver);
  const commentaire = isMobile ? zone.getByLabel(/Commentaire obligatoire/) : zone.getByLabel(/Commentaire d'approbation/);
  if (await commentaire.count()) await expect(async () => { await commentaire.fill("Validé après relecture du dossier"); await expect(approuver).toBeEnabled({ timeout: 1_000 }); }).toPass();
  let retenue = await retenirActions(page);
  await approuver.click();
  await expect(provisoire(zone)).toContainText("Approuvé");
  expect((await etat(o!.code)).status).toBe("OPEN");
  await retenue.ouvrir();
  const fait = annonce(page, "Décision enregistrée.");
  await expect(fait).toBeVisible();
  await expect(fait.getByRole("button", { name: "Annuler" })).toHaveCount(0);

  if (isMobile) await deplierDossier(page);
  const ecrire = page.getByRole("button", { name: "Recontrôler puis écrire" });
  await pret(ecrire);
  retenue = await retenirActions(page);
  await ecrire.click();
  const progression = page.getByTestId("progression-ecriture");
  await expect(progression).toBeVisible();
  await expect(progression.getByRole("progressbar", { name: "Écriture simulée en cours" })).toBeVisible();
  await expect(progression).toContainText(/[1-9]\d* s/);
  await expect(page.locator("form").filter({ has: progression }).locator("button")).toBeDisabled();
  // l'écriture est annoncée par la région vocale permanente, hors de la carte occupée
  await expect(page.getByTestId("annonce-etat")).toContainText("Écriture simulée en cours");
  await expectNoHorizontalOverflow(page, "écriture en cours");
  await progression.scrollIntoViewIfNeeded();
  await capture(page, "retours-ecriture-progression");
  await retenue.ouvrir();
  await expect(annonce(page, "Exécution enregistrée.")).toBeVisible();
  await expect(progression).toHaveCount(0);
});

test("Alerte : prise en compte affichée aussitôt ; « Annuler » la remet à traiter, les deux lignes au journal", async ({ page }) => {
  const id = `alr_e2e_dec_${Date.now().toString(36)}${test.info().parallelIndex}`, titre = "Écart de test à prendre en compte";
  await sql("insert into execution_alerts (id, tenant_id, kind, severity, title, detail, dedupe_key) values ($1, $2, 'DRIFT', 'CRITICAL', $3, 'Le prix relu diffère de celui écrit.', $1)", [id, tenant, titre]);
  await page.goto("/alertes");
  const alerte = page.getByTestId("alert-card").filter({ hasText: titre });
  const prendre = alerte.getByRole("button", { name: "Prendre en compte" });
  await pret(prendre);
  const retenue = await retenirActions(page);
  await prendre.click();
  await expect(provisoire(alerte)).toContainText("Prise en compte");
  await expect(prendre).toBeHidden();
  const statut = async () => (await sql("select status from execution_alerts where id = $1", [id])).rows[0].status;
  expect(await statut()).toBe("OPEN");
  await expectNoHorizontalOverflow(page, "alerte, prise en compte provisoire");
  await retenue.ouvrir();
  await expect(alerte).toHaveAttribute("data-status", "ACKNOWLEDGED");
  await annonce(page, "Alerte prise en compte.").getByRole("button", { name: "Annuler" }).click();
  await expect(alerte).toHaveAttribute("data-status", "OPEN");
  await expect(annonce(page, "Alerte de nouveau à traiter.")).toBeVisible();
  await expect(alerte.getByRole("button", { name: "Prendre en compte" })).toBeVisible();
  const lignes = (await sql("select type from audit_events where tenant_id = $1 and payload->>'alertId' = $2 order by created_at", [tenant, id])).rows.map((r) => r.type);
  expect(lignes).toEqual(["alert.acknowledged", "alert.reopened"]);
});
