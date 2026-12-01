import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { annonce, couper, focusPlace } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";
import { useCreated } from "./helpers/properties";

/**
 * Retours visuels des actions — notifications.
 * Les actions qui écrivent réécrivent la valeur déjà enregistrée ; les autres sont retenues ou coupées par le navigateur de test :
 * les données partagées de la démonstration ne changent pas.
 */
const crees = useCreated();

const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`) });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};
/** Attend que l'élément soit pris en charge par la page : avant cela, un clic partirait en envoi natif. */
const pret = (el: Locator) => expect.poll(() => el.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))), { message: "page prête" }).toBe(true);
const estAction = (route: Route) => route.request().method() === "POST" && !!route.request().headers()["next-action"];

/** Retient les envois d'actions serveur jusqu'à `liberer`. */
async function retenirActions(page: Page) {
  const envois: Route[] = [];
  await page.route("**/*", async (route) => { if (estAction(route)) { envois.push(route); return; } await route.fallback(); });
  return { nombre: () => envois.length, liberer: async () => { for (const r of envois.splice(0)) await r.fallback(); } };
}
const boite = async (el: Locator) => (await el.boundingBox())!;

/** La notification est entièrement visible, à sa place, sans couvrir les bandes de bas d'écran ; ses boutons restent assez grands au doigt. */
async function bienPlacee(page: Page, toast: Locator) {
  // l'apparition glisse de quelques pixels
  await toast.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  const { width, height } = page.viewportSize()!;
  const t = await boite(toast);
  expect(t.x).toBeGreaterThanOrEqual(0);
  expect(t.x + t.width).toBeLessThanOrEqual(width + 0.5);
  if (width >= 768) {
    expect(t.x + t.width, "à droite").toBeGreaterThan(width - 40);
    expect(t.y, "en haut").toBeLessThan(180);
    for (const bande of await page.locator(".topbar:visible, .fn-top:visible").all()) { const b = await boite(bande); expect(t.y, "sous l'en-tête").toBeGreaterThanOrEqual(b.y + b.height - 0.5); }
  } else {
    expect(t.y + t.height, "en bas").toBeGreaterThan(height * 0.6);
    for (const bande of await page.locator(".bottombar:visible, .pk-bar:visible").all()) expect(t.y + t.height, "au-dessus de la barre basse").toBeLessThanOrEqual((await boite(bande)).y + 0.5);
  }
  for (const b of await toast.getByRole("button").all()) {
    const r = await boite(b);
    expect(Math.min(r.width, r.height), "cible tactile").toBeGreaterThanOrEqual(43.5);
  }
  await expectNoHorizontalOverflow(page, "notification affichée");
}

test.describe("Version complète", () => {
  test.use(VERSION_COMPLETE);

  /** Formulaire « Nom de l'espace » : envoyer la valeur affichée la réécrit à l'identique. */
  async function nomEspace(page: Page) {
    await page.goto("/parametres/compte");
    const champ = page.locator("#tenantName"), formulaire = page.locator("form").filter({ has: champ });
    const bouton = formulaire.getByRole("button", { name: "Enregistrer le nom" });
    await pret(bouton);
    return { champ, formulaire, bouton };
  }
  const trop_court = async (champ: Locator) => { await champ.evaluate((e: HTMLInputElement) => e.removeAttribute("minlength")); await champ.fill("x"); };

  test("Réussite : notification annoncée sans prendre le focus, puis effacée ; aucun bandeau", async ({ page }) => {
    const { champ, formulaire } = await nomEspace(page);
    await expect(page.locator(".toaster"), "zone présente avant la première annonce").toBeAttached();
    await champ.press("Enter");
    const toast = annonce(page, "Nom de l'espace enregistré.");
    await expect(toast).toBeVisible();
    const zone = page.getByRole("status").filter({ has: toast });
    await expect(zone).toHaveAttribute("aria-live", "polite");
    await expect(champ).toBeFocused();
    await expect(formulaire.locator(".banner")).toHaveCount(0);
    await bienPlacee(page, toast);
    await capture(page, "retours-toast-reussite");
    await page.waitForTimeout(3_000);
    await expect(toast).toBeVisible();
    await expect(toast).toBeHidden({ timeout: 5_000 });
  });

  test("La notification reste tant qu'on s'y arrête, et se ferme à la demande", async ({ page }) => {
    const { champ } = await nomEspace(page);
    await champ.press("Enter");
    // le champ est rendu : fermer la notification y ramènera
    await expect(champ).toBeFocused();
    const toast = annonce(page, "Nom de l'espace enregistré."), fermer = toast.getByRole("button", { name: "Fermer la notification" });
    await fermer.focus();
    await page.waitForTimeout(6_500);
    await expect(toast).toBeVisible();
    await fermer.press("Enter");
    await expect(toast).toBeHidden();
    await expect(champ, "le focus revient d'où il venait").toBeFocused();
  });

  test("Au doigt, toucher la notification ne la retient pas ; à la souris, la survoler la retient", async ({ page, isMobile }) => {
    const { champ } = await nomEspace(page);
    await champ.press("Enter");
    const toast = annonce(page, "Nom de l'espace enregistré.");
    await toast.locator("p").hover();
    if (isMobile) { await expect(toast).toBeHidden({ timeout: 8_000 }); return; }
    await page.waitForTimeout(6_500);
    await expect(toast).toBeVisible();
    await page.mouse.move(5, 5);
    await expect(toast).toBeHidden({ timeout: 8_000 });
  });

  test("Refus : le message reste sous le champ en cause, puis disparaît dès la saisie", async ({ page }) => {
    const { champ, formulaire, bouton } = await nomEspace(page);
    const initial = await champ.inputValue();
    await trop_court(champ);
    await bouton.click();
    const erreur = formulaire.getByRole("alert");
    await expect(erreur).toContainText("entre 2 et 80");
    await expect(champ).toHaveAttribute("aria-invalid", "true");
    await expect(champ).toHaveAccessibleDescription(/entre 2 et 80/);
    const [e, c] = [await boite(erreur), await boite(champ)];
    expect(e.y, "sous le champ").toBeGreaterThanOrEqual(c.y + c.height - 1);
    expect(e.y - (c.y + c.height)).toBeLessThan(80);
    await expect(page.getByTestId("toast")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "refus sous le champ");
    await erreur.scrollIntoViewIfNeeded();
    await capture(page, "retours-erreur-champ");
    await page.waitForTimeout(6_000);
    await expect(erreur).toBeVisible();
    await champ.fill(initial);
    await expect(formulaire.getByRole("alert")).toHaveCount(0);
    await expect(champ).not.toHaveAttribute("aria-invalid");
  });

  test("Action puis changement de page : le résultat est annoncé sur la nouvelle page", async ({ page }) => {
    for (const cas of [{ refus: false, texte: "Nom de l'espace enregistré." }, { refus: true, texte: "entre 2 et 80" }]) {
      await page.unrouteAll({ behavior: "wait" });
      const { champ, bouton } = await nomEspace(page);
      if (cas.refus) await trop_court(champ);
      const actions = await retenirActions(page);
      await bouton.click();
      await expect.poll(() => actions.nombre()).toBe(1);
      await page.locator('a[href="/logements"]:visible').first().click();
      await page.waitForTimeout(600);
      await actions.liberer();
      await expect(page).toHaveURL(/\/logements$/);
      await expect(page.getByRole("heading", { level: 1, name: "Vos logements" })).toBeVisible();
      const toast = annonce(page, cas.texte);
      await expect(toast, cas.texte).toBeVisible();
      await expect(toast).toHaveAttribute("data-kind", cas.refus ? "error" : "ok");
    }
  });

  test("Action puis retour en arrière : le refus est annoncé quand même", async ({ page }) => {
    await page.goto("/logements");
    await page.goto("/parametres");
    await pret(page.locator('a[href="/parametres/compte"]:visible').first());
    await page.locator('a[href="/parametres/compte"]:visible').first().click();
    const champ = page.locator("#tenantName"), bouton = page.getByRole("button", { name: "Enregistrer le nom" });
    await pret(bouton);
    await trop_court(champ);
    const actions = await retenirActions(page);
    await bouton.click();
    await expect.poll(() => actions.nombre()).toBe(1);
    await page.goBack();
    await page.waitForTimeout(600);
    await actions.liberer();
    await expect(page).toHaveURL(/\/parametres$/);
    await expect(annonce(page, "entre 2 et 80")).toHaveAttribute("data-kind", "error");
  });

  test("Connexion perdue : notification « Réessayer », saisie conservée, puis réussite", async ({ page }) => {
    const erreurs: string[] = []; page.on("pageerror", (e) => erreurs.push(e.message));
    const { champ, formulaire, bouton } = await nomEspace(page);
    const initial = await champ.inputValue();
    const reseau = await couper(page);
    await bouton.click();
    const toast = annonce(page, "Connexion perdue");
    await expect(toast).toHaveAttribute("data-kind", "error");
    await expect(formulaire.getByRole("alert")).toContainText("rien n'a été confirmé");
    await expect(champ).toHaveValue(initial);
    await expect(bouton).toBeEnabled();
    await bienPlacee(page, toast);
    await capture(page, "retours-connexion-perdue");
    reseau.retablir();
    // le renvoi se voit comme un envoi : bouton en attente, un seul départ
    const actions = await retenirActions(page);
    await toast.getByRole("button", { name: "Réessayer" }).click();
    await expect.poll(() => actions.nombre()).toBe(1);
    await expect(formulaire.locator("button[data-pending]")).toContainText("Enregistrement…");
    await expect(champ).toBeDisabled();
    await actions.liberer();
    await expect(annonce(page, "Nom de l'espace enregistré.")).toBeVisible();
    await expect(champ).toHaveValue(initial);
    await expect(toast).toHaveCount(0);
    await expect(formulaire.getByRole("alert")).toHaveCount(0);
    expect(reseau.tentatives()).toBe(1);
    expect(erreurs, "erreurs JavaScript").toEqual([]);
  });

  test("« Réessayer » disparaît dès que la saisie change ou qu'un autre envoi part", async ({ page }) => {
    const { champ, bouton } = await nomEspace(page);
    const initial = await champ.inputValue();
    const reseau = await couper(page);
    await bouton.click();
    const toast = annonce(page, "Connexion perdue");
    await expect(toast).toBeVisible();
    await champ.fill(`${initial} bis`);
    await expect(toast).toHaveCount(0);
    await champ.fill(initial);
    await bouton.click();
    await expect(toast).toBeVisible();
    // nouvel envoi, retenu : la proposition précédente ne peut plus doubler celui-ci
    const actions = await retenirActions(page);
    await bouton.click();
    await expect.poll(() => actions.nombre()).toBe(1);
    await expect(toast).toHaveCount(0);
    expect(reseau.tentatives()).toBe(2);
  });

  test("Après 20 s sans réponse, le bouton dit que c'est plus long que prévu", async ({ page }) => {
    await page.clock.install();
    const { bouton } = await nomEspace(page);
    const actions = await retenirActions(page);
    await bouton.click();
    await expect.poll(() => actions.nombre()).toBe(1);
    const attente = page.locator("button[data-pending]");
    await page.clock.runFor(1_000);
    await expect(attente).toHaveText("Enregistrement…");
    await page.clock.runFor(20_000);
    await expect(attente).toHaveText("Ça prend plus longtemps que prévu…");
    await expectNoHorizontalOverflow(page, "attente longue");
    await attente.scrollIntoViewIfNeeded();
    await capture(page, "retours-attente-longue");
    await actions.liberer();
    await expect(annonce(page, "Nom de l'espace enregistré.")).toBeVisible();
  });

  test("Assistant des coûts : connexion perdue puis « Réessayer »", async ({ page }) => {
    // un logement propre au test, mené jusqu'aux coûts : les connexions sont reportées, les règles validées telles quelles
    const res = await page.request.post("/api/v1/properties", { data: { name: `Toast coûts ${test.info().project.name} ${Date.now().toString(36)}`, city: "Lille", kind: "T2" } });
    expect(res.status(), await res.text()).toBe(201);
    const id = crees.property((await res.json()).id);
    await page.goto(`/logements/${id}/creation?etape=superhote`);
    for (const etape of ["superhote", "pricelabs"]) {
      await pret(page.getByRole("button", { name: "Je le ferai plus tard" }));
      await page.getByRole("button", { name: "Je le ferai plus tard" }).click();
      await expect(page).not.toHaveURL(new RegExp(`etape=${etape}`));
    }
    await expect(page).toHaveURL(/etape=regles/);
    await pret(page.getByRole("button", { name: "Continuer" }));
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page).toHaveURL(/etape=couts/);
    const suite = page.getByRole("button", { name: "Enregistrer et continuer" });
    await pret(suite);
    const reseau = await couper(page);
    await suite.click();
    const toast = annonce(page, "Connexion perdue");
    await expect(toast).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "rien n'a été confirmé" })).toBeVisible();
    await bienPlacee(page, toast);
    await capture(page, "retours-couts-connexion-perdue");
    reseau.retablir();
    await toast.getByRole("button", { name: "Réessayer" }).click();
    await expect(page.getByText("Étape 2 sur")).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "rien n'a été confirmé" })).toHaveCount(0);
  });

  test("Formulaire disparu après son action : notification, et focus replacé", async ({ page }) => {
    const nom = `Toast ${test.info().project.name} ${Date.now().toString(36)}`;
    const res = await page.request.post("/api/v1/owners", { data: { name: nom } });
    expect(res.status(), await res.text()).toBe(201);
    crees.owner((await res.json()).id);
    await page.goto("/proprietaires");
    const carte = page.getByTestId("owner-card").filter({ hasText: nom });
    await carte.locator("summary").first().click();
    const supprimer = carte.getByRole("button", { name: "Supprimer ce propriétaire" });
    await pret(supprimer);
    await supprimer.click();
    await expect(carte).toHaveCount(0);
    await expect(annonce(page, "Propriétaire supprimé.")).toBeVisible();
    await focusPlace(page);
  });
});

test.describe("Sur téléphone (mode poche)", () => {
  test.skip(({ isMobile }) => !isMobile, "mode poche : largeurs de téléphone");

  test("La notification se pose au-dessus de la barre de décision et de la navigation", async ({ page }) => {
    await page.goto("/");
    const hrefs = await page.locator('a[href^="/dossier/S-"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute("href")!.split("#")[0]))]);
    const barre = page.getByTestId("barre-decision");
    const differer = barre.getByRole("button", { name: "Différer de 3 jours" });
    let trouve = false;
    for (const href of hrefs) {
      await page.goto(href);
      await expect(page.getByTestId("dossier-decision")).toBeVisible();
      if ((await differer.count()) && (await differer.isEnabled())) { trouve = true; break; }
    }
    expect(trouve, "la démonstration doit comporter un dossier qu'on peut différer").toBe(true);
    await couper(page);
    await pret(differer);
    await differer.click();
    const toast = annonce(page, "Connexion perdue");
    await expect(toast).toBeVisible();
    // la barre de décision grandit avec son message d'erreur : la notification la suit
    await expect(barre.getByRole("alert")).toBeVisible();
    await bienPlacee(page, toast);
    // le bouton principal reste touchable pendant que la notification est affichée
    await barre.getByRole("button", { name: /^Approuver/ }).click({ trial: true });
    await capture(page, "retours-poche-notification");
  });
});
