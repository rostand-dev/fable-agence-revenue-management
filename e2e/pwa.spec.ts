import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";

/**
 * Application installable (PWA) : manifeste, icônes, métadonnées, page « hors ligne » sans aucun cache, ligne « Ajouter à l'écran d'accueil »
 * de la feuille « Plus » et libellés de la barre du bas. Le service worker est bloqué ailleurs (playwright.config.ts) et autorisé ici.
 */
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
const horsLigne = (page: Page) => page.getByRole("heading", { name: "Vous êtes hors ligne", level: 1 });
const barre = (page: Page) => page.getByRole("navigation", { name: "Navigation principale" });
const sheet = (page: Page) => page.locator("dialog.nav-sheet");
const capture = (page: Page, nom: string) => page.screenshot({ path: test.info().outputPath(`${nom}.png`), animations: "disabled" });

async function ouvrirPlus(page: Page) {
  // le premier toucher peut précéder l'activation de la page : on réessaie
  await expect(async () => {
    if (!(await sheet(page).isVisible())) await barre(page).getByRole("button", { name: /Plus/ }).click({ timeout: 2_000 });
    await expect(sheet(page)).toBeVisible({ timeout: 1_000 });
  }).toPass();
}

test.describe("Manifeste, icônes et métadonnées", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "bureau", "indépendant de la largeur : une seule passe"));

  test("Le manifeste est valide et chaque icône répond à la taille annoncée", { tag: "@smoke" }, async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/manifest+json");
    const manifest = await res.json();
    expect(manifest).toMatchObject({ name: "NuitSignal", start_url: "/portefeuille", display: "standalone", theme_color: "#04050a", background_color: "#04050a" });
    expect(manifest.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
    for (const icon of [...manifest.icons, { src: "/icons/apple-touch-icon.png", sizes: "180x180" }]) {
      const file = await request.get(icon.src);
      expect(file.status(), icon.src).toBe(200);
      expect(file.headers()["content-type"], icon.src).toBe("image/png");
      const body = await file.body();
      expect(`${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`, icon.src).toBe(icon.sizes);
    }
  });

  test("La page déclare le manifeste (avec identifiants), l'icône Apple, l'application iOS et viewport-fit=cover ; Chrome le lit sans erreur", async ({ page }) => {
    await page.goto("/portefeuille");
    // un seul lien : le navigateur lit le premier
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("crossorigin", "use-credentials");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /\/icons\/apple-touch-icon\.png/);
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#04050a");
    await expect(page.locator('meta[name="mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "NuitSignal");
    await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute("content", "black");
    const cdp = await page.context().newCDPSession(page);
    const lu = await cdp.send("Page.getAppManifest");
    expect(lu.url).toContain("/manifest.webmanifest");
    expect(lu.errors).toEqual([]);
    expect(JSON.parse(lu.data!).name).toBe("NuitSignal");
  });
});

test.describe("Ouverture de l'application après expiration de la session", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("appareil « Rester connecté » : l'écran d'ouverture (portefeuille) est retrouvé", async ({ page, context }, info) => {
    test.skip(info.project.name !== "bureau", "indépendant de la largeur : une seule passe");
    await page.goto("/connexion");
    const rester = page.getByLabel(/Rester connecté/);
    test.skip((await rester.count()) === 0, "« Rester connecté » désactivé sur cet environnement");
    await page.getByLabel("Adresse e-mail").fill(process.env.E2E_EMAIL!);
    await page.getByLabel("Mot de passe").fill(process.env.E2E_PASSWORD!);
    await rester.check();
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/connexion"));
    await context.clearCookies({ name: /^(__Host-)?ns_session$/ });
    await page.goto("/portefeuille");
    await expect(page).toHaveURL(/\/portefeuille$/);
    await expect(page.locator(".topbar")).toContainText("Tableau de bord");
  });
});

test.describe("Hors ligne", () => {
  test.use({ serviceWorkers: "allow" });

  /** Ouvre une page et attend que le service worker la prenne en charge. */
  async function pret(page: Page, adresse = "/portefeuille") {
    await page.goto(adresse);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
    });
  }

  test("Réseau coupé : « Vous êtes hors ligne » ; réseau revenu : « Réessayer » ouvre la page demandée", async ({ page, context }) => {
    await pret(page);
    await context.setOffline(true);
    await page.goto("/historique");
    await expect(horsLigne(page)).toBeVisible();
    await expect(page.getByRole("link", { name: "Réessayer" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "hors ligne");
    await capture(page, "pwa-hors-ligne");
    await context.setOffline(false);
    await page.getByRole("link", { name: "Réessayer" }).click();
    await expect(page).toHaveURL(/\/historique$/);
    await expect(horsLigne(page)).toHaveCount(0);
    await expect(page.locator(".topbar")).toBeVisible();
  });

  test("Réseau coupé pendant la navigation dans l'application : la page hors ligne remplace l'écran", async ({ page, context, isMobile }) => {
    await pret(page);
    const lien = isMobile ? barre(page).getByRole("link", { name: /Alertes/ }) : page.getByRole("navigation", { name: "Navigation du cockpit" }).getByRole("link", { name: /Alertes/ }).first();
    await expect(lien).toBeVisible();
    await context.setOffline(true);
    await lien.click();
    await expect(horsLigne(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/alertes$/);
  });

  test("Aucune page ni réponse d'API n'est mise en cache", async ({ page, context }) => {
    await pret(page);
    for (const adresse of ["/", "/portefeuille", "/historique"]) await page.goto(adresse);
    expect(await page.evaluate(async () => (await fetch("/api/v1/properties")).status)).toBe(200);
    // une réponse d'API ouverte comme une page passe, elle aussi, par le service worker
    expect((await page.goto("/api/v1/properties"))?.status()).toBe(200);
    await page.goto("/portefeuille");
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
    await context.setOffline(true);
    for (const adresse of ["/portefeuille", "/", "/api/v1/properties"]) {
      await page.goto(adresse);
      await expect(horsLigne(page), `${adresse} : rien ne doit être resservi`).toBeVisible();
    }
    expect(await page.evaluate(() => fetch("/api/v1/properties").then(() => "réponse", () => "échec réseau"))).toBe("échec réseau");
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
  });

  test("Service worker : portée entière, nouvelle version toujours recherchée sur le réseau", async ({ page, request }, info) => {
    test.skip(info.project.name !== "bureau", "indépendant de la largeur : une seule passe");
    await pret(page);
    const inscrit = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration("/");
      return { script: new URL(r!.active!.scriptURL).pathname, portee: new URL(r!.scope).pathname, cache: r!.updateViaCache };
    });
    expect(inscrit).toEqual({ script: "/sw.js", portee: "/", cache: "none" });
    const res = await request.get("/sw.js");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("javascript");
    expect(res.headers()["cache-control"]).toContain("no-store");
  });
});

test.describe("Sur téléphone", () => {
  test.skip(({ isMobile }) => !isMobile, "mode poche : largeurs de téléphone");

  test("Feuille « Plus » : « Ajouter à l'écran d'accueil » avec la marche à suivre de Chrome sur Android", async ({ page }) => {
    await page.goto("/portefeuille");
    await ouvrirPlus(page);
    const ligne = sheet(page).locator("details.pk-install");
    await expect(ligne.locator("summary")).toHaveText("Ajouter à l'écran d'accueil");
    await expect(ligne.locator("summary")).toBeVisible();
    await expect(ligne.locator("p")).toBeHidden();
    await ligne.locator("summary").click();
    await expect(ligne.locator("p")).toBeVisible();
    await expect(ligne.locator("p")).toContainText("Dans Chrome, ouvrez le menu ⋮");
    await expect(sheet(page)).toBeVisible();
    await expectNoHorizontalOverflow(page, "feuille Plus, installation");
    await capture(page, "pwa-plus-android");
  });

  test.describe("iPhone", () => {
    test.use({ userAgent: IPHONE });
    test("la marche à suivre est celle de Safari", async ({ page }) => {
      await page.goto("/portefeuille");
      await ouvrirPlus(page);
      await sheet(page).locator("details.pk-install summary").click();
      await expect(sheet(page).locator("details.pk-install p")).toContainText("Dans Safari, touchez Partager");
      await capture(page, "pwa-plus-iphone");
    });
  });

  test("Application déjà installée : la ligne n'est pas proposée", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await page.goto("/portefeuille");
    await ouvrirPlus(page);
    await expect(sheet(page).getByRole("link", { name: "Version complète" })).toBeVisible();
    await expect(sheet(page).locator(".pk-install")).toHaveCount(0);
  });

  test("Barre du bas : aucun libellé tronqué, même avec une police plus large ou sur un écran de 320 px", async ({ page }, info) => {
    await page.goto("/portefeuille");
    const tronques = () => page.locator(".bottombar-label").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    const verifier = async (cas: string) => {
      expect(await tronques(), cas).toEqual([]);
      const boites = await page.locator(".bottombar-link").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ gauche: r.left, droite: r.right })));
      expect(boites).toHaveLength(5);
      expect(boites[0].gauche, cas).toBeGreaterThanOrEqual(0);
      expect(boites[4].droite, cas).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
    };
    await verifier("police du système");
    await capture(page, "pwa-barre");
    // polices système plus larges (macOS, iOS) : simulées par un espacement des lettres
    await page.addStyleTag({ content: ".bottombar-label { letter-spacing: .6px !important; }" });
    await verifier("police plus large");
    // texte très agrandi (accessibilité) : les libellés peuvent s'abréger, les cinq cibles restent à l'écran
    const agrandi = await page.addStyleTag({ content: ".bottombar-link { font-size: 18px !important; }" });
    const cibles = await page.locator(".bottombar-link").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ gauche: r.left, droite: r.right, largeur: r.width })));
    for (const c of cibles) {
      expect(c.gauche).toBeGreaterThanOrEqual(0);
      expect(c.droite).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
      expect(c.largeur).toBeGreaterThanOrEqual(43.5);
    }
    await agrandi.evaluate((el) => (el as Element).remove());
    if (info.project.name === "mobile-360") {
      await page.setViewportSize({ width: 320, height: 640 });
      await verifier("320 px");
      await expectNoHorizontalOverflow(page, "320 px");
    }
  });
});
