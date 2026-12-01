import { expect, type Page } from "@playwright/test";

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
