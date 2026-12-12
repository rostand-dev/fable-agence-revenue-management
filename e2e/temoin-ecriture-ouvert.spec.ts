import { expect as baseExpect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";

// Écriture témoin de bout en bout, VERROU OUVERT, contre le faux serveur PriceLabs. La CI ne pose pas PRICELABS_WRITE_ENABLED sur l'application principale (e2e/pricelabs-fake.spec.ts le vérifie) :
// la configuration Playwright lance donc une SECONDE instance de l'application (même base) avec PRICELABS_WRITE_ENABLED=true, branchée sur son PROPRE faux serveur PriceLabs : E2E_WRITE_OPEN_URL et
// E2E_WRITE_OPEN_FAKE_URL en donnent les adresses. Un faux serveur à part, parce que d'autres fichiers vérifient qu'aucune écriture n'a eu lieu sur le leur : une écriture témoin faite en parallèle les fausserait.
// Ce fichier s'y branche ; sans cette instance (application distante, faux serveur absent), il est ignoré. Aux trois largeurs : bureau, 390 et 360 px.
const OPEN = process.env.E2E_WRITE_OPEN_URL?.trim() || "";
const expect = baseExpect.configure({ timeout: 30_000 });
test.setTimeout(150_000);
test.use({ ...VERSION_COMPLETE, baseURL: OPEN || undefined });

const FAKE = process.env.E2E_WRITE_OPEN_FAKE_URL?.trim() || null;
const suffix = (info: TestInfo) => `${info.project.name.replace(/[^a-z0-9]/gi, "")}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.padEnd(12, "0");
const created: { id: string; name: string }[] = [];
test.beforeEach(() => { test.skip(!FAKE || !OPEN, "Seconde instance (PRICELABS_WRITE_ENABLED=true) et faux serveur PriceLabs locaux requis."); });
test.afterEach(async ({ page }) => { for (const c of created.splice(0)) await page.request.delete(`/api/v1/properties/${c.id}`, { data: { confirmName: c.name } }).catch(() => {}); });

type Call = { method: string; path: string; write: boolean; status: number };
const calls = async (page: Page): Promise<Call[]> => (await page.request.get(`${FAKE}/__calls`)).json();

async function linkedProperty(page: Page, info: TestInfo) {
  const name = `Châtillon témoin ${suffix(info)}`, key = `fake-nominal-${suffix(info)}`;
  const res = await page.request.post("/api/v1/properties", { data: { name, city: "Châtillon", kind: "T3", bedrooms: 2, capacity: 4 } });
  expect(res.status(), await res.text()).toBe(201);
  const id = (await res.json()).id as string;
  created.push({ id, name });
  await page.goto(`/logements/${id}?tab=pricelabs`);
  await page.getByLabel(/Clé API PriceLabs/).fill(key);
  await page.getByRole("button", { name: "Vérifier et connecter" }).click();
  await page.getByRole("button", { name: /rattacher/i }).click();
  await expect(page.getByText("réussie")).toBeVisible();
  const listing = (await (await page.request.get(`${FAKE}/listings`, { headers: { "x-api-key": key } })).json()).listings[0].id as string;
  return { id, name, key, listing };
}

test.describe("Écriture témoin, verrou ouvert : parcours complet (indicateur « vérifiée » de la page Intégrations)", () => {
// en série : le test affirme l'indicateur « vérifiée » du compte
test.describe.configure({ mode: "serial" });
test("Écriture témoin, verrou ouvert : confirmation, écriture, relecture, retrait, preuve conservée et indicateur", async ({ page }, info) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const { id, name, key, listing } = await linkedProperty(page, info);
  const mine = async () => (await calls(page)).filter((c) => c.path.includes(`/listings/${listing}/overrides`));
  const base = (await mine()).length;
  await page.goto(`/logements/${id}?tab=pricelabs`);
  const panel = page.getByTestId("witness-panel");
  await expect(panel.getByRole("heading", { name: "Écriture témoin" })).toBeVisible();
  // verrou ouvert : plus de bandeau « désactivée », une mise en garde claire à la place
  await expect(panel.getByText("Écriture désactivée sur cet environnement")).toHaveCount(0);
  await expect(panel.getByText("Une vraie écriture, aussitôt retirée")).toBeVisible();
  // indicateur calculé pour tout le compte, les projets tournent en parallèle sur le même compte : jamais « jamais vérifiée » affirmé avant lancement
  await expect(panel.getByTestId("witness-indicator")).toContainText(/Écriture (jamais )?vérifiée/);
  await expectNoHorizontalOverflow(page, "écriture témoin (avant lancement)");

  // fenêtre de confirmation : sans la case cochée, rien ne part
  await panel.getByTestId("witness-open").click();
  const dialog = page.getByTestId("witness-dialog");
  await expect(dialog.getByRole("heading", { name: "Lancer l'écriture témoin ?" })).toBeVisible();
  await expect(dialog.getByText("égal au prix déjà envoyé à SuperHote").first()).toBeVisible();
  await expectNoHorizontalOverflow(page, "fenêtre de confirmation de l'écriture témoin");
  await dialog.screenshot({ path: info.outputPath("temoin-confirmation.png") });
  await info.attach("temoin-confirmation", { path: info.outputPath("temoin-confirmation.png"), contentType: "image/png" });
  await dialog.getByRole("button", { name: "Confirmer et écrire chez PriceLabs" }).click();
  await expect(dialog).toBeVisible();
  expect((await mine()).length, "rien n'est envoyé sans confirmation").toBe(base);
  // annuler ferme la fenêtre sans rien envoyer
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toBeHidden();
  expect((await mine()).length).toBe(base);

  // confirmation explicite : la case, puis le bouton
  await panel.getByTestId("witness-open").click();
  await dialog.getByLabel(/J'ai compris/).check();
  await dialog.getByRole("button", { name: "Confirmer et écrire chez PriceLabs" }).click();
  await expect(dialog).toBeHidden();

  // la preuve : quatre étapes réussies, horodatées, avec reçus et empreintes
  const proof = panel.getByTestId("witness-proof").first();
  await expect(proof.getByText("Vérifiée : écrite, relue, retirée")).toBeVisible();
  const steps = proof.getByTestId("witness-step");
  await expect(steps).toHaveCount(4);
  for (const s of ["PRECONDITION", "WRITE", "READBACK", "ROLLBACK"]) await expect(proof.locator(`[data-step="${s}"]`)).toHaveAttribute("data-status", "OK");
  await expect(proof.locator('[data-step="PRECONDITION"]')).toContainText(/Source du prix écrit : prix envoyé à SuperHote \(user_price.*à titre d'information le prix recommandé est/); // le faux serveur envoie le recommandé + 2 € avant J+80 : envoyé ≠ recommandé, et c'est l'envoyé qui est écrit
  await expect(proof.locator('[data-step="PRECONDITION"]')).toContainText("ce qui part vers SuperHote ne change pas");
  await expect(proof.getByText("égal au prix envoyé à SuperHote").first()).toBeVisible();
  await expect(proof.locator('[data-step="WRITE"]')).toContainText(`POST /listings/${listing}/overrides → 200`);
  await expect(proof.locator('[data-step="ROLLBACK"]')).toContainText(`DELETE /listings/${listing}/overrides → 204`);
  await expect(proof.locator('[data-step="WRITE"] time')).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
  await expect(proof.locator('[data-step="WRITE"] code').first()).toBeVisible(); // empreinte
  await expect(proof.getByText("Empreintes avant / après").first()).toBeVisible();
  await expect(panel.getByTestId("witness-indicator")).toContainText("Écriture vérifiée sur ce compte le");
  await expectNoHorizontalOverflow(page, "écriture témoin (preuve)");
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: info.outputPath("temoin-preuve.png") });
  await info.attach("temoin-preuve", { path: info.outputPath("temoin-preuve.png"), contentType: "image/png" });

  // chez PriceLabs (faux serveur) : un POST puis un DELETE sur ce logement, et plus aucun prix daté à la fin
  const sent = (await mine()).slice(base).filter((c) => c.write);
  expect(sent.map((c) => `${c.method} ${c.status}`)).toEqual(["POST 200", "DELETE 204"]);
  const left = await (await page.request.get(`${FAKE}/listings/${listing}/overrides?pms=superhote&start_date=2000-01-01&end_date=2100-01-01`, { headers: { "x-api-key": key } })).json();
  expect(left.overrides, "aucun prix daté ne reste").toEqual([]);

  // conservé : la preuve se retrouve après rechargement, et l'indicateur figure dans les capacités de l'intégration
  await page.reload();
  await expect(page.getByTestId("witness-panel").getByTestId("witness-proof").first().getByText("Vérifiée : écrite, relue, retirée")).toBeVisible();
  await page.goto("/integrations");
  const card = page.locator("article.stratum", { has: page.getByRole("heading", { name: "PriceLabs" }) });
  // « vérifiée » n'est affirmé que par un seul projet (bureau) : l'indicateur est celui du compte entier, partagé par les trois projets lancés en parallèle ; les autres contrôlent seulement l'affichage
  if (info.project.name === "bureau") await expect(card.getByTestId("write-witness-indicator")).toContainText("Écriture vérifiée sur ce compte le");
  else await expect(card.getByTestId("write-witness-indicator")).toContainText(/Écriture (jamais )?vérifiée/);
  await expectNoHorizontalOverflow(page, "page Intégrations (écriture vérifiée)");
  await card.screenshot({ path: info.outputPath("temoin-integrations.png") });
  await info.attach("temoin-integrations", { path: info.outputPath("temoin-integrations.png"), contentType: "image/png" });

  // tracé au journal d'audit
  await page.goto("/historique?cat=EXECUTION#journal");
  await expect(page.getByText("Écriture témoin vérifiée").first()).toBeVisible();
  expect(errors).toEqual([]);
  void name;
});
});

test("Écriture témoin : écriture refusée par PriceLabs (403), témoin en échec, jamais pris pour vérifié, aucun retrait inutile", async ({ page }, info) => {
  const name = `Châtillon témoin refusé ${suffix(info)}`, key = `fake-write-forbidden-${suffix(info)}`;
  const res = await page.request.post("/api/v1/properties", { data: { name, city: "Châtillon", kind: "T3", bedrooms: 2, capacity: 4 } });
  const id = (await res.json()).id as string;
  created.push({ id, name });
  await page.goto(`/logements/${id}?tab=pricelabs`);
  await page.getByLabel(/Clé API PriceLabs/).fill(key);
  await page.getByRole("button", { name: "Vérifier et connecter" }).click();
  await page.getByRole("button", { name: /rattacher/i }).click();
  await expect(page.getByText("réussie")).toBeVisible();
  const listing = (await (await page.request.get(`${FAKE}/listings`, { headers: { "x-api-key": key } })).json()).listings[0].id as string;
  const base = (await calls(page)).filter((c) => c.path.includes(`/listings/${listing}/overrides`)).length;
  const panel = page.getByTestId("witness-panel");
  await panel.getByTestId("witness-open").click();
  await page.getByTestId("witness-dialog").getByLabel(/J'ai compris/).check();
  await page.getByTestId("witness-dialog").getByRole("button", { name: "Confirmer et écrire chez PriceLabs" }).click();
  await expect(page.getByTestId("witness-dialog")).toBeHidden();
  const proof = panel.getByTestId("witness-proof").first();
  await expect(proof.getByText("En échec", { exact: true })).toBeVisible();
  await expect(proof.locator('[data-step="PRECONDITION"]')).toHaveAttribute("data-status", "OK");
  await expect(proof.locator('[data-step="WRITE"]')).toHaveAttribute("data-status", "FAILED");
  await expect(proof.locator('[data-step="WRITE"]')).toContainText("Rien n'a été modifié");
  await expect(proof.locator('[data-step="READBACK"]')).toHaveAttribute("data-status", "SKIPPED");
  await expect(proof.locator('[data-step="ROLLBACK"]')).toHaveAttribute("data-status", "SKIPPED");
  // compte entier, projets en parallèle : l'indicateur n'est pas affirmé « jamais vérifiée » ; la preuve de CE logement (witness-proof) dit qu'il est en échec
  await expect(panel.getByTestId("witness-indicator")).toContainText(/Écriture (jamais )?vérifiée/);
  await expectNoHorizontalOverflow(page, "écriture témoin refusée par PriceLabs");
  await panel.screenshot({ path: info.outputPath("temoin-echec.png") });
  await info.attach("temoin-echec", { path: info.outputPath("temoin-echec.png"), contentType: "image/png" });
  const sent = (await calls(page)).filter((c) => c.path.includes(`/listings/${listing}/overrides`)).slice(base).filter((c) => c.method !== "GET"); // un échec simulé n'est pas consigné comme écriture par le faux serveur : on compte les requêtes qui ne sont pas des lectures
  expect(sent.map((c) => `${c.method} ${c.status}`), "une seule tentative d'écriture, refusée, aucune suppression").toEqual(["POST 403"]);
});
