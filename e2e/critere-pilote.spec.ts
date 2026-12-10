import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { VERSION_COMPLETE } from "./helpers/view";

/** supprimés après chaque test */
const toRemove = useCreated();
// écrans réservés à l'ordinateur : testés en version complète à toutes les largeurs
test.use(VERSION_COMPLETE);

// US-054 (suite, lots 3 et 4) : le critère « rapprochement sur relevés » est bloquant pour un logement pilote, conseil pour les autres,
// avec le bandeau « Non vérifié sur relevés ». Les logements et réservations sont créés par le test (le jeu de démonstration n'est pas touché).
// En CI, le compte de démo est l'exploitant (LLM_ADMIN_EMAILS) : il bascule le marqueur pilote depuis la page Validations.
const CAPTURES = "/mnt/project-files/captures/us-054-critere";
const BANDEAU = "Non vérifié sur relevés : contrôles automatiques de cohérence uniquement";
const ECON = { cleaningFeeChargedCents: 5000, cleaningCostCents: 4000, linenCostCents: 1000, nightlyVariableCostCents: 500, hardContributionPerNightCents: 3000, strategyContributionPerNightCents: 4000, channels: { AIRBNB: { commissionPct: 15.5, paymentFeePct: 0 } } };
const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: `${CAPTURES}/${info.project.name}-${name}.png`, fullPage: true }).catch(() => undefined);
const watch = (page: Page) => { const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); }); return errors; };

/** Logement en observation depuis 20 jours, complet ; mapping confirmé et planchers validés par l'interface : seul le rapprochement reste en jeu. */
async function observed(page: Page, info: TestInfo, label: string, withDirectDouble = false) {
  const res = await page.request.post("/api/v1/properties", { data: { name: `Critère ${label} ${uid(info)}`, city: "Lille", kind: "T2", bedrooms: 2 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    const pl = { apiKeyEnc: "x", listingId: "pl1", pms: "superhote", listingName: "Annonce", candidates: [{ id: "pl1", pms: "superhote", name: "Annonce", city: "Lille", bedrooms: 2 }], lastSync: { ok: true, at: new Date().toISOString(), days: 90 } };
    await c.query("update properties set status = 'SHADOW', economics = $2::jsonb, strategy = $3::jsonb, pricelabs = $4::jsonb, onboarding = $5::jsonb where id = $1", [id, JSON.stringify(ECON), JSON.stringify({ basePriceCents: 12000, minPriceCents: 8000, maxPriceCents: 20000, minStay: 2 }), JSON.stringify(pl), JSON.stringify({ step: "verification", completedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() })]);
    if (withDirectDouble) {
      const { rows: [p] } = await c.query("select tenant_id from properties where id = $1", [id]);
      for (const [ext, channel, gross] of [["B-1", "BOOKING", 30000], ["D-1", "DIRECT", 28000]] as const)
        await c.query(`insert into reservations (id, tenant_id, property_id, external_id, channel, check_in, check_out, nights, gross_room_cents, status, booked_at, source) values ($1,$2,$3,$4,$5,'2026-06-10','2026-06-13',3,$6,'CONFIRMED','2026-05-01','SUPERHOTE')`, [`res-crit-${id}-${ext}`, p.tenant_id, id, ext, channel, gross]);
    }
  } finally { await c.end(); }
  await page.goto(`/logements/${id}/mapping`);
  await page.getByRole("button", { name: /Confirmer le mapping/ }).click();
  await expect(page.getByTestId("mapping-status")).toContainText("confirmé");
  await page.goto(`/logements/${id}/validations`);
  await page.getByRole("button", { name: "Valider ces planchers" }).click();
  await expect(page.getByTestId("validation-floors")).toContainText("validés");
  return id;
}
/** Checklist de l'API, après avoir remis la lecture PriceLabs simulée (voir ci-dessous). */
const quality = async (page: Page, id: string) => { await refreshCalendar(id); return (await page.request.get(`/api/v1/properties/${id}/quality`)).json(); };
/** Ouvre la checklist jusqu'à ce que la lecture simulée tienne : l'application peut en relancer une en arrière-plan, qui échouerait avec la fausse clé. */
async function openSatisfied(page: Page, id: string) {
  await expect(async () => { await refreshCalendar(id); await page.goto(`/logements/${id}/qualite`); await expect(page.getByTestId("quality-status")).toContainText("checklist satisfaite", { timeout: 2_000 }); }).toPass({ timeout: 30_000 });
}
/** La lecture PriceLabs simulée peut être relancée par l'application avec la fausse clé du test, et échouer : on la remet. */
async function refreshCalendar(id: string) {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try { await c.query("update properties set pricelabs = jsonb_set(pricelabs, '{lastSync}', $2::jsonb) where id = $1", [id, JSON.stringify({ ok: true, at: new Date().toISOString(), days: 90 })]); } finally { await c.end(); }
}

test("Logement pilote sans relevé : activation bloquée, aucun bandeau ; bascule non pilote ↔ pilote réversible", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Logement mis en observation en base : DATABASE_URL requis.");
  const errors = watch(page);
  const id = await observed(page, info, "pilote");
  // non pilote par défaut : seul le rapprochement manque, il ne bloque pas
  expect(await quality(page, id)).toMatchObject({ reconciliationRequired: false, canActivate: true, blockers: [] });

  // l'exploitant classe le logement pilote
  await page.goto(`/logements/${id}/validations`);
  await page.getByTestId("pilot").getByRole("button", { name: "Classer comme logement pilote" }).click();
  await expect(page.getByTestId("pilot-state")).toContainText("logement pilote");
  await expect(page.getByTestId("not-verified")).toHaveCount(0);
  await expect(page.getByTestId("validation-reconciliation")).toContainText("non fait");
  await expectNoHorizontalOverflow(page, "/validations pilote");
  await shot(page, info, "validations-pilote");
  await refreshCalendar(id);
  expect(await quality(page, id)).toMatchObject({ reconciliationRequired: true, canActivate: false, blockers: ["reconciliation"] });
  const refused = await page.request.post(`/api/v1/properties/${id}/activate`);
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.message).toContain("Réservations rapprochées (échantillon)");
  await expect(async () => { await refreshCalendar(id); await page.goto(`/logements/${id}/qualite`); await expect(page.getByTestId("quality-status")).toContainText("1 point bloquant", { timeout: 2_000 }); }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId("quality-reconciliation")).toContainText("bloquant");
  await expect(page.getByTestId("not-verified")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Activer le logement/ })).toBeDisabled();
  await expectNoHorizontalOverflow(page, "/qualite pilote");
  await shot(page, info, "qualite-pilote");

  // retour non pilote : le critère redevient un conseil, le bandeau revient ; puis pilote de nouveau
  await page.goto(`/logements/${id}/validations`);
  await page.getByTestId("pilot").getByRole("button", { name: "Retirer du pilote" }).click();
  await expect(page.getByTestId("pilot-state")).toContainText("non pilote");
  await refreshCalendar(id);
  expect(await quality(page, id)).toMatchObject({ canActivate: true, blockers: [] });
  await page.getByTestId("pilot").getByRole("button", { name: "Classer comme logement pilote" }).click();
  await expect(page.getByTestId("pilot-state")).toContainText("logement pilote");
  await refreshCalendar(id);
  expect(await quality(page, id)).toMatchObject({ canActivate: false, blockers: ["reconciliation"] });
  expect(errors, "erreurs console ou page").toEqual([]);
});

test("Logement non pilote sans relevé : bandeau « Non vérifié », lien vers l'import, activation possible", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Logement mis en observation en base : DATABASE_URL requis.");
  const errors = watch(page);
  const id = await observed(page, info, "non pilote");
  await refreshCalendar(id);

  // page Validations : bandeau, aucune alerte, import des relevés toujours là
  await page.goto(`/logements/${id}/validations`);
  const bandeau = page.getByTestId("not-verified");
  await expect(bandeau).toContainText(BANDEAU);
  await expect(page.getByTestId("not-verified-text")).toContainText("ne sont pas rapprochées de vos relevés");
  await expect(page.getByTestId("not-verified-none")).toContainText("Aucune alerte de cohérence active");
  await expect(page.getByTestId("validation-reconciliation")).toContainText("non exigé");
  await expect(page.getByTestId("statement-import")).toBeVisible();
  await expectNoHorizontalOverflow(page, "/validations non pilote");
  await shot(page, info, "validations-non-pilote");

  // fiche qualité : bandeau, critère en conseil, lien vers l'import
  await openSatisfied(page, id);
  await expect(page.getByTestId("not-verified")).toContainText(BANDEAU);
  await expect(page.getByTestId("quality-reconciliation")).toContainText("à surveiller");
  await expect(page.getByTestId("quality-reconciliation")).toContainText("Non vérifié sur relevés");
  await expectNoHorizontalOverflow(page, "/qualite non pilote");
  await shot(page, info, "qualite-non-pilote");
  await page.getByTestId("not-verified-link").click();
  await expect(page).toHaveURL(new RegExp(`/logements/${id}/validations#releves-import$`));
  await expect(page.getByTestId("statement-import")).toBeVisible();

  // hub : seul le point des planchers est compté
  await page.goto(`/logements/${id}?tab=hub-donnees`);
  await expect(page.getByTestId("hub-card-validations")).toContainText("1 sur 1 validées");

  // activation possible malgré l'absence de relevé, et le bandeau ne dit rien de faux une fois actif
  await openSatisfied(page, id);
  await page.getByRole("button", { name: "Activer le logement" }).click();
  await expect(page.getByText("Ce logement est actif.")).toBeVisible();
  expect((await quality(page, id)).status).toBe("ACTIVE");
  // une fois actif, le logement n'est toujours pas rapproché : le bandeau reste, et son texte (aucun rapprochement) reste vrai
  await page.goto(`/logements/${id}/validations`);
  await expect(page.getByTestId("not-verified-text")).toContainText("ne sont pas rapprochées de vos relevés");
  expect(errors, "erreurs console ou page").toEqual([]);
});

test("Logement non pilote avec un doublon « Direct » : alerte dans le bandeau, détail, activation toujours possible", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Logement et réservations écrits en base : DATABASE_URL requis.");
  const errors = watch(page);
  const id = await observed(page, info, "doublon", true);
  await refreshCalendar(id);
  const q = await quality(page, id);
  expect(q).toMatchObject({ canActivate: true, blockers: [] });
  expect(q.warnings).toEqual(expect.arrayContaining(["directOverlap", "doubleNights", "reconciliation"]));

  await page.goto(`/logements/${id}/validations`);
  await expect(page.getByTestId("not-verified")).toContainText(BANDEAU);
  await expect(page.getByTestId("not-verified-directOverlap")).toContainText("Fiches « Direct » sans doublon d'une plateforme");
  await expect(page.getByTestId("not-verified-doubleNights")).toContainText("nuits vendues plusieurs fois");
  await expect(page.getByTestId("not-verified-zeroAmount")).toHaveCount(0);
  await expectNoHorizontalOverflow(page, "/validations doublon");
  await shot(page, info, "validations-doublon");

  await openSatisfied(page, id);
  await expect(page.getByTestId("not-verified-directOverlap")).toBeVisible();
  await expect(page.getByTestId("quality-directOverlap-lines")).toContainText("réf. D-1");
  await expect(page.getByTestId("quality-directOverlap-lines")).toContainText("réf. B-1");
  await expect(page.getByTestId("quality-status")).toContainText("checklist satisfaite");
  await expectNoHorizontalOverflow(page, "/qualite doublon");
  await shot(page, info, "qualite-doublon");

  await page.getByRole("button", { name: "Activer le logement" }).click();
  await expect(page.getByText("Ce logement est actif.")).toBeVisible();
  expect(errors, "erreurs console ou page").toEqual([]);
});
