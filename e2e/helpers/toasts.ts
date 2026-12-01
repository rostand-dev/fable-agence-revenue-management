import { expect, type Locator, type Page, type Route } from "@playwright/test";

/** La notification affichée qui contient ce texte. */
export const annonce = (page: Page, texte: string | RegExp) => page.getByTestId("toast").filter({ hasText: texte });

/** Un formulaire a disparu après son action : le focus est replacé sur la page, jamais perdu. */
export const focusPlace = (page: Page) => expect.poll(() => page.evaluate(() => !!document.activeElement && document.activeElement !== document.body), { message: "focus replacé" }).toBe(true);

/** Coupe la connexion au moment des actions serveur ; `retablir` la rend. */
export async function couper(page: Page) {
  let coupe = true, tentatives = 0;
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (coupe && r.method() === "POST" && r.headers()["next-action"]) { tentatives++; await route.abort("internetdisconnected"); return; }
    await route.fallback();
  });
  return { tentatives: () => tentatives, retablir: () => { coupe = false; } };
}

const estAction = (route: Route) => route.request().method() === "POST" && !!route.request().headers()["next-action"];

/** Retient les envois d'actions serveur jusqu'à `liberer` ; les suivants repartent librement après `ouvrir`. */
export async function retenirActions(page: Page) {
  const envois: Route[] = [];
  let ouvert = false;
  await page.route("**/*", async (route) => { if (!ouvert && estAction(route)) { envois.push(route); return; } await route.fallback(); });
  const liberer = async () => { for (const r of envois.splice(0)) await r.fallback(); };
  return { nombre: () => envois.length, liberer, ouvrir: async () => { ouvert = true; await liberer(); } };
}

/** Attend que l'élément soit pris en charge par la page : avant cela, un clic partirait en envoi natif. */
export const pret = (el: Locator) => expect.poll(() => el.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))), { message: "page prête" }).toBe(true);
