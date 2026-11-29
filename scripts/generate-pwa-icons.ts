/**
 * Génère les icônes et les images de démarrage (iPhone, iPad) de l'application installable à partir de public/brand/icon.svg : `npm run icons:pwa`.
 * Les fichiers produits (public/icons/, public/splash/) sont versionnés : à relancer seulement si le logo ou la liste des écrans (src/lib/pwa/splash.ts) change.
 * Rendu par le navigateur de Playwright, sans autre dépendance.
 * - E2E_CHROME_PATH : chemin d'un Chrome déjà installé (poste sans navigateur Playwright téléchargé). Absent : Chromium de Playwright.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { chromium, type Browser } from "@playwright/test";
import { APP_COLOR } from "../src/lib/pwa/manifest";
import { SPLASH_IMAGES, SPLASH_SYMBOL_WIDTH } from "../src/lib/pwa/splash";

/** `logo` : largeur du logo rapportée au côté de l'icône. « maskable » : le système rogne jusqu'au cercle central (80 % du côté), le logo y tient en entier. */
const ICONS = [
  { file: "icon-192.png", size: 192, logo: 0.74 },
  { file: "icon-512.png", size: 512, logo: 0.74 },
  { file: "maskable-512.png", size: 512, logo: 0.6 },
  // iOS : fond opaque obligatoire, coins arrondis ajoutés par le système
  { file: "apple-touch-icon.png", size: 180, logo: 0.7 },
];

/** Images de démarrage : le symbole centré sur le fond de l'application, à la taille exacte de chaque écran. Le dossier est refait : un écran retiré de la liste ne laisse pas de fichier. */
async function splash(browser: Browser, svg: string) {
  rmSync("public/splash", { recursive: true, force: true });
  mkdirSync("public/splash", { recursive: true });
  for (const { url, viewport, ratio } of SPLASH_IMAGES) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: ratio });
    await page.setContent(`<body style="margin:0;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;background:${APP_COLOR}"><img src="${svg}" style="width:${SPLASH_SYMBOL_WIDTH}px;height:auto"></body>`);
    await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    await page.screenshot({ path: `public${url}` });
    await page.close();
  }
}

async function main() {
  const svg = `data:image/svg+xml;base64,${readFileSync("public/brand/icon.svg").toString("base64")}`;
  mkdirSync("public/icons", { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME_PATH?.trim() || undefined });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const { file, size, logo } of ICONS) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<body style="margin:0;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;background:${APP_COLOR}"><img src="${svg}" style="width:${Math.round(size * logo)}px;height:auto"></body>`);
      await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      await page.screenshot({ path: `public/icons/${file}` });
    }
    await splash(browser, svg);
  } finally { await browser.close(); }
}

main().catch((e) => { console.error(e); process.exit(1); });
