/**
 * Génère les icônes PNG de l'application installable à partir de public/brand/icon.svg : `npm run icons:pwa`.
 * Les fichiers produits (public/icons/) sont versionnés : à relancer seulement si le logo change. Rendu par le navigateur de Playwright, sans autre dépendance.
 * - E2E_CHROME_PATH : chemin d'un Chrome déjà installé (poste sans navigateur Playwright téléchargé). Absent : Chromium de Playwright.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { APP_COLOR } from "../src/lib/pwa/manifest";

/** `logo` : largeur du logo rapportée au côté de l'icône. « maskable » : le système rogne jusqu'au cercle central (80 % du côté), le logo y tient en entier. */
const ICONS = [
  { file: "icon-192.png", size: 192, logo: 0.74 },
  { file: "icon-512.png", size: 512, logo: 0.74 },
  { file: "maskable-512.png", size: 512, logo: 0.6 },
  // iOS : fond opaque obligatoire, coins arrondis ajoutés par le système
  { file: "apple-touch-icon.png", size: 180, logo: 0.7 },
];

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
  } finally { await browser.close(); }
}

main().catch((e) => { console.error(e); process.exit(1); });
