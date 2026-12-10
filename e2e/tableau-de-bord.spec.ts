import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { VERSION_COMPLETE } from "./helpers/view";
import { useCreated } from "./helpers/properties";

const toRemove = useCreated();

// à toutes les largeurs : le tableau de bord complet ; l'accueil du mode poche a son fichier (poche-accueil-opportunites)
test.use(VERSION_COMPLETE);

// US-080 : tableau de bord du portefeuille. Bureau, 390 et 360 px.
test("Tableau de bord : sections, chiffres cohérents avec la boîte d'opportunités, sans débordement", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/portefeuille");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/situation|Rien à arbitrer/);
  for (const t of ["pf-decider", "pf-actions", "pf-logements", "pf-kpi", "pf-integrations"]) await expect(page.getByTestId(t)).toBeVisible();
  await expectNoHorizontalOverflow(page, "tableau de bord");
  // le total « Situations ouvertes » égale le nombre de cartes de la boîte d'opportunités
  const ouvertes = Number(/(\d+)/.exec(await page.getByTestId("pf-decider").locator("a").first().innerText())?.[1]);
  expect(ouvertes, "la démonstration doit avoir des situations ouvertes").toBeGreaterThan(0);
  await page.goto("/");
  await expect(page.locator("article.sit")).toHaveCount(ouvertes);
  await page.goto("/portefeuille");
  await page.screenshot({ path: test.info().outputPath("tableau-de-bord.png"), fullPage: true });
  await test.info().attach("tableau-de-bord", { path: test.info().outputPath("tableau-de-bord.png"), contentType: "image/png" });
});

test("Chaque tuile « À décider » mène à une liste de même taille que son chiffre (veto, urgent, renforcée)", async ({ page }) => {
  for (const [nom, param] of [["Sous veto", "veto"], ["Séjours urgents", "urgent"], ["Validation renforcée", "renforcee"]] as const) {
    await page.goto("/portefeuille");
    const tuile = page.getByTestId("pf-decider").getByRole("link", { name: new RegExp(nom, "i") });
    const chiffre = Number(/(\d+)/.exec(await tuile.innerText())?.[1]);
    expect(Number.isInteger(chiffre), `chiffre lisible dans la tuile ${nom}`).toBe(true);
    await tuile.click();
    await expect(page).toHaveURL(new RegExp(`/\\?u=${param}`));
    await expect(page.getByTestId("inbox-filtres").getByLabel("Urgence")).toHaveValue(param);
    await expect(page.locator("article.sit"), `liste « ${nom} » = chiffre du tableau de bord`).toHaveCount(chiffre);
  }
});

test("Liens des logements : fiche, situations ouvertes filtrées par logement ; l'occupation est un taux ou « inconnue »", async ({ page }) => {
  await page.goto("/portefeuille");
  const lignes = page.getByTestId("pf-logements").locator("tbody tr");
  expect(await lignes.count(), "au moins un logement dans la démonstration").toBeGreaterThan(0);
  const occ = await page.getByTestId("pf-kpi").innerText();
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(occ);
  if (m) expect(Number(m[1].replace(",", ".")), "occupation : un taux, jamais plus de 100 %").toBeLessThanOrEqual(100);
  else expect(occ).toMatch(/inconnue/i);
  const lien = page.getByTestId("pf-logements").locator('a[href^="/?p="]').first();
  expect(await lien.count(), "au moins un logement avec des situations ouvertes").toBeGreaterThan(0);
  await lien.click();
  await expect(page).toHaveURL(/\/\?p=/);
  await expect(page.getByTestId("inbox-compteur")).toContainText("1 filtre actif");
  await page.goto("/portefeuille");
  await page.getByTestId("pf-logements").locator('a[href^="/logements/"]').first().click();
  await expect(page).toHaveURL(/\/logements\//);
});

test("Navigation : « Tableau de bord » est accessible depuis le menu, et la page reste utilisable au clavier", async ({ page }) => {
  await page.goto("/");
  // bureau : « Tableau de bord » dans la colonne ; mobile : « Accueil » dans la barre basse
  await page.getByRole("link", { name: /^(Tableau de bord|Accueil)$/ }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/portefeuille/);
  await expect(page.getByTestId("pf-integrations")).toContainText("SuperHote");
  await expect(page.getByTestId("pf-integrations")).toContainText("PriceLabs");
  await expectNoHorizontalOverflow(page, "tableau de bord via navigation");
});

/** Montant « 1 234 € » ou « 1 234 € » (espaces insécables) → euros entiers. */
const euros = (t: string) => Number(t.replace(/\u2212/g, "-").replace(/[^\d-]/g, ""));
/** Les trois derniers mois complets, comme la page (fuseau de Paris), formatés comme elle. */
function periodeAttendue() {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date()).split("-").map(Number);
  const f = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `du ${f.format(new Date(Date.UTC(y, m - 4, 1)))} au ${f.format(new Date(Date.UTC(y, m - 1, 0)))}`;
}

test("Revenu net et Net RevPAN : période explicite, valeurs cohérentes avec la colonne par logement, sans débordement", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/portefeuille");
  const kpi = page.getByTestId("pf-kpi");
  const tuile = (nom: RegExp) => kpi.locator(".metric").filter({ has: page.locator(".metric-label", { hasText: nom }) });
  const net = tuile(/^Revenu net/), revpan = tuile(/^Net RevPAN/);
  await expect(net).toBeVisible(); await expect(revpan).toBeVisible();
  // la période couverte est toujours dite, sur chaque tuile et en pied de section
  const periode = periodeAttendue();
  await expect(net).toContainText(periode); await expect(revpan).toContainText(periode);
  await expect(page.locator("#pf-kpi ~ p.foot")).toContainText(periode);
  await expect(net).toContainText("3 derniers mois");
  const valeur = async (t: typeof net) => (await t.locator(".metric-value").innerText()).trim();
  const vNet = await valeur(net), vRev = await valeur(revpan);
  // jamais un zéro trompeur : un montant ou « — » avec son explication
  for (const [v, tuile] of [[vNet, net], [vRev, revpan]] as const) {
    if (v.startsWith("—")) await expect(tuile.locator(".metric-source")).toContainText(/Aucun historique|Aucune nuit vendue|Commission inconnue|Inconnu tant que/);
    else expect(v).toMatch(/^[-\u2212]?[\d\s\u00a0\u202f]+€/); // le net peut être négatif (euro() rend « -1 234 € »)
  }
  const cells = await page.getByTestId("pf-net").allInnerTexts();
  expect(cells.length, "une valeur de revenu net par logement").toBe(await page.getByTestId("pf-logements").locator("tbody tr").count());
  if (vNet.startsWith("—") || vNet.includes("partiel")) {
    test.info().annotations.push({ type: "cohérence sautée", description: `net « ${vNet} » : pas de total complet à recouper avec la colonne par logement (aucune nuit vendue, commission inconnue ou net partiel)` });
  } else {
    // total de la tuile = somme des logements (à l'arrondi à l'euro près : chaque cellule est arrondie)
    const somme = cells.filter((c) => !c.startsWith("—")).reduce((a, c) => a + euros(c), 0);
    expect(Math.abs(euros(vNet) - somme), `tuile ${vNet} vs somme des logements ${somme}`).toBeLessThanOrEqual(cells.length);
    if (!vRev.startsWith("—")) {
      const nuits = Number(/÷\s*(\d+)\s*nuits disponibles/.exec(await revpan.locator(".metric-source").innerText())?.[1]);
      expect(nuits, "nuits disponibles totales affichées").toBeGreaterThan(0);
      // net total ÷ nuits disponibles totales
      expect(Math.abs(euros(vRev) - euros(vNet) / nuits)).toBeLessThanOrEqual(1);
    }
  }
  await expectNoHorizontalOverflow(page, "tableau de bord, revenu net");
  await page.screenshot({ path: test.info().outputPath("tableau-de-bord-revenu-net.png"), fullPage: true });
  await test.info().attach("tableau-de-bord-revenu-net", { path: test.info().outputPath("tableau-de-bord-revenu-net.png"), contentType: "image/png" });
  // le terme du glossaire s'ouvre depuis la tuile
  // (le clic est rejoué tant que la page n'est pas hydratée)
  await expect(async () => {
    await revpan.locator("button.term").click();
    await expect(page.getByRole("dialog")).toContainText(/Net RevPAN/, { timeout: 1500 });
  }).toPass({ timeout: 10_000 });
  expect(errors).toEqual([]);
});

test("Logement sans réservation : « — » avec son explication, jamais 0 €", async ({ page }) => {
  const nom = `Sans historique ${test.info().project.name}-${Date.now().toString(36)}`;
  const res = await page.request.post("/api/v1/properties", { data: { name: nom, city: "Lille", kind: "T2" } });
  expect(res.status(), await res.text()).toBe(201);
  toRemove.property((await res.json()).id as string);
  await page.goto("/portefeuille");
  const ligne = page.getByTestId("pf-logements").locator("tbody tr").filter({ hasText: nom });
  await expect(ligne).toBeVisible();
  const cellule = ligne.getByTestId("pf-net");
  await expect(cellule).toHaveText(/^—/);
  await expect(cellule).not.toContainText("0 €");
  await expect(cellule.getByRole("img", { name: "Revenu net inconnu" })).toBeVisible();
  await expect(cellule.getByTestId("pf-net-why")).toHaveText("Logement en saisie : non observé"); // un logement créé est en saisie : exclu du calcul
  await expect(page.locator("#pf-logements ~ p.section-note, #pf-logements + p.section-note")).toContainText("« — » : inconnu");
  await expectNoHorizontalOverflow(page, "tableau de bord, logement sans historique");
});

// US-124 : les écrans de synthèse ne lisent plus que les réservations des trois derniers mois ; l'occupation et le net restent connus pour les logements qui ont un historique.
test("Liste des logements : occupation et revenu net des trois derniers mois connus, cohérents avec le tableau de bord, sans débordement", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/portefeuille");
  const occPortefeuille = await page.getByTestId("pf-kpi").innerText();
  const m = /(\d+(?:[.,]\d+)?)\s*%/.exec(occPortefeuille);
  expect(m, "la démonstration a un historique : l'occupation du tableau de bord est un taux").not.toBeNull();
  await page.goto("/logements");
  await expect(page.getByRole("heading", { level: 1, name: "Vos logements" })).toBeVisible();
  const cartes = page.locator("a.idhead").filter({ has: page.locator(".gauge-label", { hasText: /^Occupation/ }) });
  expect(await cartes.count(), "au moins un logement observé").toBeGreaterThan(0);
  for (const carte of await cartes.all()) {
    const occ = carte.locator(".amount").filter({ hasText: /^Occupation/ }).locator(".amount-value");
    const taux = Number(/(\d+(?:[.,]\d+)?)\s*%/.exec(await occ.innerText())?.[1].replace(",", "."));
    expect(Number.isFinite(taux) && taux <= 100, "occupation d'un logement avec historique : un taux, jamais « inconnue »").toBe(true);
  }
  await expectNoHorizontalOverflow(page, "liste des logements");
  await page.screenshot({ path: test.info().outputPath("logements-liste.png"), fullPage: true });
  await test.info().attach("logements-liste", { path: test.info().outputPath("logements-liste.png"), contentType: "image/png" });
  expect(errors).toEqual([]);
});
