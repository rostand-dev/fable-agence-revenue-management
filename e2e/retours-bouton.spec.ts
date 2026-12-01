import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { annonce } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Retours visuels des actions — bouton en traitement.
 * La réponse du serveur est retenue par le navigateur de test : une action retenue puis abandonnée n'atteint jamais le serveur,
 * les données partagées de la démonstration ne changent donc pas.
 */
const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`) });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};

const crees = useCreated();

/** Retient les envois d'actions serveur. `liberer` les laisse partir ; sans lui, ils n'atteignent jamais le serveur. */
async function retenirActions(page: Page) {
  const envois: Route[] = [];
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (r.method() === "POST" && r.headers()["next-action"]) { envois.push(route); return; }
    await route.fallback();
  });
  return { nombre: () => envois.length, liberer: async () => { for (const r of envois.splice(0)) await r.fallback(); } };
}

/** Attend que l'élément soit pris en charge par la page : avant cela, un clic partirait en envoi natif (fréquent sur une Preview distante). */
const pret = (el: Locator) => expect.poll(() => el.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))), { message: "page prête" }).toBe(true);
/** Compte les envois de formulaire partis de la page : sans verrou, un double clic en produirait deux (la file d'actions de Next n'enverrait qu'une requête). */
const compterEnvois = (page: Page) => page.evaluate(() => { const w = window as unknown as { envois: number }; w.envois = 0; addEventListener("submit", () => { w.envois++; }, true); });
const envois = (page: Page) => page.evaluate(() => (window as unknown as { envois: number }).envois);

const animation = (bouton: Locator) => bouton.locator(".od-icon-spin").evaluate((e) => getComputedStyle(e).animationName);
const apparence = (el: Locator) => el.evaluate((e) => { const s = getComputedStyle(e); return { opacity: s.opacity, cursor: s.cursor }; });

/** Le bouton montre son attente : libellé précis, icône animée, couleur conservée, un seul envoi même après un double clic. */
async function enCours(page: Page, libelle: string) {
  const attente = page.locator("button[data-pending]");
  await expect(attente).toHaveCount(1);
  if (libelle) await expect(attente).toContainText(libelle);
  else await expect(attente).toHaveText("");
  await expect(attente).toBeDisabled();
  await expect(attente).toHaveAttribute("aria-busy", "true");
  await expect(attente.locator(".od-icon-spin")).toBeVisible();
  expect(await animation(attente)).toBe("od-spin");
  expect(await apparence(attente), "ni grisé ni « interdit »").toEqual({ opacity: "1", cursor: "progress" });
}

/** Une décision en attente : ce qui a été décidé, puis (après 300 ms) l'icône animée. Les gestes ne sont plus proposés. */
async function attenteDecision(zone: Locator, decision: string) {
  const provisoire = zone.getByTestId("decision-provisoire");
  await expect(provisoire).toContainText(decision);
  await expect(provisoire).toContainText("En cours de confirmation");
  await expect(provisoire.locator(".od-icon-spin")).toBeVisible();
  expect(await animation(provisoire)).toBe("od-spin");
}

test.describe("Version complète", () => {
  test.use(VERSION_COMPLETE);

  test("Une décision retenue : affichée aussitôt avec son attente, carte verrouillée, un seul envoi", async ({ page }) => {
    await page.goto("/");
    const differables = page.locator("article.sit").filter({ has: page.getByRole("button", { name: "Différer de 3 jours" }) });
    await expect(differables.first()).toBeVisible();
    // repérée par son titre : le libellé du bouton, qui sert à la trouver, change pendant l'envoi
    const titre = await differables.first().getAttribute("aria-labelledby");
    const carte = page.locator(`article.sit[aria-labelledby="${titre}"]`);
    const autre = (await differables.count()) > 1 ? await differables.nth(1).getAttribute("aria-labelledby") : null;
    const differer = carte.getByRole("button", { name: "Différer de 3 jours" });
    const actions = await retenirActions(page);
    await pret(differer);
    await compterEnvois(page);
    await differer.dblclick();
    await attenteDecision(carte, "Différé");
    expect(await envois(page), "un seul envoi").toBe(1);
    expect(actions.nombre()).toBe(1);
    await expect(carte).toHaveAttribute("aria-busy", "true");
    // la carte est verrouillée (gestes masqués compris), le reste de la page ne l'est pas
    for (const b of await carte.locator("form button").all()) await expect(b).toBeDisabled();
    if (autre) await expect(page.locator(`article.sit[aria-labelledby="${autre}"]`).getByRole("button", { name: "Différer de 3 jours" })).toBeEnabled();
    await expectNoHorizontalOverflow(page, "action en cours");
    await carte.scrollIntoViewIfNeeded();
    await capture(page, "retours-carte-en-cours");
  });

  test("Une action terminée : le formulaire se déverrouille et le champ retrouve le focus", async ({ page }) => {
    await page.goto("/parametres/compte");
    const nom = page.getByLabel("Nom de l'espace");
    const formulaire = page.locator("form").filter({ has: nom });
    const bouton = formulaire.getByRole("button");
    const libelle = (await bouton.innerText()).trim();
    const actions = await retenirActions(page);
    await pret(bouton);
    await nom.press("Enter");
    await enCours(page, "Enregistrement…");
    await expect(nom).toBeDisabled();
    await actions.liberer();
    await expect(annonce(page, "Nom de l'espace enregistré.")).toBeVisible();
    await expect(bouton).toBeEnabled();
    await expect(bouton).toHaveText(libelle);
    await expect(nom).toBeFocused();
    await expect(page.locator("[data-pending], [data-hold]")).toHaveCount(0);
  });

  test("Une action rapide ne change rien à l'écran avant 300 ms", async ({ page }) => {
    await page.goto("/parametres/compte");
    const formulaire = page.locator("form").filter({ has: page.getByLabel("Nom de l'espace") });
    const bouton = formulaire.getByRole("button");
    const libelle = (await bouton.innerText()).trim();
    const avant = await apparence(bouton);
    await retenirActions(page);
    await pret(bouton);
    // relevé dans la page elle-même : indépendant de la vitesse de la machine de test
    const releve = await bouton.evaluate((b: HTMLButtonElement) => new Promise<{ texte: string; opacite: string; bloque: boolean; ms: number }>((ok) => {
      const debut = performance.now();
      b.click();
      setTimeout(() => ok({ texte: b.innerText.trim(), opacite: getComputedStyle(b).opacity, bloque: b.disabled, ms: performance.now() - debut }), 60);
    }));
    test.skip(releve.ms > 250, "machine trop lente pour observer le délai");
    expect(releve).toMatchObject({ texte: libelle, opacite: avant.opacity, bloque: true });
    await expect(bouton).toHaveText("Enregistrement…");
  });

  test("Mouvement réduit : l'icône pulse au lieu de tourner", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/parametres/compte");
    const bouton = page.locator("form").filter({ has: page.getByLabel("Nom de l'espace") }).getByRole("button");
    await retenirActions(page);
    await pret(bouton);
    await bouton.click();
    await expect(bouton.locator(".od-icon-spin")).toBeVisible();
    expect(await animation(bouton)).toBe("od-pulse");
  });

  test("Filtrer : le bouton montre le chargement, les champs sont verrouillés, l'adresse reste partageable", async ({ page }) => {
    await page.goto("/");
    const filtres = page.getByTestId("inbox-filtres");
    await pret(filtres.locator("button[type=submit]"));
    await filtres.getByLabel("Urgence").selectOption("veto");
    let liberer!: () => void;
    const retenue = new Promise<void>((ok) => { liberer = ok; });
    await page.route((u) => u.searchParams.get("u") === "veto", async (route) => { await retenue; await route.fallback(); });
    await filtres.getByRole("button", { name: "Appliquer" }).click();
    await enCours(page, "Application…");
    await expect(filtres.getByLabel("Urgence")).toBeDisabled();
    await capture(page, "retours-filtre-en-cours");
    liberer();
    await expect(page).toHaveURL(/[?&]u=veto/);
    await expect(filtres.getByRole("button", { name: "Appliquer" })).toBeEnabled();
    await expect(filtres.getByLabel("Urgence")).toHaveValue("veto");
    await expect(page.getByTestId("inbox-compteur")).toContainText("1 filtre actif");
    // au clavier, le focus revient sur le bouton, même quand les filtres n'ont pas changé
    await expect(filtres.getByRole("button", { name: "Appliquer" })).toBeFocused();
    await filtres.getByRole("button", { name: "Appliquer" }).press("Enter");
    await expect(filtres.getByRole("button", { name: "Appliquer" })).toBeFocused();
    await expect(filtres.getByRole("button", { name: "Appliquer" })).toBeEnabled();
    await page.getByTestId("reinitialiser").click();
    await expect(filtres.getByLabel("Urgence")).not.toHaveValue("veto");
  });

  test("Coûts : l'assistant se verrouille, seul le bouton cliqué attend", async ({ page }) => {
    // un logement propre au test, supprimé ensuite : le parcours de création montre l'assistant et « Enregistrer et quitter »
    const res = await page.request.post("/api/v1/properties", { data: { name: `Retours ${test.info().project.name} ${Date.now().toString(36)}`, city: "Lille", kind: "T2" } });
    expect(res.status(), await res.text()).toBe(201);
    const id = crees.property((await res.json()).id);
    // les étapes du parcours s'ouvrent dans l'ordre : les connexions sont reportées, les règles validées telles quelles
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
    await expect(suite).toBeVisible();
    const actions = await retenirActions(page);
    await pret(suite);
    await suite.dblclick();
    await enCours(page, "Enregistrement…");
    await expect(page.getByLabel(/Commission Airbnb/).first()).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Étape 1 :/ })).toBeDisabled();
    const quitter = page.getByRole("button", { name: "Enregistrer et quitter" });
    await expect(quitter).toBeDisabled();
    await expect(quitter).not.toHaveAttribute("data-pending");
    await expectNoHorizontalOverflow(page, "coûts en cours");
    await capture(page, "retours-couts-en-cours");
    // abandonnée puis rechargée : « Enregistrer et quitter » est alors le seul bouton en cours
    await page.reload();
    await pret(quitter);
    await quitter.click();
    await enCours(page, "Enregistrement…");
    await expect(page.locator("button[data-pending]")).toHaveText("Enregistrement…");
    await expect(page.locator("button[data-pending]")).toBeVisible();
    await expect(suite).not.toHaveAttribute("data-pending");
    expect(actions.nombre()).toBeGreaterThan(0);
  });
});

test.describe("Connexion", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("Le formulaire se verrouille pendant la connexion, puis rend la main avec le message d'erreur", async ({ page }) => {
    await page.goto("/connexion");
    const email = page.getByLabel("Adresse e-mail"), mdp = page.getByLabel("Mot de passe");
    await email.fill(`inconnu-${test.info().project.name}@exemple.test`);
    await mdp.fill("mot-de-passe-faux-123");
    const actions = await retenirActions(page);
    await pret(page.locator("form button[type=submit]").first());
    await mdp.press("Enter");
    const bouton = page.locator("form button[type=submit]").first();
    await expect(bouton).toBeVisible();
    await enCours(page, "Connexion…");
    await expect(email).toBeDisabled();
    await expectNoHorizontalOverflow(page, "connexion en cours");
    await bouton.scrollIntoViewIfNeeded();
    await capture(page, "retours-connexion-en-cours");
    await actions.liberer();
    await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
    await expect(bouton).toBeEnabled();
    await expect(mdp).toBeEnabled();
  });
});

test.describe("Sur téléphone (mode poche)", () => {
  test.skip(({ isMobile }) => !isMobile, "mode poche : largeurs de téléphone");

  test("Barre de décision : la décision et son attente remplacent les gestes, un seul envoi", async ({ page }) => {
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
    const actions = await retenirActions(page);
    await pret(differer);
    await compterEnvois(page);
    await differer.dblclick();
    await attenteDecision(barre, "Différé");
    expect(await envois(page), "un seul envoi").toBe(1);
    expect(actions.nombre()).toBe(1);
    await expect(barre.getByRole("button")).toHaveCount(0);
    for (const b of await barre.locator("form button").all()) await expect(b).toBeDisabled();
    await expectNoHorizontalOverflow(page, "barre de décision en cours");
    await capture(page, "retours-poche-en-cours");
  });


  test("Feuille de filtres : elle se referme après « Appliquer », même sans changement", async ({ page }) => {
    await page.goto("/");
    const ouvrir = page.getByRole("button", { name: /^Filtrer/ });
    const feuille = page.locator("dialog.pk-filter-sheet");
    for (const tour of ["premier envoi", "mêmes filtres"]) {
      await pret(ouvrir);
      await ouvrir.click();
      await expect(feuille, tour).toBeVisible();
      await feuille.getByRole("button", { name: "Appliquer" }).click();
      await expect(feuille, tour).toBeHidden();
    }
    await expectNoHorizontalOverflow(page, "après filtres");
  });
});
