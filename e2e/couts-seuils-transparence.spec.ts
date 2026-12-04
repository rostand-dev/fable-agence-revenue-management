import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { VERSION_COMPLETE } from "./helpers/view";
import { modelFromAnswers } from "../src/lib/engine/costs";

// « Coûts et seuils » : prix affiché / PriceLabs, « Voir le calcul », seuil de dérangement vs charges fixes, minimum PriceLabs majoré. Bureau, 390 et 360 px.
const toRemove = useCreated();
const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// Réponses d'un logement type (valeurs inventées) : 2 nuits → plancher ≈ 145 € Airbnb, ≈ 146 € Booking, affichés.
const ANSWERS = { airbnbPct: "18,6", bookingPct: "17,8", bookingFeePct: "1,5", cleaningFee: "121", cleaningCost: "100", linenMode: "included", nightMode: "included", hardMode: "set", hard: "117",
  rent: "1205", coop: "390", insurance: "25", subs: "104", taxes: "213", other: "15", nightsMonth: "19", rentCounted: "yes", taxMode: "direct", taxPct: "0" };

async function property(page: Page, info: TestInfo, o: { markups: { key: string; label: string; pct: number | null }[]; minPriceCents: number | null; answers?: Record<string, string> }): Promise<string> {
  const res = await page.request.post("/api/v1/properties", { data: { name: `Seuils ${uid(info)}`, city: "Évry-Courcouronnes", kind: "T5", bedrooms: 4 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query("update properties set status = 'SHADOW', onboarding = $2::jsonb, channel_markups = $3::jsonb, strategy = $4::jsonb, economics = $5::jsonb where id = $1", [id,
      JSON.stringify({ step: "verification", completedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() }),
      JSON.stringify(o.markups), JSON.stringify(o.minPriceCents === null ? {} : { minPriceCents: o.minPriceCents }), JSON.stringify(modelFromAnswers((o.answers ?? ANSWERS) as any))]);
  } finally { await c.end(); }
  return id;
}
const M = [{ key: "airbnb", label: "Airbnb", pct: 23 }, { key: "booking", label: "Booking.com", pct: 34 }];

test.describe("version complète", () => {
  test.use(VERSION_COMPLETE);

  test("Résultat : légende, planchers affichés et PriceLabs, calcul détaillé, minimum PriceLabs trop bas sur Booking", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement posé en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const id = await property(page, info, { markups: M, minPriceCents: 12000 });
    await page.goto(`/logements/${id}/couts?etape=8`);
    await expect(page.getByTestId("amount-legend")).toContainText("Affiché");
    const bk = page.getByTestId("panel-BOOKING");
    await expect(bk).toContainText("affiché");
    await expect(bk).toContainText(/dans PriceLabs/);
    await expect(bk.getByText(/110\s*€ dans PriceLabs/)).toBeVisible();
    await expect(page.getByTestId("panel-AIRBNB").getByText(/118\s*€ dans PriceLabs/)).toBeVisible();
    // le calcul est fermé par défaut, puis se déplie
    const calc = page.getByTestId("calc-BOOKING-hard");
    await expect(calc).not.toHaveAttribute("open", "");
    await calc.locator("summary").click();
    await page.getByTestId("amount-legend").getByRole("button", { name: /majoration SuperHote/ }).click(); // ouvre le terme : pas de HTML invalide
    await expect(calc).toContainText("Net par nuit");
    await expect(calc).toContainText("Commission Booking.com");
    // minimum PriceLabs : 120 € × 1,34 = 160,80 € affiché (au-dessus), × 1,23 = 147,60 € (au-dessus de ≈145 €) : état « ok » avec ces valeurs
    const card = page.getByTestId("minprice-card");
    await expect(card).toContainText("avant majoration SuperHote");
    await expect(card).toContainText("majoration 34 %");
    await expect(card).toHaveAttribute("data-state", "ok");
    await expect(card).toContainText("Votre minimum protège le plancher sur chaque canal");
    await expectNoHorizontalOverflow(page, "/couts résultat");
    expect(errors).toEqual([]);
  });

  test("Résultat : un minimum PriceLabs trop bas est signalé avec le minimum conseillé ; une majoration inconnue n'est pas prise pour 0 %", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement posé en base : DATABASE_URL requis.");
    const low = await property(page, info, { markups: M, minPriceCents: 11000 });
    await page.goto(`/logements/${low}/couts?etape=8`);
    const card = page.getByTestId("minprice-card");
    await expect(card).toHaveAttribute("data-state", "low");
    await expect(card).toContainText(/Relevez votre minimum PriceLabs à au moins\s*118\s*€/);
    await expectNoHorizontalOverflow(page, "/couts minimum bas");

    const unk = await property(page, info, { markups: [{ key: "airbnb", label: "Airbnb", pct: 23 }, { key: "booking", label: "Booking.com", pct: null }], minPriceCents: 12000 });
    await page.goto(`/logements/${unk}/couts?etape=8`);
    await expect(page.getByTestId("minprice-card")).toHaveAttribute("data-state", "unknown");
    await expect(page.getByTestId("minprice-card")).toContainText("majoration inconnue");
    await expect(page.getByTestId("panel-BOOKING")).toContainText("majoration inconnue");
  });

  test("Dérangement et charges fixes : le plus élevé des deux fixe le plancher stratégique, dit explicitement", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement posé en base : DATABASE_URL requis.");
    const id = await property(page, info, { markups: M, minPriceCents: null });
    await page.goto(`/logements/${id}/couts?etape=5`);
    const note = page.getByTestId("hard-vs-fixed-note");
    await expect(note).toContainText("le plus élevé des deux");
    await expect(note).toContainText("117 € de seuil contre 102,74 € de charges fixes");
    await expectNoHorizontalOverflow(page, "/couts étape 5");
    await page.goto(`/logements/${id}/couts?etape=6`);
    await expect(page.getByText(/Votre seuil de dérangement \(117 €\) est plus élevé/)).toBeVisible();
    await expectNoHorizontalOverflow(page, "/couts étape 6");
  });
});

test.describe("sans seuil de dérangement", () => {
  test.use(VERSION_COMPLETE);
  test("« Couvrir les coûts de la nuit me suffit » : le plancher absolu reprend les charges fixes (127 €), plus 1 €", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement posé en base : DATABASE_URL requis.");
    const id = await property(page, info, { markups: M, minPriceCents: 12000, answers: { ...ANSWERS, hardMode: "none", hard: "" } });
    await page.goto(`/logements/${id}/couts?etape=5`);
    await expect(page.getByText("le plancher absolu reprend vos charges fixes").first()).toBeVisible();
    const air = page.getByTestId("panel-AIRBNB");
    await expect(air).toContainText(/127\s*€\s*affiché/); // 102,74 € de charges fixes par nuit vendue
    await expect(air).toContainText("sans seuil de dérangement");
    await expect(air).not.toContainText(/(^|[^\d,])1(,\d+)?\s*€\s*affiché/);
    await expectNoHorizontalOverflow(page, "/couts étape 5 sans seuil");
  });
});

test.describe("onglet Économie", () => {
  test.use(VERSION_COMPLETE);
  test("Planchers affichés, seuil vs charges fixes et minimum PriceLabs majoré, même vocabulaire que le parcours", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement posé en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const id = await property(page, info, { markups: M, minPriceCents: 11000 });
    await page.goto(`/logements/${id}?tab=economie`);
    await expect(page.getByTestId("amount-legend")).toContainText("Affiché");
    await expect(page.getByTestId("eco-basis-note")).toContainText("suit votre seuil de dérangement");
    await expect(page.getByTestId("minprice-card")).toHaveAttribute("data-state", "low");
    await expect(page.getByTestId("minprice-card")).toContainText(/118\s*€/);
    await expectNoHorizontalOverflow(page, "fiche Économie");
    expect(errors).toEqual([]);
  });
});
