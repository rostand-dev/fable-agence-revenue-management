import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";

/**
 * Retours visuels des actions — navigation : barre de progression et squelettes.
 * La réponse de la page demandée est retenue par le navigateur de test, puis libérée.
 */
const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`) });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};
const barre = (page: Page) => page.getByRole("progressbar", { name: "Chargement de la page" });
type Routeur = { next: { router: { push: (u: string) => void } } };

/** Retient les réponses de page jusqu'à `liberer` (les préchargements passent). */
async function retenirPage(page: Page) {
  await page.waitForLoadState("networkidle");
  let liberer!: () => void;
  const retenue = new Promise<void>((ok) => { liberer = ok; });
  await page.route("**/*", async (route) => {
    const h = route.request().headers();
    if (h["rsc"] && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"]) await retenue;
    await route.fallback();
  });
  return liberer;
}
const aller = (page: Page, url: string) => page.evaluate((u) => (window as unknown as Routeur).next.router.push(u), url);

/** Position de ce qui doit rester immobile quand la page remplace son squelette. */
const reperes = (page: Page) => page.evaluate(() => {
  // sous un squelette, la page quittée reste dans le document : on mesure ce qui la recouvre
  const ecran = document.querySelector(".nav-skeleton") ?? document.querySelector(".nav-page")!;
  const vu = (s: string) => ecran.querySelector(s);
  const boite = (s: string) => { const r = vu(s)?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) } : null; };
  const t = vu("header.topbar")?.getBoundingClientRect();
  return { barreDeTitre: t ? Math.round(t.height) : null, contenu: boite(".content") };
});

/**
 * `jeu` : écart toléré en hauteur. 3 px par défaut (imperceptible) ; un dossier admet une ligne de titre, son logement n'étant pas
 * connu avant l'arrivée de la page.
 */
async function verifier(page: Page, depart: string, url: string, squelette: string, jeu = 3) {
  await page.goto(depart);
  const liberer = await retenirPage(page);
  await aller(page, url);
  const sq = page.locator(`[data-skeleton="${squelette}"]`);
  await expect(sq).toBeVisible();
  await expect(barre(page)).toBeVisible();
  await expect(page.locator(".nav-page"), "la page couverte ne s'actionne plus").toHaveAttribute("inert", "");
  await expect(page.getByRole("status").filter({ hasText: "Chargement de la page" })).toBeAttached();
  const avant = await reperes(page);
  // le squelette est opaque : rien de la page quittée ne se lit au travers
  expect(await page.locator(".nav-skeleton").evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/^rgb\(/);
  await expectNoHorizontalOverflow(page, `squelette ${squelette}`);
  await capture(page, `squelette-${squelette}`);
  liberer();
  await expect(sq).toHaveCount(0);
  await expect(page.locator(".nav-page")).not.toHaveAttribute("inert");
  await expect(page.locator(".nav-page h1").first()).toBeVisible();
  await expect(barre(page)).toHaveCount(0);
  await capture(page, `page-${squelette}`);
  const apres = await reperes(page);
  expect({ x: apres.contenu!.x, w: apres.contenu!.w }, "le contenu garde sa largeur").toEqual({ x: avant.contenu!.x, w: avant.contenu!.w });
  expect(Math.abs(apres.contenu!.y - avant.contenu!.y), `haut du contenu : ${avant.contenu!.y} px puis ${apres.contenu!.y} px`).toBeLessThanOrEqual(jeu);
  expect(Math.abs(apres.barreDeTitre! - avant.barreDeTitre!), `barre de titre : ${avant.barreDeTitre} px puis ${apres.barreDeTitre} px`).toBeLessThanOrEqual(jeu);
}

/** Première adresse de ce motif listée par un écran. */
async function adresse(page: Page, ecran: string, motif: RegExp) {
  await page.goto(ecran);
  const hrefs = await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
  const trouve = hrefs.map((h) => motif.exec(h)?.[0]).find(Boolean);
  expect(trouve, `un lien ${motif} sur ${ecran}`).toBeTruthy();
  return trouve!;
}
const LOGEMENT = /^\/logements\/prop_[A-Za-z0-9_]+$/, DOSSIER = /^\/dossier\/S-[0-9-]+/;

test.describe("Version complète", () => {
  test.use(VERSION_COMPLETE);

  test("Opportunités : barre, squelette, puis la page sans décalage", async ({ page }) => { await verifier(page, "/alertes", "/", "opportunites"); });
  test("Tableau de bord", async ({ page }) => { await verifier(page, "/alertes", "/portefeuille", "tableau"); });
  test("Historique", async ({ page }) => { await verifier(page, "/alertes", "/historique", "historique"); });
  test("Intégrations", async ({ page }) => { await verifier(page, "/alertes", "/integrations", "integrations"); });
  test("Fiche logement", async ({ page }) => { await verifier(page, "/alertes", await adresse(page, "/logements", LOGEMENT), "logement"); });
  test("Dossier", async ({ page }) => { await verifier(page, "/alertes", await adresse(page, "/", DOSSIER), "dossier", 20); });

  test("Un lien de la page affiche la barre ; un lien vers la page affichée, non", async ({ page }) => {
    await page.goto("/");
    const dossier = page.locator('a[href^="/dossier/S-"]').first();
    await expect(dossier).toBeVisible();
    await page.waitForLoadState("networkidle");
    let liberer!: () => void;
    const retenue = new Promise<void>((ok) => { liberer = ok; });
    await page.route((u) => u.pathname.startsWith("/dossier/"), async (route) => { await retenue; await route.fallback(); });
    await dossier.click();
    await expect(barre(page)).toBeVisible();
    liberer();
    await expect(page).toHaveURL(/\/dossier\//);
    await expect(barre(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(barre(page)).toHaveCount(0);
    await page.evaluate(() => (window as unknown as Routeur).next.router.push("/#file-h"));
    await page.waitForTimeout(800);
    await expect(barre(page)).toHaveCount(0);
  });

  test("Un changement de filtre ne remplace pas la page par un squelette, même lent", async ({ page }) => {
    await page.goto("/historique");
    const liberer = await retenirPage(page);
    await aller(page, "/historique?p=2");
    await expect(barre(page)).toBeVisible();
    await expect(page.locator("[data-skeleton]")).toHaveCount(0);
    await expect(page.locator("#journal")).toBeVisible();
    liberer();
    await expect(barre(page)).toHaveCount(0);
  });

  test("Une page rapide n'affiche ni barre ni squelette ; un lien direct vers une ancre y arrive", async ({ page }) => {
    await page.goto("/alertes");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      const w = window as unknown as { vus: number };
      w.vus = 0;
      new MutationObserver(() => { if (document.querySelector("[data-skeleton], .nav-progress")) w.vus++; }).observe(document.body, { childList: true, subtree: true });
    });
    const depart = Date.now();
    await aller(page, "/historique");
    await expect(page.locator("#journal")).toBeAttached();
    // la mesure n'a de sens que si la page est bien arrivée sous le seuil
    if (Date.now() - depart < 300) expect(await page.evaluate(() => (window as unknown as { vus: number }).vus)).toBe(0);
    await page.goto("/historique#journal");
    await expect(page.locator("#journal")).toBeInViewport();
    await expect(page.locator("[data-skeleton]")).toHaveCount(0);
  });

  test("Une page lente visée sur une ancre s'ouvre bien sur elle, puis reste en place après une action", async ({ page }) => {
    await page.goto("/alertes");
    const liberer = await retenirPage(page);
    await aller(page, "/historique#journal");
    await expect(page.locator('[data-skeleton="historique"]')).toBeVisible();
    liberer();
    await expect(page.locator("[data-skeleton]")).toHaveCount(0);
    await expect(page.locator("#journal")).toBeInViewport();
    // un rafraîchissement ne ramène pas en haut : le routeur n'a plus de défilement en attente
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForTimeout(300);
    const avant = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => (window as unknown as { next: { router: { refresh: () => void } } }).next.router.refresh());
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - avant)).toBeLessThanOrEqual(2);
  });

  test("Revenir pendant le squelette rend la page quittée ; « retour » retrouve son défilement", async ({ page }) => {
    await page.goto("/");
    const lien = page.locator('a[href^="/dossier/S-"]').first();
    const dossier = (await lien.getAttribute("href"))!;
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(300);
    const position = await page.evaluate(() => window.scrollY);
    expect(position).toBeGreaterThan(0);
    const liberer = await retenirPage(page);
    await aller(page, dossier);
    await expect(page.locator('[data-skeleton="dossier"]')).toBeVisible();
    await aller(page, "/");
    await expect(page.locator("[data-skeleton]")).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(position);
    liberer();
    await expect(barre(page)).toHaveCount(0);
  });

  test("« Retour » après une page lente ramène au même défilement qu'après une page rapide", async ({ page }) => {
    const allerRetour = async (lent: boolean) => {
      await page.goto("/");
      await page.waitForLoadState("networkidle");
      const lien = page.locator('a[href^="/dossier/S-"]').first();
      const dossier = (await lien.getAttribute("href"))!;
      await page.evaluate(() => window.scrollTo(0, 500));
      await page.waitForTimeout(300);
      const liberer = lent ? await retenirPage(page) : () => {};
      await aller(page, dossier);
      if (lent) await expect(page.locator('[data-skeleton="dossier"]')).toBeVisible();
      liberer();
      await expect(page).toHaveURL(/\/dossier\//);
      await expect(barre(page)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator('a[href^="/dossier/S-"]').first()).toBeVisible();
      await page.waitForTimeout(800);
      return page.evaluate(() => window.scrollY);
    };
    const rapide = await allerRetour(false);
    expect(await allerRetour(true)).toBe(rapide);
  });

  test("Une page sans squelette garde la barre jusqu'à son arrivée, en pulsation si le mouvement est réduit", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const liberer = await retenirPage(page);
    await aller(page, "/alertes");
    await expect(barre(page)).toBeVisible();
    expect(await barre(page).locator("i").evaluate((e) => getComputedStyle(e).animationName)).toBe("od-pulse");
    const b = (await barre(page).boundingBox())!;
    expect(b.y).toBe(0);
    expect(b.height).toBeLessThanOrEqual(4);
    liberer();
    await expect(page).toHaveURL(/\/alertes/);
    await expect(barre(page)).toHaveCount(0);
  });
});

test.describe("Sur téléphone (mode poche)", () => {
  test.skip(({ isMobile }) => !isMobile, "mode poche : largeurs de téléphone");

  test("Opportunités", async ({ page }) => { await verifier(page, "/alertes", "/", "opportunites"); });
  test("Tableau de bord", async ({ page }) => { await verifier(page, "/alertes", "/portefeuille", "tableau"); });
  test("Un écran réservé à l'ordinateur n'a pas de squelette", async ({ page }) => {
    await page.goto("/alertes");
    const liberer = await retenirPage(page);
    await aller(page, "/integrations");
    await expect(barre(page)).toBeVisible();
    await expect(page.locator("[data-skeleton]")).toHaveCount(0);
    liberer();
    await expect(barre(page)).toHaveCount(0);
  });
  test("Fiche logement : en-tête avec retour dès le squelette", async ({ page }) => { await verifier(page, "/alertes", await adresse(page, "/logements", LOGEMENT), "logement"); });
  test("Dossier : en-tête avec retour dès le squelette", async ({ page }) => { await verifier(page, "/alertes", await adresse(page, "/", DOSSIER), "dossier", 20); });
});
