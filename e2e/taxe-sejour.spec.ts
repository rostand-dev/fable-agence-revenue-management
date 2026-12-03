import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { VERSION_COMPLETE } from "./helpers/view";

// Étape 2 de « Coûts et seuils » : part de taxe de séjour mesurée par Inès par plateforme, alertes, choix du taux. Bureau, 390 et 360 px.
const toRemove = useCreated();
const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** Logement lancé dont la dernière lecture SuperHote porte une mesure de taxe (valeurs inventées). */
async function property(page: Page, info: TestInfo, observedTouristTax: unknown): Promise<string> {
  const res = await page.request.post("/api/v1/properties", { data: { name: `Taxe ${uid(info)}`, city: "Évry-Courcouronnes", kind: "T5", bedrooms: 4 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query("update properties set status = 'SHADOW', onboarding = $2::jsonb, superhote = $3::jsonb where id = $1", [id,
      JSON.stringify({ step: "verification", completedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() }),
      JSON.stringify({ lastSync: { ok: true, at: new Date().toISOString(), reservations: 29, observedTouristTax } })]);
  } finally { await c.end(); }
  return id;
}
const economics = async (id: string) => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try { return (await c.query("select economics from properties where id = $1", [id])).rows[0].economics; } finally { await c.end(); }
};

test.describe("version complète", () => {
  test.use(VERSION_COMPLETE); // écran de configuration réservé à l'ordinateur : testé en version complète à toutes les largeurs

  test("Taxe de séjour : mesure par plateforme, alertes, un taux par plateforme puis le plus prudent", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Mesure SuperHote posée en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const id = await property(page, info, {
      AIRBNB: { pct: 3.1, n: 18, from: "2026-01-04", to: "2026-11-20", zeroTax: 0 },
      BOOKING: { pct: 5.4, n: 11, from: "2026-02-10", to: "2026-11-28", zeroTax: 2 },
    });
    await page.goto(`/logements/${id}/couts?etape=2`);
    await expect(page.getByText("J'ai relu vos réservations SuperHote de l'année")).toBeVisible();
    const measure = page.locator(".block-faits", { hasText: "Part de taxe de séjour mesurée" });
    await expect(measure).toContainText("Airbnb · 18 séjours, du 04/01/2026 au 20/11/2026");
    await expect(measure).toContainText("5,4 %");
    await expect(page.getByText("2,3 points d'écart")).toBeVisible();
    await expect(page.getByText("2 séjours Booking.com sans taxe de séjour")).toBeVisible();
    await expect(page.getByRole("link", { name: "Ouvrir Validations" })).toHaveAttribute("href", `/logements/${id}/validations`);
    await expectNoHorizontalOverflow(page, "/couts étape 2");

    // par défaut : un taux par plateforme, valeurs mesurées reprises
    await expect(page.getByRole("radio", { name: /Un taux par plateforme/ })).toBeChecked();
    await expect(page.getByLabel(/Part de taxe sur Airbnb/)).toHaveValue("3,1");
    await expect(page.getByLabel(/Part de taxe sur Booking\.com/)).toHaveValue("5,4");
    const note = page.locator(".kpi-note", { hasText: "Parts retenues" });
    await expect(note).toContainText("Airbnb 3,1 %");
    await expect(note).toContainText("autres réservations 5,4 %");

    // le plus prudent : un seul taux, le plus haut
    await page.getByRole("radio", { name: /Un seul taux, le plus prudent/ }).check();
    await expect(page.locator(".kpi-note", { hasText: "Part retenue" })).toContainText("5,4 %");
    await expect(page.locator(".kpi-note", { hasText: "Part retenue" })).toContainText("sur toutes les plateformes");

    // retour au taux par plateforme, Booking corrigé à la main, puis enregistrement de l'étape
    await page.getByRole("radio", { name: /Un taux par plateforme/ }).check();
    await page.getByLabel(/Part de taxe sur Booking\.com/).fill("5");
    await expect(page.getByRole("button", { name: /Reprendre 5,4 %/ })).toBeVisible(); // la mesure reste proposée
    await expectNoHorizontalOverflow(page, "/couts étape 2 saisie");
    await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
    await expect(page.locator(".wiz-here")).toContainText("Ménage et linge");
    await expect.poll(async () => (await economics(id))?.touristTaxPctByChannel).toEqual({ AIRBNB: 3.1, BOOKING: 5 });
    expect((await economics(id)).touristTaxPct).toBe(5);

    // reprise : le choix et les valeurs sont retrouvés ; un champ vidé exprès le reste
    await page.goto(`/logements/${id}/couts?etape=2`);
    await expect(page.getByRole("radio", { name: /Un taux par plateforme/ })).toBeChecked();
    await expect(page.getByLabel(/Part de taxe sur Booking\.com/)).toHaveValue("5");
    await page.getByLabel(/Part de taxe sur Airbnb/).fill("");
    await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
    await expect(page.locator(".wiz-here")).toContainText("Ménage et linge");
    await expect.poll(async () => (await economics(id))?.touristTaxPctByChannel).toEqual({ BOOKING: 5 });
    await page.goto(`/logements/${id}/couts?etape=2`);
    await expect(page.getByLabel(/Part de taxe sur Airbnb/)).toHaveValue("");

    // section Économie de la fiche : un taux par plateforme
    await page.goto(`/logements/${id}?tab=economie`);
    await expect(page.getByText(/Booking\.com 5 % · autres 5 %/)).toBeVisible();
    await expectNoHorizontalOverflow(page, "fiche Économie");
    expect(errors).toEqual([]);
  });

  test("Taxe de séjour : la mesure n'est jamais enregistrée sans passer par l'étape 2, ni à la place d'un choix déjà fait", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Mesure SuperHote posée en base : DATABASE_URL requis.");
    const obs = { AIRBNB: { pct: 3.1, n: 18, from: "2026-01-04", to: "2026-11-20", zeroTax: 0 }, BOOKING: { pct: 5.4, n: 11, from: "2026-02-10", to: "2026-11-28", zeroTax: 0 } };
    // enregistrement depuis une autre étape : rien n'est écrit pour la taxe
    const other = await property(page, info, obs);
    await page.goto(`/logements/${other}/couts?etape=3`);
    await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
    await expect(page.locator(".wiz-here")).toContainText("Coût d'une nuit");
    await expect.poll(async () => (await economics(other)) !== null).toBe(true);
    const saved = await economics(other);
    expect(saved.touristTaxPct ?? null).toBeNull();
    expect(saved.touristTaxPctByChannel).toBeUndefined();

    // choix déjà fait (« je connais le pourcentage ») : conservé, la mesure n'est que proposée
    await page.goto(`/logements/${other}/couts?etape=2`);
    await page.getByRole("radio", { name: /Je connais le pourcentage/ }).check();
    await page.getByLabel(/Part de la taxe de séjour/).fill("4");
    await page.getByRole("button", { name: "Enregistrer et continuer" }).click();
    await expect(page.locator(".wiz-here")).toContainText("Ménage et linge");
    await page.goto(`/logements/${other}/couts?etape=2`);
    await expect(page.getByRole("radio", { name: /Je connais le pourcentage/ })).toBeChecked();
    await expect(page.getByLabel(/Part de la taxe de séjour/)).toHaveValue("4");
  });

  test("Taxe de séjour : aucune taxe lue sur une plateforme alors que l'autre en a, signalé et non repris", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Mesure SuperHote posée en base : DATABASE_URL requis.");
    const id = await property(page, info, { AIRBNB: { pct: 3.1, n: 18, from: "2026-01-04", to: "2026-11-20", zeroTax: 0 }, BOOKING: { pct: 0, n: 6, from: "2026-02-10", to: "2026-11-28", zeroTax: 0 } });
    await page.goto(`/logements/${id}/couts?etape=2`);
    await expect(page.getByText("Aucune taxe de séjour lue sur Booking.com")).toBeVisible();
    await expect(page.getByText(/points? d'écart/)).toHaveCount(0);
    await expect(page.getByLabel(/Part de taxe sur Airbnb/)).toHaveValue("3,1");
    await expect(page.getByLabel(/Part de taxe sur Booking\.com/)).toHaveValue("");
    await expectNoHorizontalOverflow(page, "/couts étape 2 canal sans taxe");
  });

  test("Taxe de séjour : parts proches, aucune alerte ; sans mesure, l'étape reste celle d'avant", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Mesure SuperHote posée en base : DATABASE_URL requis.");
    const close = await property(page, info, { AIRBNB: { pct: 4.6, n: 9, from: "2026-03-01", to: "2026-11-01", zeroTax: 0 }, BOOKING: { pct: 5.1, n: 7, from: "2026-03-05", to: "2026-11-10", zeroTax: 0 } });
    await page.goto(`/logements/${close}/couts?etape=2`);
    await expect(page.getByRole("radio", { name: /Un taux par plateforme/ })).toBeChecked();
    await expect(page.getByText(/points? d'écart/)).toHaveCount(0);
    await expect(page.getByText(/sans taxe de séjour/)).toHaveCount(0);

    const none = await property(page, info, {});
    await page.goto(`/logements/${none}/couts?etape=2`);
    await expect(page.getByText("Dites-moi quelle part elle représente")).toBeVisible();
    await expect(page.getByRole("radio", { name: /Un taux par plateforme/ })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: /Je la calcule avec mes statistiques/ })).toBeChecked();
    await expectNoHorizontalOverflow(page, "/couts étape 2 sans mesure");
  });
});
