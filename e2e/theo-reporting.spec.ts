import { expect, test } from "@playwright/test";
import pg from "pg";
import { deplierDossier, withApprovedManualDossier } from "./helpers/dossier";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { waitReportDraft } from "./helpers/rapports";
import { hasDatabase } from "./helpers/roles";
import { VERSION_COMPLETE } from "./helpers/view";

// Théo (reporting) rédigé par un modèle : brouillon du bilan mensuel (faux serveur de modèle de la CI) et lecture d'une mesure sur le dossier.
// Trois largeurs, sans débordement. Les trois projets tournent en parallèle sur le même compte : chacun travaille sur son propre mois.
test.skip(!hasDatabase(), "DATABASE_URL absent : espace de test non modifiable sur cet environnement");
test.describe.configure({ mode: "default" });

const monthValue = (offset: number) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - offset); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
const monthLabel = () => new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${monthValue(slot())}-01T00:00:00Z`));
const slot = () => ({ bureau: 13, "mobile-390": 14, "mobile-360": 15 } as Record<string, number>)[test.info().project.name] ?? 16;
async function clean() {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    await c.query("set session_replication_role = replica");
    await c.query("delete from monthly_reports where month = $1 and tenant_id = (select tenant_id from users where email = $2)", [monthValue(slot()), process.env.E2E_EMAIL]);
  } finally { await c.end(); }
}

test.describe("bilan mensuel", () => {
  test.use(VERSION_COMPLETE);
  test.beforeEach(clean);
  test.afterEach(clean);

  test("le brouillon est rédigé par Théo, relu par les mêmes contrôles, et la provenance est dite", async ({ page }) => {
    await page.goto("/rapports");
    await page.getByLabel("Mois à rapporter").selectOption(monthValue(slot()));
    await page.getByRole("button", { name: "Préparer ou actualiser le rapport" }).click();
    await waitReportDraft(page, monthValue(slot()));
    await page.locator(`[data-testid="rapport-ligne"][data-status="DRAFT"]`).filter({ hasText: monthLabel() }).first().getByRole("link").click();
    await expect(page.getByTestId("rapport-etat")).toContainText("Brouillon");
    // la provenance : modèle (clé factice du compte de démo + faux serveur de modèle) ; sinon le brouillon par règles le dit aussi
    const prov = page.getByTestId("rapport-redaction");
    await expect(prov).toBeVisible();
    await expect(prov).toContainText("a rédigé ce brouillon à partir des chiffres certifiés");
    const text = await page.getByLabel("Texte du rapport").inputValue();
    // les mentions d'inconnue sont conservées, aucun nombre inventé : le texte passe l'enregistrement tel quel
    expect(text).toContain("Contribution non calculée");
    expect(text).toContain("Écart à l'objectif inconnu");
    await page.getByRole("button", { name: "Enregistrer le texte" }).click();
    await expect(page.getByText("Texte enregistré.")).toBeVisible();
    await expectNoHorizontalOverflow(page, "brouillon rédigé par Théo");
    await prov.scrollIntoViewIfNeeded();
    const box = await prov.boundingBox();
    expect(box, "la mention de provenance doit tenir dans l'écran").not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  });
});

async function closeWith(code: string, measurement: Record<string, unknown>) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const { rows } = await c.query(`select a.id from revenue_actions a join opportunities o on o.id = a.opportunity_id where o.code = $1`, [code]);
    expect(rows, `action du dossier de test ${code}`).toHaveLength(1);
    const id = rows[0].id as string;
    for (const st of ["EXECUTING", "EXECUTED", "VERIFIED", "MEASURING", "CLOSED"]) await c.query(`update revenue_actions set status = $1 where id = $2`, [st, id]);
    await c.query(`update revenue_actions set measurement = $1::jsonb, executed_at = now(), verified_at = now(), measure_due_at = current_date where id = $2`, [JSON.stringify(measurement), id]);
  } finally { await c.end(); }
}
const NO_CAUSE = "Sans période témoin, ce résultat décrit ce qui s'est passé après l'action ; il ne prouve pas qu'elle en soit la cause.";
const READING = "Le résultat classé est « positif » : il décrit ce qui s'est passé après l'action, sans période témoin, et ne prouve pas que l'action en soit la cause. Lecture de test de Théo.";
const base = { outcome: "POSITIVE", reasons: [], incrementalCents: null, confidence: "faible", measuredAt: new Date().toISOString(), observed: "Observation de test.", interpretation: `Le rythme de réservation s'est accéléré après l'action. ${NO_CAUSE}` };

test("Dossier : la lecture de Théo s'ajoute à l'interprétation par règles, sans la remplacer ni changer le résultat", async ({ page }) => {
  await withApprovedManualDossier(async (code) => {
    await closeWith(code, { ...base, reading: { text: READING, model: "claude-haiku-5-5", promptVersion: "2026-12-v1" } });
    await page.goto(`/dossier/${code}`);
    await deplierDossier(page);
    const r = page.getByTestId("resultat-mesure");
    await expect(r).toHaveAttribute("data-outcome", "POSITIVE");
    const lecture = page.getByTestId("lecture-theo");
    await expect(lecture).toBeVisible();
    await expect(lecture).toContainText("Lecture de test de Théo.");
    await expect(lecture).toContainText("Commentaire rédigé par");
    // l'interprétation par règles reste affichée (la référence)
    await expect(page.getByText("Le rythme de réservation s'est accéléré après l'action.").first()).toBeVisible();
    await lecture.scrollIntoViewIfNeeded();
    await expectNoHorizontalOverflow(page, "dossier avec lecture de Théo");
    const box = await lecture.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  });
});

test("Dossier : sans lecture de Théo (pas de clé, panne, sortie refusée), aucun bloc vide n'est affiché", async ({ page }) => {
  await withApprovedManualDossier(async (code) => {
    await closeWith(code, base);
    await page.goto(`/dossier/${code}`);
    await deplierDossier(page);
    await expect(page.getByTestId("resultat-mesure")).toBeVisible();
    await expect(page.getByTestId("lecture-theo")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "dossier sans lecture de Théo");
  });
});

