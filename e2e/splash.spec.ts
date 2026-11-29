import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { SPLASH_IMAGES } from "../src/lib/pwa/splash";

/**
 * Écran de démarrage de l'application installée (src/lib/pwa/splash.ts) : images servies à iPhone et iPad (temps 1) et écran dessiné
 * par l'application (temps 2). Le mode application est simulé par `navigator.standalone` (iPhone, iPad) ou par la réponse à la requête
 * « display-mode: standalone » (Android, ordinateur). Le vrai écran du système ne s'observe que sur un appareil.
 */
const splash = (page: Page) => page.locator(".splash");
const capture = (page: Page, nom: string) => page.screenshot({ path: test.info().outputPath(`${nom}.png`) });

const installee = (page: Page) => page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
/** Application installée hors iOS (Android, ordinateur) : seul le mode d'affichage « standalone » l'annonce. */
const installeeAndroid = (page: Page) => page.addInitScript(() => {
  const origine = window.matchMedia.bind(window);
  window.matchMedia = (q) => (q === "(display-mode: standalone)" ? ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList) : origine(q));
});
/** Affiché puis retiré : « hidden » n'est posé que par la fin de l'animation, un écran jamais affiché ne passe pas. */
async function verifierRetrait(page: Page) {
  await expect(splash(page)).toHaveCSS("display", "block");
  await expect(splash(page)).toHaveCSS("visibility", "hidden", { timeout: 5_000 });
}
/** Retient l'écran à l'affichage, sans toucher au document : les vérifications ne courent pas contre sa disparition. */
const retenir = (page: Page) => page.addInitScript(() => {
  const feuille = new CSSStyleSheet();
  feuille.replaceSync(".splash { --splash-hold: 600s !important }");
  document.adoptedStyleSheets = [feuille];
});

/** Symbole centré, textes entiers à l'écran et sans chevauchement. */
async function verifierComposition(page: Page, cas: string) {
  // les fondus d'entrée sont terminés
  await expect(page.locator(".splash-tagline")).toHaveCSS("opacity", "1");
  const { width, height } = page.viewportSize()!;
  const [symbole, nom, mention] = await Promise.all([".splash-symbol", ".splash-name", ".splash-tagline"].map(async (s) => (await page.locator(s).boundingBox())!));
  expect(Math.abs(symbole.x + symbole.width / 2 - width / 2), `${cas} : centré en largeur`).toBeLessThanOrEqual(1);
  expect(Math.abs(symbole.y + symbole.height / 2 - height / 2), `${cas} : centré en hauteur`).toBeLessThanOrEqual(1);
  expect(nom.y, `${cas} : nom sous le symbole`).toBeGreaterThanOrEqual(symbole.y + symbole.height);
  expect(mention.y, `${cas} : mention sous le nom`).toBeGreaterThanOrEqual(nom.y + nom.height);
  expect(mention.y + mention.height, `${cas} : mention à l'écran`).toBeLessThanOrEqual(height);
  await expectNoHorizontalOverflow(page, cas);
}

test.describe("Déclaration et images", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "bureau", "indépendant de la largeur : une seule passe"));

  test("La page déclare la balise d'Apple et une image par écran et par orientation ; chacune répond à sa taille", async ({ page, request }) => {
    await page.goto("/portefeuille");
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
    const liens = await page.locator('link[rel="apple-touch-startup-image"]').evaluateAll((els) => els.map((e) => ({ url: e.getAttribute("href"), media: e.getAttribute("media") })));
    expect(liens).toEqual(SPLASH_IMAGES.map(({ url, media }) => ({ url, media })));
    for (const { url, pixels } of SPLASH_IMAGES) {
      const res = await request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()["content-type"], url).toBe("image/png");
      const body = await res.body();
      expect([body.readUInt32BE(16), body.readUInt32BE(20)], url).toEqual([pixels.width, pixels.height]);
    }
  });

  const APPAREILS = [
    { nom: "iPhone 11", ecran: [414, 896], densite: 2, paysage: false, image: "/splash/828x1792.png" },
    { nom: "iPhone 11 en paysage", ecran: [414, 896], densite: 2, paysage: true, image: "/splash/1792x828.png" },
    { nom: "iPhone 11 avec « Zoom de l'affichage »", ecran: [375, 812], densite: 2, paysage: false, image: "/splash/750x1624.png" },
    { nom: "iPad 11 pouces", ecran: [834, 1210], densite: 2, paysage: false, image: "/splash/1668x2420.png" },
    { nom: "iPhone 18 Pro Max", ecran: [440, 956], densite: 3, paysage: false, image: "/splash/1320x2868.png" },
  ];
  for (const a of APPAREILS) {
    test(`${a.nom} : une seule image correspond, la bonne`, async ({ browser }) => {
      const [w, h] = a.ecran;
      const context = await browser.newContext({ screen: { width: w, height: h }, viewport: a.paysage ? { width: h, height: w } : { width: w, height: h }, deviceScaleFactor: a.densite, isMobile: true, storageState: "e2e/.auth/state.json" });
      const page = await context.newPage();
      await page.goto("/portefeuille");
      const retenues = await page.locator('link[rel="apple-touch-startup-image"]').evaluateAll((els) => els.filter((e) => matchMedia(e.getAttribute("media")!).matches).map((e) => e.getAttribute("href")));
      expect(retenues).toEqual([a.image]);
      await context.close();
    });
  }
});

test.describe("Écran dessiné par l'application", () => {
  test("Navigateur classique : jamais affiché", async ({ page }) => {
    await retenir(page);
    await page.goto("/portefeuille");
    await expect(splash(page)).toHaveCount(1);
    await expect(splash(page)).toBeHidden();
    await expect(page.locator("html")).not.toHaveAttribute("data-splash", /./);
  });

  test("Application installée : composition lisible en portrait et en paysage", async ({ page }, info) => {
    // sans barre d'état : la page couvre l'écran entier (le décalage d'iPhone a son propre test)
    await page.addInitScript(() => Object.defineProperty(window.screen, "height", { get: () => innerHeight }));
    await installee(page);
    await retenir(page);
    await page.goto("/portefeuille");
    await expect(splash(page)).toBeVisible();
    await expect(splash(page)).toHaveAttribute("aria-hidden", "true");
    await expect(splash(page)).toContainText("Votre agence de revenue management");
    await verifierComposition(page, "portrait");
    await capture(page, "splash-portrait");
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: height, height: width });
    await verifierComposition(page, "paysage");
    await capture(page, "splash-paysage");
    if (info.project.name === "mobile-360") {
      for (const [w, h] of [[320, 568], [568, 320]]) {
        await page.setViewportSize({ width: w, height: h });
        await verifierComposition(page, `${w} × ${h}`);
      }
    }
  });

  test("Retiré après environ une seconde, la page est alors utilisable", async ({ page }) => {
    await installee(page);
    await page.goto("/portefeuille");
    await verifierRetrait(page);
    const durees = await splash(page).evaluate((e) => [getComputedStyle(e).animationDelay, getComputedStyle(e).animationDuration]);
    expect(durees).toEqual(["0.85s", "0.25s"]);
    // plus rien ne recouvre la page
    expect(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest(".splash") ?? null)).toBeNull();
  });

  test("Une fois par lancement : ni au rechargement ni à la navigation ; de retour au lancement suivant", async ({ page, context }) => {
    await installee(page);
    await retenir(page);
    await page.goto("/portefeuille");
    await expect(splash(page)).toBeVisible();
    await page.reload();
    await expect(splash(page)).toBeHidden();
    await page.goto("/historique");
    await expect(splash(page)).toBeHidden();
    // page introuvable, reconstruite côté client : l'écran ne revient pas
    await page.goto("/dossier/INCONNU");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(page.locator(".splash:visible")).toHaveCount(0);
    // nouvel onglet : nouveau sessionStorage, comme une application rouverte
    const relancee = await context.newPage();
    await installee(relancee);
    await retenir(relancee);
    await relancee.goto("/portefeuille");
    await expect(splash(relancee)).toBeVisible();
  });

  test("Scripts de l'application non chargés : affiché puis retiré quand même", async ({ page }) => {
    await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
    await installee(page);
    await page.goto("/portefeuille");
    await expect(page.locator("html")).toHaveAttribute("data-splash", "on");
    await verifierRetrait(page);
  });

  test("Animations réduites : retiré aussi", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await installee(page);
    await page.goto("/portefeuille");
    await verifierRetrait(page);
  });

  test("Android et ordinateur : affiché sans décalage, puis retiré", async ({ page }) => {
    await installeeAndroid(page);
    await page.goto("/portefeuille");
    await expect(page.locator("html")).toHaveAttribute("data-splash", "on");
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--splash-shift"))).toBe("");
    await verifierRetrait(page);
  });

  test("iPhone : le symbole remonte de la moitié de la barre d'état, à la place qu'il a sur l'image du système", async ({ page }) => {
    const { height } = page.viewportSize()!;
    await page.addInitScript((h) => {
      Object.defineProperty(window.screen, "height", { get: () => h });
      Object.defineProperty(window.screen, "width", { get: () => h });
    }, height + 48);
    await installee(page);
    await retenir(page);
    await page.goto("/portefeuille");
    await expect(splash(page)).toBeVisible();
    const b = (await page.locator(".splash-symbol").boundingBox())!;
    expect(Math.abs(b.y + b.height / 2 - (height / 2 - 24))).toBeLessThanOrEqual(1);
  });
});
