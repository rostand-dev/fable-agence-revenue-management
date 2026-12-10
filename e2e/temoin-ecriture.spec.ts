import { expect as baseExpect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";

// L'écriture réelle chez PriceLabs est FERMÉE par défaut (verrou PRICELABS_WRITE_ENABLED), comme en CI et en production : l'instance de l'application qui sert ce fichier ne l'ouvre pas.
// Ce fichier vérifie l'affichage « Écriture désactivée sur cet environnement » dans l'écriture témoin, aux trois largeurs, et qu'aucun appel d'écriture ne part.
// Le parcours complet verrou ouvert est dans e2e/temoin-ecriture-ouvert.spec.ts (seconde instance de l'application, PRICELABS_WRITE_ENABLED=true).
const expect = baseExpect.configure({ timeout: 30_000 });
test.setTimeout(120_000);
test.use(VERSION_COMPLETE);

const FAKE = (() => { try { const u = new URL(process.env.PRICELABS_API_BASE ?? ""); return u.hostname === "127.0.0.1" ? u.origin : null; } catch { return null; } })();
const suffix = (info: TestInfo) => `${info.project.name.replace(/[^a-z0-9]/gi, "")}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.padEnd(12, "0");
const created: { id: string; name: string }[] = [];
test.beforeEach(() => { test.skip(!FAKE, "Faux serveur PriceLabs : PRICELABS_API_BASE doit pointer vers 127.0.0.1."); });
test.afterEach(async ({ page }) => { for (const c of created.splice(0)) await page.request.delete(`/api/v1/properties/${c.id}`, { data: { confirmName: c.name } }).catch(() => {}); });

async function linkedProperty(page: Page, info: TestInfo) {
  const name = `PL témoin fermé ${suffix(info)}`;
  const res = await page.request.post("/api/v1/properties", { data: { name, city: "Châtillon", kind: "T3", bedrooms: 2, capacity: 4 } });
  expect(res.status(), await res.text()).toBe(201);
  const id = (await res.json()).id as string;
  created.push({ id, name });
  await page.goto(`/logements/${id}?tab=pricelabs`);
  await page.getByLabel(/Clé API PriceLabs/).fill(`fake-nominal-${suffix(info)}`);
  await page.getByRole("button", { name: "Vérifier et connecter" }).click();
  await page.getByRole("button", { name: /rattacher/i }).click();
  await expect(page.getByText("réussie")).toBeVisible();
  return { id, name };
}
const writes = async (page: Page) => ((await (await page.request.get(`${FAKE}/__calls`)).json()) as { method: string; path: string; write: boolean }[]).filter((c) => c.write);

test("Écriture témoin, verrou fermé : « Écriture désactivée sur cet environnement », bouton inactif, aucune écriture", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const { id } = await linkedProperty(page, info);
  const before = (await writes(page)).length;
  await page.goto(`/logements/${id}?tab=pricelabs`);
  const panel = page.getByTestId("witness-panel");
  await expect(panel.getByRole("heading", { name: "Écriture témoin" })).toBeVisible();
  await expect(panel.getByText("Écriture désactivée sur cet environnement").first()).toBeVisible();
  await expect(panel.getByTestId("witness-block")).toContainText("PRICELABS_WRITE_ENABLED");
  await expect(panel.getByTestId("witness-open")).toBeDisabled();
  // l'indicateur vaut pour tout le compte et les projets tournent en parallèle sur le même compte : « jamais vérifiée » ou « vérifiée » selon le moment, jamais affirmé ici
  await expect(panel.getByTestId("witness-indicator")).toContainText(/Écriture (jamais )?vérifiée/);
  await expect(panel.getByText("Aucune écriture témoin n'a encore été lancée")).toBeVisible();
  // aucune fenêtre de confirmation ne peut s'ouvrir
  await expect(page.getByTestId("witness-dialog")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "écriture témoin (verrou fermé)");
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: info.outputPath("temoin-verrou-ferme.png") });
  await info.attach("temoin-verrou-ferme", { path: info.outputPath("temoin-verrou-ferme.png"), contentType: "image/png" });
  expect((await writes(page)).length, "aucune écriture chez PriceLabs").toBe(before);
  expect(errors).toEqual([]);
});

test("Écriture témoin : jamais proposée sur un logement de démonstration", async ({ page }) => {
  await page.goto("/portefeuille");
  const demo = await page.request.get("/api/v1/properties");
  const props = (await demo.json()) as { id: string; isDemo?: boolean }[] | { properties?: { id: string; isDemo?: boolean }[] };
  const list = Array.isArray(props) ? props : props.properties ?? [];
  const d = list.find((p) => p.isDemo);
  test.skip(!d, "aucun logement de démonstration exposé par l'API");
  await page.goto(`/logements/${d!.id}?tab=pricelabs`);
  await expect(page.getByText("Logement de démonstration").first()).toBeVisible();
  await expect(page.getByTestId("witness-panel")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "onglet PriceLabs d'un logement de démonstration");
});
