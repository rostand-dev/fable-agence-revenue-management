import { expect, type Page } from "@playwright/test";

/** La notification affichée qui contient ce texte. */
export const annonce = (page: Page, texte: string | RegExp) => page.getByTestId("toast").filter({ hasText: texte });

/** Un formulaire a disparu après son action : le focus est replacé sur la page, jamais perdu. */
export const focusPlace = (page: Page) => expect.poll(() => page.evaluate(() => !!document.activeElement && document.activeElement !== document.body), { message: "focus replacé" }).toBe(true);
