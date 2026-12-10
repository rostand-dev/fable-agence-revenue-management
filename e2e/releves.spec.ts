import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { superhoteGappedRaw, superhoteRaw } from "../src/test/statements-sample";
import { AIRBNB_TWO_LISTINGS_REFUND, airbnbFile, bookingFile, csvFile, insertSourceReservations } from "./helpers/statements";
import { annonce, couper, focusPlace } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";
import { attendreTache, instantBase } from "./helpers/taches";

// US-054 (2/2) : import des relevés, choix de l'annonce, écarts, remboursement confirmé, attestation calculée. Bureau, 390 et 360 px.
const toRemove = useCreated();
const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function property(page: Page, info: TestInfo, source?: Parameters<typeof insertSourceReservations>[2]): Promise<string> {
  const res = await page.request.post("/api/v1/properties", { data: { name: `Relevés ${uid(info)}`, city: "Lille", kind: "T2", bedrooms: 2 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query("update properties set status = 'SHADOW', reconciliation_required = true, onboarding = $2::jsonb where id = $1", [id, JSON.stringify({ step: "verification", completedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() })]);
    await insertSourceReservations(c, id, source);
  } finally { await c.end(); }
  return id;
}

/** Importe un relevé et attend la fin de l'import en base (sa notification peut être reçue par un autre test sur le même compte), puis relit l'écran. */
async function importer(page: Page, propertyId: string, cliquer: () => Promise<void>) {
  const depuis = await instantBase();
  await cliquer();
  await attendreTache("STATEMENT_IMPORT", depuis, { propertyId });
  await page.reload();
}

test.describe("version complète", () => {
  test.use(VERSION_COMPLETE); // écran réservé à l'ordinateur : testé en version complète à toutes les largeurs

  test("Relevés : import, choix de l'annonce, écart, remboursement confirmé puis rapprochement attesté", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Réservations de la source enregistrées en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const id = await property(page, info);
    await page.goto(`/logements/${id}/validations`);
    const state = page.getByTestId("validation-reconciliation"), form = page.getByTestId("statement-import"), preview = page.getByTestId("statement-preview");
    const file = form.getByLabel("Fichier CSV du relevé"), send = form.getByRole("button", { name: "Importer le relevé" });
    await expect(state).toContainText("non fait");
    await expect(page.getByRole("button", { name: "Enregistrer le rapprochement" })).toHaveCount(0); // plus de saisie manuelle
    await expectNoHorizontalOverflow(page, "/validations avant import");

    // fichier trop volumineux : refusé dès le choix, le champ est vidé et la page reste utilisable
    await file.setInputFiles(csvFile("gros.csv", "x".repeat(1_500_000)));
    await expect(preview).toContainText("Fichier trop volumineux");
    await send.click();
    await expect(form).toBeVisible();
    await expect(file).toHaveValue("");
    await expectNoHorizontalOverflow(page, "/validations fichier trop gros");

    // fichier non reconnu : annoncé dès le choix, refusé par le serveur
    await file.setInputFiles(csvFile("autre.csv", "a,b\n1,2\n"));
    await expect(preview).toContainText("Relevé non reconnu");
    await send.click();
    await expect(form.getByRole("alert")).toContainText("Relevé non reconnu");

    // deux annonces : il faut cocher celle du logement
    await file.setInputFiles(airbnbFile(AIRBNB_TWO_LISTINGS_REFUND));
    await expect(preview).toContainText("Airbnb : 13 réservations dans le fichier.");
    await expect(page.getByTestId("statement-listings").getByRole("checkbox")).toHaveCount(2);
    await expectNoHorizontalOverflow(page, "/validations choix d'annonce");
    await send.click();
    await expect(form.getByRole("alert")).toContainText("cochez celle de ce logement");
    await file.setInputFiles(airbnbFile(AIRBNB_TWO_LISTINGS_REFUND));
    await page.getByRole("checkbox", { name: /Studio fictif/ }).check();
    const depuis = await instantBase();
    await send.click();
    // fin de l'import attendue en base (la notification peut être reçue par un autre test sur le même compte), puis écran relu
    expect(await attendreTache("STATEMENT_IMPORT", depuis, { propertyId: id })).toContain("Relevé Airbnb importé : 10 réservations lues.");
    await page.reload();
    await expect(page.getByTestId("statement-listings")).toHaveCount(0); // formulaire remis à zéro
    await expect(page.getByTestId("statement-AIRBNB")).toContainText("10 réservations lues");
    await expect(page.getByTestId("statement-ignored")).toContainText("réservations d'autres annonces (3)");

    // écart sur la réservation remboursée
    await expect(state).toContainText("insuffisant");
    const gap = page.locator('[data-testid="statement-line"][data-reference="HMTEST0001"]');
    await expect(gap).toHaveAttribute("data-status", "GAP");
    await expect(gap).toContainText("254,78 €"); await expect(gap).toContainText("125,78 €"); await expect(gap).toContainText("+129,00 €");
    await expectNoHorizontalOverflow(page, "/validations écart");

    // Booking.com : non comparable tant que l'encaissement n'est pas déclaré
    await file.setInputFiles(bookingFile());
    await expect(preview).toContainText("Booking.com : 12 réservations");
    await importer(page, id, () => send.click());
    await expect(page.getByTestId("statement-BOOKING")).toContainText("12 réservations lues");
    await expect(page.getByTestId("statement-summary")).toContainText("12 non comparables");
    const booking = page.getByTestId("booking-collection");
    await booking.getByLabel("Booking.com me verse (virement ou carte virtuelle)").check();
    await booking.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
    await expect(page.getByTestId("statement-summary")).toContainText("0 non comparable");
    await expect(page.getByTestId("statement-summary")).toContainText("1 en écart");

    // remboursement confirmé : déduit, écart levé, rapprochement attesté
    await expect(gap.getByTestId("refund-offer")).toHaveAttribute("data-mismatch", "false");
    await gap.getByRole("button", { name: "Confirmer le remboursement de 129,00 €" }).click();
    await expect(annonce(page, "Remboursement enregistré et déduit du revenu.")).toBeVisible();
    await focusPlace(page);
    await expect(state).toContainText("attesté");
    await expect(state).toContainText("réservations rapprochées");
    await expect(page.getByTestId("refunds")).toContainText("129,00 €");
    await expect(page.getByTestId("refunds")).toContainText("Déduit du revenu.");
    await expect(page.getByTestId("statement-summary")).toContainText("0 en écart");

    // détails repliés : conformes et hors échantillon, avec leur motif et leur somme
    await page.getByTestId("statement-fine").locator("summary").click();
    await expect(page.getByTestId("statement-fine").getByTestId("refund-applied")).toContainText("129,00 € déduits");
    // réservation avec réduction payée par Airbnb : absente du relevé, réintégrée à la lecture SuperHote, donc conforme
    const discounted = page.getByTestId("statement-fine").locator('[data-testid="statement-line"][data-reference="HMTEST0002"]');
    await expect(discounted).toHaveAttribute("data-status", "OK");
    await expect(discounted).toContainText("370,37 €");
    await page.getByTestId("statement-excluded").locator("summary").click();
    await expect(page.getByTestId("excluded-ANNULEE")).toContainText("31,00 €");
    await expectNoHorizontalOverflow(page, "/validations détails dépliés");
    await page.reload();
    await expect(state).toContainText("attesté");
    await page.goto(`/logements/${id}/qualite`);
    await expect(page.getByTestId("quality-reconciliation")).toHaveAttribute("data-ok", "true");

    // retraits : le remboursement puis le relevé
    await page.goto(`/logements/${id}/validations`);
    await page.getByRole("button", { name: "Retirer ce remboursement" }).click();
    await expect(page.getByTestId("refunds")).toHaveCount(0);
    await expect(state).toContainText("insuffisant");
    const removal = page.getByTestId("remove-AIRBNB");
    await expect(removal.getByRole("button", { name: "Confirmer le retrait" })).toBeHidden(); // retrait en deux temps
    await removal.locator("summary").click();
    await expectNoHorizontalOverflow(page, "/validations confirmation de retrait");
    await removal.getByRole("button", { name: "Confirmer le retrait" }).click();
    await expect(page.getByTestId("statement-AIRBNB")).toHaveCount(0);
    await expect(annonce(page, "Relevé retiré.")).toBeVisible();
    await expect(page.getByTestId("statement-missing")).toContainText("Aucun relevé Airbnb importé");
    await expect(state).toContainText("insuffisant");
    await expectNoHorizontalOverflow(page, "/validations après retraits");
    expect(errors).toEqual([]);
  });

  test("Relevés : connexion perdue, « Réessayer » enregistre le choix fait et non l'ancien", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Logement mis en observation en base : DATABASE_URL requis.");
    const id = await property(page, info);
    await page.goto(`/logements/${id}/validations`);
    const booking = page.getByTestId("booking-collection"), bouton = booking.getByRole("button", { name: "Enregistrer l'encaissement" });
    const choix = booking.getByLabel("Booking.com me verse (virement ou carte virtuelle)");
    await expect.poll(() => bouton.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))), { message: "page prête" }).toBe(true);
    const reseau = await couper(page);
    await choix.check();
    await bouton.click();
    const toast = annonce(page, "Connexion perdue");
    await expect(toast).toBeVisible();
    await expect(choix, "le choix reste affiché").toBeChecked();
    reseau.retablir();
    await toast.getByRole("button", { name: "Réessayer" }).click();
    await expect(annonce(page, "Mode d'encaissement enregistré.")).toBeVisible();
    await expect(choix).toBeChecked();
    await page.reload();
    await expect(choix, "c'est bien le choix fait qui est enregistré").toBeChecked();
  });

  test("Relevés : taxe de séjour absente et réservation à 0 € confirmées d'après le relevé, puis retirées", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Réservations de la source enregistrées en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const id = await property(page, info, superhoteGappedRaw());
    await page.goto(`/logements/${id}/validations`);
    const state = page.getByTestId("validation-reconciliation"), form = page.getByTestId("statement-import"), summary = page.getByTestId("statement-summary");
    const booking = page.getByTestId("booking-collection");
    await booking.getByLabel("Booking.com me verse (virement ou carte virtuelle)").check();
    await booking.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
    for (const [f, ref] of [[airbnbFile(), "AIRBNB"], [bookingFile(), "BOOKING"]] as const) {
      await form.getByLabel("Fichier CSV du relevé").setInputFiles(f);
      await importer(page, id, () => form.getByRole("button", { name: "Importer le relevé" }).click());
      await expect(page.getByTestId(`statement-${ref}`)).toContainText("réservations lues");
    }
    await expect(summary).toContainText("2 en écart. 1 non comparable");
    const row = (ref: string) => page.locator(`[data-testid="statement-line"][data-reference="${ref}"]`);

    // taxe de séjour : la case est obligatoire
    const tax = row("9000000004").getByTestId("tax-offer");
    await expect(tax).toContainText("53,10 €");
    await expect(tax).toContainText("le revenu ne change pas");
    await expectNoHorizontalOverflow(page, "/validations offres");
    await tax.getByRole("button", { name: "Confirmer la taxe de 53,10 €" }).click();
    await expect(page.getByTestId("confirmation")).toHaveCount(0);
    await tax.getByRole("checkbox").check();
    await tax.getByRole("button", { name: "Confirmer la taxe de 53,10 €" }).click();
    await expect(annonce(page, "Taxe de séjour confirmée")).toBeVisible();
    await focusPlace(page);
    const second = row("9000000008").getByTestId("tax-offer");
    await second.getByRole("checkbox").check();
    await second.getByRole("button", { name: "Confirmer la taxe de 49,68 €" }).click();
    await expect(summary).toContainText("0 en écart. 1 non comparable");

    // réservation à 0 € : la taxe se saisit, un montant impossible est refusé près du formulaire
    const zero = row("9000000012").getByTestId("amounts-offer");
    await expect(zero).toContainText("433,82 €"); await expect(zero).toContainText("67,66 €"); await expect(zero).toContainText("5,57 €");
    const field = zero.getByLabel("Taxe de séjour comprise dans ce montant (en euros)");
    await field.fill("trente");
    await zero.getByRole("checkbox").check();
    await zero.getByRole("button", { name: "Reprendre les montants du relevé" }).click();
    await expect(zero.getByRole("alert")).toContainText("Saisissez la taxe de séjour en euros");
    await expectNoHorizontalOverflow(page, "/validations saisie refusée");
    await field.fill("35,82");
    await zero.getByRole("checkbox").check();
    await zero.getByRole("button", { name: "Reprendre les montants du relevé" }).click();
    await expect(annonce(page, "Montants repris du relevé")).toBeVisible();
    await expect(summary).toContainText("23 réservations comparées : 23 conformes, 0 en écart. 0 non comparable, 2 hors échantillon.");
    await expect(state).toContainText("attesté");
    await expect(page.getByTestId("confirmation")).toHaveCount(3);
    await expect(page.getByTestId("confirmations")).toContainText("398,00 €");
    await page.getByTestId("statement-excluded").locator("summary").click();
    await expect(page.getByTestId("excluded-MONTANTS_REPRIS")).toContainText("9000000012");
    await page.getByTestId("statement-fine").locator("summary").click();
    await expect(row("9000000004")).toContainText("confirmée d'après le relevé");
    await expectNoHorizontalOverflow(page, "/validations confirmations");
    await page.reload();
    await expect(state).toContainText("attesté");

    // retraits
    await page.getByTestId("confirmation").filter({ hasText: "9000000012" }).getByRole("button", { name: "Retirer cette confirmation" }).click();
    await expect(annonce(page, "Confirmation retirée.")).toBeVisible();
    await expect(page.getByTestId("confirmation")).toHaveCount(2);
    await expect(row("9000000012").getByTestId("amounts-offer")).toBeVisible();
    await expect(state).toContainText("insuffisant");
    const removal = page.getByTestId("remove-BOOKING");
    await removal.locator("summary").click();
    await expect(removal).toContainText("les confirmations tirées de ce relevé sont retirées");
    await removal.getByRole("button", { name: "Confirmer le retrait" }).click();
    await expect(page.getByTestId("confirmations")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("Relevés : séjour absent de la source ajouté d'après le relevé, puis retiré", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Réservations de la source enregistrées en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const id = await property(page, info, superhoteRaw().filter((r) => r.external_id !== "9000000012"));
    await page.goto(`/logements/${id}/validations`);
    const state = page.getByTestId("validation-reconciliation"), form = page.getByTestId("statement-import"), summary = page.getByTestId("statement-summary");
    const booking = page.getByTestId("booking-collection");
    await booking.getByLabel("Booking.com me verse (virement ou carte virtuelle)").check();
    await booking.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
    for (const [f, ref] of [[airbnbFile(), "AIRBNB"], [bookingFile(), "BOOKING"]] as const) {
      await form.getByLabel("Fichier CSV du relevé").setInputFiles(f);
      await importer(page, id, () => form.getByRole("button", { name: "Importer le relevé" }).click());
      await expect(page.getByTestId(`statement-${ref}`)).toContainText("réservations lues");
    }
    await expect(summary).toContainText("0 en écart. 1 non comparable");
    const row = page.locator('[data-testid="statement-line"][data-reference="9000000012"]');
    await expect(row).toContainText("absente de NuitSignal");
    const offer = row.getByTestId("add-offer");
    await expect(offer).toContainText("ne transmet pas ce séjour"); await expect(offer).toContainText("433,82 €"); await expect(offer).toContainText("s'efface dès que la source");
    const field = offer.getByLabel("Taxe de séjour comprise dans ce montant (en euros)");
    // la case est obligatoire
    await field.fill("35,82");
    await offer.getByRole("button", { name: "Ajouter la réservation" }).click();
    await expect(page.getByTestId("confirmation")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "/validations ajout proposé");
    await offer.getByRole("checkbox").check();
    await offer.getByRole("button", { name: "Ajouter la réservation" }).click();
    await expect(annonce(page, "Réservation ajoutée d'après le relevé")).toBeVisible();
    await focusPlace(page);
    await expect(summary).toContainText("23 réservations comparées : 23 conformes, 0 en écart. 0 non comparable, 2 hors échantillon.");
    await expect(state).toContainText("attesté");
    const confirmation = page.getByTestId("confirmation");
    await expect(confirmation).toContainText("Réservation ajoutée d'après le relevé"); await expect(confirmation).toContainText("398,00 €");
    await expect(confirmation).toHaveAttribute("data-effect", "APPLIED");
    await expectNoHorizontalOverflow(page, "/validations ajout confirmé");
    await page.reload();
    await expect(state).toContainText("attesté");
    await confirmation.getByRole("button", { name: "Retirer cette confirmation" }).click();
    await expect(annonce(page, "Confirmation retirée.")).toBeVisible();
    await expect(confirmation).toHaveCount(0);
    await expect(offer).toBeVisible();
    await expect(state).toContainText("insuffisant");
    expect(errors).toEqual([]);
  });
});

test.describe("fiche saisie à la main chez la source", () => {
  test.use(VERSION_COMPLETE);

  test("Relevés : ajout impossible expliqué, puis fiche « Direct » remplacée par la ligne du relevé et rendue au retrait", async ({ page }, info) => {
    test.skip(!process.env.DATABASE_URL, "Réservations de la source enregistrées en base : DATABASE_URL requis.");
    const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
    const raw = superhoteRaw(), real = raw.find((r) => r.external_id === "9000000012")!;
    // le séjour recréé à la main, en « Direct », sans détail de prix
    const copy = { ...real, id: "3201", external_id: "SH3201", platform_name: "Direct", total_price: 400, host_payout: 400, price_details: [], host_fees: [] };
    // une seconde saisie qui chevauche : rien ne peut alors être remplacé
    const second = { ...copy, id: "3202", external_id: "SH3202", checkin: "2026-06-26", checkout: "2026-06-28" };
    const blockedId = await property(page, info, [...raw.filter((r) => r !== real), copy, second]);
    const importBoth = async () => {
      const form = page.getByTestId("statement-import"), booking = page.getByTestId("booking-collection");
      await booking.getByLabel("Booking.com me verse (virement ou carte virtuelle)").check();
      await booking.getByRole("button", { name: "Enregistrer l'encaissement" }).click();
      for (const [f, ref] of [[airbnbFile(), "AIRBNB"], [bookingFile(), "BOOKING"]] as const) {
        await form.getByLabel("Fichier CSV du relevé").setInputFiles(f);
        await form.getByRole("button", { name: "Importer le relevé" }).click();
        await expect(page.getByTestId(`statement-${ref}`)).toContainText("réservations lues");
      }
    };
    const row = page.locator('[data-testid="statement-line"][data-reference="9000000012"]');
    await page.goto(`/logements/${blockedId}/validations`);
    await importBoth();
    const blocked = row.getByTestId("add-blocked");
    await expect(blocked).toContainText("Ajout impossible");
    for (const text of ["SuperHote n° 3201", "SuperHote n° 3202", "Direct", "400,00 €", "confirmée"]) await expect(blocked).toContainText(text);
    await expect(row.getByTestId("add-offer")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "/validations ajout impossible");
    await info.attach("ajout-impossible", { body: await row.screenshot(), contentType: "image/png" });

    const id = await property(page, info, [...raw.filter((r) => r !== real), copy]);
    await page.goto(`/logements/${id}/validations`);
    await importBoth();
    const offer = row.getByTestId("add-offer"), state = page.getByTestId("validation-reconciliation");
    await expect(offer.getByTestId("replace-warning")).toContainText("SuperHote n° 3201"); await expect(offer).toContainText("400,00 €");
    await offer.getByLabel("Taxe de séjour comprise dans ce montant (en euros)").fill("35,82");
    const submit = offer.getByRole("button", { name: "Remplacer la fiche et ajouter" });
    // les deux cases sont obligatoires
    await offer.getByRole("checkbox").first().check();
    await submit.click();
    await expect(page.getByTestId("confirmation")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "/validations remplacement proposé");
    await info.attach("remplacement-propose", { body: await row.screenshot(), contentType: "image/png" });
    await offer.getByRole("checkbox").nth(1).check();
    await submit.click();
    await expect(annonce(page, "à la place de la fiche « Direct »")).toBeVisible();
    await focusPlace(page);
    await expect(state).toContainText("attesté");
    const confirmation = page.getByTestId("confirmation");
    await expect(confirmation.getByTestId("confirmation-replaced")).toContainText("elle est hors des calculs");
    await expect(confirmation).toContainText("398,00 €");
    await expectNoHorizontalOverflow(page, "/validations remplacement confirmé");
    await info.attach("remplacement-confirme", { body: await confirmation.screenshot(), contentType: "image/png" });
    await page.reload();
    await expect(state).toContainText("attesté");
    await confirmation.getByRole("button", { name: "Retirer cette confirmation" }).click();
    await expect(annonce(page, "Confirmation retirée.")).toBeVisible();
    await expect(offer.getByTestId("replace-warning")).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("mode poche", () => {
  test("Relevés : réservés à l'ordinateur sur téléphone, accessibles sans débordement par « Afficher quand même »", async ({ page }, info) => {
    test.skip(!info.project.name.startsWith("mobile"), "Le mode poche ne concerne que les téléphones.");
    test.skip(!process.env.DATABASE_URL, "Logement mis en observation en base : DATABASE_URL requis.");
    const id = await property(page, info);
    await page.goto(`/logements/${id}`);
    await expect(page.locator(`a[href*="/logements/${id}/validations"]`)).toHaveCount(0); // rien n'est ajouté au mode allégé
    await page.goto(`/logements/${id}/validations`);
    const notice = page.getByTestId("ecran-ordinateur");
    await expect(notice).toBeVisible();
    await expect(page.getByTestId("statement-import")).toBeHidden();
    await expectNoHorizontalOverflow(page, "/validations en poche");
    await notice.getByRole("link", { name: "Afficher quand même" }).click();
    await expect(page.getByTestId("statement-import")).toBeVisible();
    await page.getByLabel("Fichier CSV du relevé").setInputFiles(airbnbFile());
    await expect(page.getByTestId("statement-preview")).toContainText("Airbnb : 13 réservations");
    await expectNoHorizontalOverflow(page, "/validations affiché sur téléphone");
  });
});
