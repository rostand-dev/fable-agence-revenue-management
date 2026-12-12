import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { createRoleUser, deleteUser, hasDatabase } from "./helpers/roles";
import { VERSION_COMPLETE } from "./helpers/view";

/** supprimés après chaque test */
const toRemove = useCreated();

// US-054 (lot 2) : marqueur « logement pilote ». Écran réservé à l'ordinateur : testé en version complète à toutes les largeurs.
// En CI, le compte de démo est l'exploitant (LLM_ADMIN_EMAILS) : il bascule le réglage ; tout autre rôle le lit sans pouvoir le changer.
test.use(VERSION_COMPLETE);

const TITRE = "Logement pilote : rapprochement détaillé sur relevés exigé";
const capture = async (page: Page, nom: string) => {
  const dir = process.env.E2E_CAPTURES_DIR?.trim();
  const path = dir ? `${dir.replace(/\/$/, "")}/${nom}-${test.info().project.name}.png` : test.info().outputPath(`${nom}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(nom, { path, contentType: "image/png" });
};
const create = async (page: Page, name: string) => {
  const res = await page.request.post("/api/v1/properties", { data: { name, city: "Lille", kind: "T2", bedrooms: 1 } });
  expect(res.ok(), await res.text()).toBe(true);
  return toRemove.property((await res.json()).id as string);
};
const uid = () => `${test.info().project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

test("Exploitant : classe un logement pilote puis le retire, l'API et le journal suivent", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const id = await create(page, `Pilote ${uid()}`);
  // par défaut : non pilote, aussi dans l'API (liste et fiche)
  expect((await (await page.request.get(`/api/v1/properties/${id}`)).json()).reconciliationRequired).toBe(false);
  const list = (await (await page.request.get("/api/v1/properties")).json()).properties as { id: string; reconciliationRequired: boolean }[];
  expect(list.find((p) => p.id === id)?.reconciliationRequired).toBe(false);

  await page.goto(`/logements/${id}/validations`);
  const bloc = page.getByTestId("pilot");
  await expect(bloc.getByRole("heading", { name: TITRE })).toBeVisible();
  await expect(page.getByTestId("pilot-state")).toContainText("non pilote");
  await expect(bloc).toContainText("pour les autres, un simple conseil");
  await expectNoHorizontalOverflow(page, "validations : non pilote");
  await capture(page, "pilote-non-pilote");

  await bloc.getByRole("button", { name: "Classer comme logement pilote" }).click();
  await expect(page.getByTestId("pilot-state")).toContainText("logement pilote");
  await expect(bloc.getByRole("button", { name: "Retirer du pilote" })).toBeVisible();
  expect((await (await page.request.get(`/api/v1/properties/${id}`)).json()).reconciliationRequired).toBe(true);
  // l'état survit au rechargement
  await page.reload();
  await expect(page.getByTestId("pilot-state")).toContainText("logement pilote");
  await expectNoHorizontalOverflow(page, "validations : pilote");
  await capture(page, "pilote-pilote");
  // pilote : le rapprochement sur relevés est bloquant (lot 3) ; le détail du parcours est dans critere-pilote.spec.ts
  expect((await (await page.request.get(`/api/v1/properties/${id}/quality`)).json()).blockers).toContain("reconciliation");

  await bloc.getByRole("button", { name: "Retirer du pilote" }).click();
  await expect(page.getByTestId("pilot-state")).toContainText("non pilote");
  expect((await (await page.request.get(`/api/v1/properties/${id}`)).json()).reconciliationRequired).toBe(false);

  // journal : un événement par changement, avec l'état avant et après
  const audit = await (await page.request.get(`/api/audit-events?limit=50&entityId=${id}`)).json();
  const mine = (audit.events as { type: string; entityId: string; payload: unknown }[]).filter((e) => e.type === "property.pilot_set" && e.entityId === id);
  expect(mine.map((e) => e.payload)).toEqual([{ before: true, after: false }, { before: false, after: true }]);
  expect(errors, "erreurs console ou page").toEqual([]);
});

test.describe("Autre rôle que l'exploitant", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : comptes de rôles non créables sur cet environnement");

  test("Propriétaire : voit l'état en lecture seule, sans interrupteur", async ({ page, browser }) => {
    const id = await create(page, `Pilote lecture ${uid()}`);
    const u = await createRoleUser("OWNER", `pilote-${uid()}`.replace(/\W/g, "").slice(0, 30));
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: VERSION_COMPLETE.extraHTTPHeaders, viewport: page.viewportSize() ?? undefined, userAgent: await page.evaluate(() => navigator.userAgent), isMobile: test.info().project.use.isMobile, hasTouch: test.info().project.use.hasTouch, locale: "fr-FR" });
    try {
      await ctx.addCookies([{ name: "ns_vue", value: "complet", url: test.info().project.use.baseURL! }]);
      const p = await ctx.newPage();
      const errors: string[] = []; p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await p.goto("/connexion");
      await p.getByLabel("Adresse e-mail").fill(u.email);
      await p.getByLabel("Mot de passe").fill(u.password);
      await p.getByRole("button", { name: "Se connecter", exact: true }).click();
      await p.waitForURL((url) => !url.pathname.startsWith("/connexion"), { timeout: 15_000 });
      await p.goto(`/logements/${id}/validations`);
      const bloc = p.getByTestId("pilot");
      await expect(bloc.getByRole("heading", { name: TITRE })).toBeVisible();
      await expect(p.getByTestId("pilot-state")).toContainText("non pilote");
      await expect(p.getByTestId("pilot-readonly")).toContainText("réservé à l'exploitant");
      await expect(bloc.getByRole("button")).toHaveCount(0);
      await expectNoHorizontalOverflow(p, "validations : lecture seule");
      await capture(p, "pilote-lecture-seule");
      expect((await (await p.request.get(`/api/v1/properties/${id}`)).json()).reconciliationRequired).toBe(false);
      expect(errors, "erreurs console ou page").toEqual([]);
    } finally { await ctx.close(); await deleteUser(u.id); }
  });
});
