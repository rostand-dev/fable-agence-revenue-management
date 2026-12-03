import { Client } from "pg";
import { expect, test, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";
import { useCreated } from "./helpers/properties";

/** supprimés après chaque test */
const toRemove = useCreated();

// écran réservé à l'ordinateur : testé en version complète à toutes les largeurs
test.use(VERSION_COMPLETE);

const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const ECON = { cleaningFeeChargedCents: 5000, cleaningCostCents: 4000, linenCostCents: 1000, nightlyVariableCostCents: 500, hardContributionPerNightCents: 3000, strategyContributionPerNightCents: 4000, channels: { AIRBNB: { commissionPct: 15.5, paymentFeePct: 0 } } };

// Planchers d'un logement déjà actif : un changement de coûts les périme, et l'écran Validations doit permettre de les revalider
// (avant : bouton absent et « Ce logement est déjà actif » à l'envoi, donc impasse).
test("Validations : les planchers périmés d'un logement actif se revalident", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Logement mis en base : DATABASE_URL requis.");
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  const res = await page.request.post("/api/v1/properties", { data: { name: `Actif ${uid(info)}`, city: "Lille", kind: "T2", bedrooms: 2 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query("update properties set status = 'SHADOW', economics = $2::jsonb where id = $1", [id, JSON.stringify(ECON)]);
    // planchers validés pendant l'observation, puis logement actif et coûts modifiés
    const val = await (await page.request.get(`/api/v1/properties/${id}/validations`)).json();
    expect((await page.request.post(`/api/v1/properties/${id}/validations/floors`, { data: { fingerprint: val.fingerprint } })).status()).toBe(200);
    await c.query("update properties set status = 'ACTIVE', economics = $2::jsonb where id = $1", [id, JSON.stringify({ ...ECON, cleaningCostCents: 4500 })]);
  } finally { await c.end(); }

  await page.goto(`/logements/${id}/validations`);
  await expect(page.getByRole("heading", { level: 1, name: "Validations avant activation" })).toBeVisible();
  await expect(page.getByTestId("validation-floors")).toContainText("à valider de nouveau");
  await expect(page.getByText("Planchers pas encore validables")).toHaveCount(0);
  const bouton = page.getByRole("button", { name: "Valider de nouveau les planchers" });
  await expect(bouton).toBeVisible();
  await expectNoHorizontalOverflow(page, "/validations logement actif périmé");
  // espacements : le bouton ne colle pas au champ commentaire, ni le champ à la dernière carte de la grille
  const champ = await page.getByLabel("Commentaire (facultatif)").boundingBox();
  const btn = await bouton.boundingBox();
  const derniere = await page.locator('[data-testid^="floor-"]:not([data-testid="floor-seasons"])').last().boundingBox(); // dernière carte, quel que soit le nombre de canaux
  expect(btn!.y - (champ!.y + champ!.height)).toBeGreaterThanOrEqual(12);
  expect(champ!.y - (derniere!.y + derniere!.height)).toBeGreaterThanOrEqual(16);
  await page.screenshot({ path: `test-results/validations-actif-${info.project.name}-avant.png`, fullPage: true });

  await page.getByLabel("Commentaire (facultatif)").fill("Coûts de ménage mis à jour");
  await bouton.click();
  await expect(page.getByTestId("validation-floors")).toContainText(/^\s*validés/);
  await expect(page.getByTestId("validation-floors")).not.toContainText("à valider de nouveau");
  await expect(page.getByText("Planchers validés.")).toBeVisible(); // toast de succès, même si le formulaire a disparu
  // le focus clavier n'est pas perdu avec le bouton retiré
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  // validation en succès : le bouton et le champ commentaire disparaissent
  await expect(page.getByRole("button", { name: /Valider (de nouveau )?(ces|les) planchers/ })).toHaveCount(0);
  await expect(page.getByLabel("Commentaire (facultatif)")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "/validations logement actif revalidé");
  await page.screenshot({ path: `test-results/validations-actif-${info.project.name}-apres.png`, fullPage: true });

  // le logement reste actif, la checklist n'a plus de point bloquant sur les planchers, et l'API répond comme l'écran
  const q = await (await page.request.get(`/api/v1/properties/${id}/quality`)).json();
  expect(q.status).toBe("ACTIVE");
  expect(q.blockers).not.toContain("floors");
  expect((await (await page.request.get(`/api/v1/properties/${id}/validations`)).json()).floors.status).toBe("OK");
  // une empreinte qui n'est pas celle de la grille courante reste refusée (409)
  expect((await page.request.post(`/api/v1/properties/${id}/validations/floors`, { data: { fingerprint: "0".repeat(32) } })).status()).toBe(409);
  // nouveau changement de coûts : les planchers redeviennent « à valider de nouveau » et le formulaire revient, vide
  const c2 = new Client({ connectionString: process.env.DATABASE_URL }); await c2.connect();
  try { await c2.query("update properties set economics = $2::jsonb where id = $1", [id, JSON.stringify({ ...ECON, cleaningCostCents: 4600 })]); } finally { await c2.end(); }
  await page.reload();
  await expect(page.getByTestId("validation-floors")).toContainText("à valider de nouveau");
  await expect(page.getByRole("button", { name: "Valider de nouveau les planchers" })).toBeVisible();
  await expect(page.getByLabel("Commentaire (facultatif)")).toHaveValue("");
  expect(errors).toEqual([]);
});
