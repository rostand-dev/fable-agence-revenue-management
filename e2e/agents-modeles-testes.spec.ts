import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { annonce } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";

// écrans réservés à l'ordinateur : testés en version complète à toutes les largeurs (bureau, 390 et 360 px)
test.use(VERSION_COMPLETE);

// Listes de choix de modèle des agents : seuls les modèles TESTÉS (qualifiés) sont proposés, avec un badge « qualifié » ;
// un choix enregistré sur un modèle non testé repasse l'agent en automatique.
// Le test écrit dans l'état partagé du modèle Sonnet (prix, cycle de vie, qualifications) : un verrou de base de données sérialise les trois formats d'écran.
const LOCK = 7420017;
const SONNET = "claude-sonnet-5-5";
// Hypothèses : le compte de démo a une clé Anthropic (DEMO_ACCOUNT_LLM_KEY, faux serveur de modèle dont la liste contient Sonnet) et joue l'exploitant (LLM_ADMIN_EMAILS).
const MARK = "e2e-agents-testes";

const capture = async (page: Page, nom: string) => {
  await page.screenshot({ path: test.info().outputPath(`${nom}.png`), fullPage: true });
  await test.info().attach(nom, { path: test.info().outputPath(`${nom}.png`), contentType: "image/png" });
};
/** Toutes les options (hors « Automatique ») d'une liste portent le badge « qualifié ». */
async function expectOnlyQualified(page: Page, selector: string) {
  const labels = await page.locator(`${selector} option`).allTextContents();
  expect(labels[0]).toContain("Automatique");
  for (const l of labels.slice(1)) expect(l, `option non qualifiée dans ${selector}`).toMatch(/^✓ /);
}
const optionValues = (page: Page, selector: string) => page.locator(`${selector} option`).evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value).filter(Boolean));

test("Agents : seuls les modèles testés sont proposés (badge qualifié), un choix non testé repasse en automatique", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim(), "base locale seulement : le test écrit l'état des modèles");
  test.setTimeout(240_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const priceId = `price_${MARK}_${test.info().project.name}`;
  let created = false, lifecycle: string | null = null, locked = false, seeded = false;
  const tenantId = (await db.query<{ tenant_id: string }>("select tenant_id from users where email = $1", [process.env.E2E_EMAIL])).rows[0].tenant_id;
  const qualify = (task: string) => db.query("insert into llm_qualifications (model_id, task, status, bench_score, bench_cases, evaluated_by) values ($1,$2,'QUALIFIED',0.97,8,$3) on conflict (model_id, task) do nothing", [SONNET, task, MARK]);
  try {
    await db.query("select pg_advisory_lock($1)", [LOCK]); locked = true;
    // état déjà qualifié par ailleurs : le test ne touche jamais à des qualifications qui ne sont pas les siennes
    const pre = (await db.query("select count(*)::int as n from llm_qualifications where model_id = $1", [SONNET])).rows[0].n as number;
    test.skip(pre > 0, "Sonnet a déjà des qualifications sur cette base : le test ne les écrase pas");
    const had = await db.query<{ lifecycle: string }>("select lifecycle from llm_models where model_id = $1", [SONNET]);
    created = had.rowCount === 0; lifecycle = had.rows[0]?.lifecycle ?? null;
    if (created) await db.query("insert into llm_models (model_id, provider, label, tier, lifecycle) values ($1,'anthropic','Claude Sonnet 5.5','premium','ACTIVE')", [SONNET]);
    else await db.query("update llm_models set lifecycle = 'ACTIVE' where model_id = $1", [SONNET]);
    seeded = true;

    // 1. avant tout test : aucune option non qualifiée, et Sonnet n'est pas proposé tant qu'il n'est pas testé
    await page.goto("/modeles/agents");
    await expect(page.locator("select#model-direction")).toBeVisible();
    for (const a of ["direction", "marche", "pricing", "distribution", "annonce", "audit", "reporting", "onboarding"]) await expectOnlyQualified(page, `select#model-${a}`);
    expect(await optionValues(page, "select#model-direction")).not.toContain(SONNET);
    expect(await optionValues(page, "select#model-audit")).not.toContain(SONNET);
    // aucun modèle testé pour Victor : le message l'explique et renvoie au Catalogue
    if ((await optionValues(page, "select#model-audit")).length === 0) {
      await expect(page.getByTestId("model-audit-aide")).toContainText("Aucun modèle testé");
      await expect(page.getByTestId("model-audit-aide").getByRole("link", { name: "Catalogue" })).toBeVisible();
    }
    await expectNoHorizontalOverflow(page, "agents : aucun modèle testé");
    await capture(page, "agents-aucun-modele-teste");

    // 2. prix de Sonnet validé par l'exploitant (écran Catalogue), puis modèle qualifié pour la tâche de Lina et la conversation
    await db.query("delete from llm_price_snapshots where id = $1", [priceId]);
    await db.query("insert into llm_price_snapshots (id, model_id, input_usd_per_mtok, output_usd_per_mtok, source, status) values ($1,$2,3,15,'e2e','PENDING')", [priceId, SONNET]);
    await page.goto("/modeles/catalogue");
    await page.getByTestId(`model-${SONNET}`).getByRole("button", { name: "Valider le nouveau prix" }).click();
    await expect(page.getByTestId("prix-decide")).toContainText("validé");
    await qualify("direction.explain_action");

    // 3. Lina et les agents sans tâche propre reçoivent Sonnet, avec badge ; Victor (audit) et Théo (deux tâches) non
    await page.goto("/modeles/agents");
    for (const a of ["direction", "onboarding", "annonce"]) expect(await optionValues(page, `select#model-${a}`)).toContain(SONNET);
    expect(await optionValues(page, "select#model-marche")).not.toContain(SONNET);
    expect(await optionValues(page, "select#model-audit")).not.toContain(SONNET);
    expect(await optionValues(page, "select#model-reporting")).not.toContain(SONNET);
    await expect(page.locator("select#model-direction option", { hasText: "Claude Sonnet 5.5" })).toHaveText("✓ Anthropic · Claude Sonnet 5.5");
    for (const a of ["direction", "marche", "audit", "reporting"]) await expectOnlyQualified(page, `select#model-${a}`);
    await expectNoHorizontalOverflow(page, "agents : un modèle testé");
    await capture(page, "agents-modele-teste");

    // 4. choix d'un modèle testé depuis la fiche de l'agent : enregistré, relu, badge « Qualifié »
    await page.goto("/equipe/direction");
    await page.locator("select#agent-model").selectOption(SONNET);
    await page.getByRole("button", { name: "Enregistrer le modèle" }).click();
    await expect(annonce(page, "Modèle enregistré")).toBeVisible();
    await page.reload();
    await expect(page.locator("select#agent-model")).toHaveValue(SONNET);
    await expect(page.getByTestId("agent-model-aide")).toContainText("Qualifié");
    await expectNoHorizontalOverflow(page, "fiche agent : modèle testé choisi");
    await capture(page, "fiche-modele-teste");

    // 5. Victor : testé pour l'audit premium, il reçoit à son tour Sonnet
    await qualify("audit.independent_review");
    await page.goto("/modeles/agents");
    expect(await optionValues(page, "select#model-audit")).toContain(SONNET);

    // 6. le modèle choisi n'est plus testé (suspendu en production) : l'agent repasse en automatique, avec une explication
    await db.query("update llm_qualifications set status = 'SUSPENDED' where model_id = $1 and evaluated_by = $2", [SONNET, MARK]);
    await page.goto("/equipe/direction");
    await expect(page.locator("select#agent-model")).toHaveValue("");
    await expect(page.getByTestId("agent-model-repli")).toContainText(`« ${SONNET} » n'est plus testé`);
    await expect(page.getByTestId("agent-model-aide")).not.toContainText("Qualifié");
    await expectNoHorizontalOverflow(page, "fiche agent : choix non testé");
    await capture(page, "fiche-choix-non-teste");
    await page.goto("/modeles/agents");
    await expect(page.locator("select#model-direction")).toHaveValue("");
    await expect(page.getByTestId("model-direction-repli")).toBeVisible();
    await expectNoHorizontalOverflow(page, "agents : choix non testé");

    // 7. enregistrer sans toucher aux listes retire le choix non testé
    await page.getByRole("button", { name: "Enregistrer les modèles" }).click();
    await expect(annonce(page, "Modèles enregistrés")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("model-direction-repli")).toHaveCount(0);
  } finally {
    if (locked) {
      if (seeded) {
        await db.query("delete from llm_qualifications where model_id = $1 and evaluated_by = $2", [SONNET, MARK]);
        await db.query("delete from llm_price_snapshots where id = $1", [priceId]);
        if (created) await db.query("delete from llm_models where model_id = $1", [SONNET]);
        else if (lifecycle) await db.query("update llm_models set lifecycle = $2 where model_id = $1", [SONNET, lifecycle]);
        await db.query("update tenants set settings = jsonb_set(settings, '{agentModels}', coalesce(settings->'agentModels', '{}'::jsonb) - 'direction') where id = $1", [tenantId]);
      }
      await db.query("select pg_advisory_unlock($1)", [LOCK]);
    }
    await db.end();
  }
});
