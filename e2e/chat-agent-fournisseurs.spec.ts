import { expect, test } from "@playwright/test";
import pg from "pg";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { LOCK_MODELES } from "./helpers/verrou-modeles";
import { annonce } from "./helpers/toasts";
import { VERSION_COMPLETE } from "./helpers/view";

// fiche agent (écran complet) testée aux trois largeurs : bureau, 390 et 360 px
test.use({ ...VERSION_COMPLETE, actionTimeout: 20_000 }); // un élément absent échoue vite avec son nom : le nettoyage en `finally` s'exécute et le verrou est relâché

// Chat d'un agent avec un modèle d'un autre fournisseur qu'Anthropic : la réponse vient du modèle choisi, plus de repli « Sans clé API ».
// Le test écrit dans l'état partagé du modèle gpt-6-luna (prix, qualification) : un verrou de base de données sérialise les trois formats d'écran.
const LOCK = LOCK_MODELES; // verrou partagé : les tests qui écrivent les qualifications ou les clés du compte de démo s'exécutent un à la fois
const MODEL = "gpt-6-luna";
const MARK = "e2e-chat-fournisseurs";

test("Chat : l'agent répond avec le modèle OpenAI choisi, sans repli « Sans clé API »", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim(), "base locale et faux serveur de modèle seulement");
  test.setTimeout(240_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const priceId = `price_${MARK}_${test.info().project.name}`;
  let locked = false, seeded = false, createdModel = false, hadKey = false, previousChoice: string | null = null;
  const tenantId = (await db.query<{ tenant_id: string }>("select tenant_id from users where email = $1", [process.env.E2E_EMAIL])).rows[0].tenant_id;
  try {
    await db.query("select pg_advisory_lock($1)", [LOCK]); locked = true;
    const pre = (await db.query("select count(*)::int as n from llm_qualifications where model_id = $1", [MODEL])).rows[0].n as number;
    test.skip(pre > 0, "gpt-6-luna a déjà des qualifications sur cette base : le test ne les écrase pas");
    const had = await db.query("select 1 from llm_models where model_id = $1", [MODEL]);
    createdModel = had.rowCount === 0;
    if (createdModel) await db.query("insert into llm_models (model_id, provider, label, tier, lifecycle) values ($1,'openai','GPT-6 Luna','eco','ACTIVE')", [MODEL]);
    else await db.query("update llm_models set lifecycle = 'ACTIVE' where model_id = $1", [MODEL]);
    await db.query("delete from llm_price_snapshots where id = $1", [priceId]);
    // prix « à valider » posé en base, puis validé par l'exploitant dans le Catalogue (la validation vide le cache des prix de l'application)
    await db.query("insert into llm_price_snapshots (id, model_id, input_usd_per_mtok, output_usd_per_mtok, source, status) values ($1,$2,0.2,1.6,'e2e','PENDING')", [priceId, MODEL]);
    seeded = true;
    await page.goto("/modeles/catalogue");
    await page.getByTestId(`model-${MODEL}`).getByRole("button", { name: "Valider le nouveau prix" }).click();
    await expect(page.getByTestId("prix-decide")).toContainText("validé");
    await db.query("insert into llm_qualifications (model_id, task, status, bench_score, bench_cases, evaluated_by) values ($1,'direction.explain_action','QUALIFIED',0.97,8,$2) on conflict (model_id, task) do nothing", [MODEL, MARK]);
    previousChoice = (await db.query<{ c: string | null }>("select settings->'agentModels'->>'direction' as c from tenants where id = $1", [tenantId])).rows[0]?.c ?? null;

    // clé OpenAI du propriétaire saisie dans l'application (vérifiée auprès du faux serveur)
    await page.goto("/modeles/cles");
    const s = page.locator('section[data-provider="openai"]');
    hadKey = (await s.textContent())?.includes("Votre clé") ?? false;
    test.skip(hadKey, "une clé OpenAI existe déjà sur ce compte : le test ne la remplace pas");
    await s.locator('input[name="apiKey"]').fill("sk-e2e-chat-0123456789abcdef");
    await s.getByRole("button", { name: /Vérifier et enregistrer/ }).click();
    await expect(s).toContainText("Votre clé", { timeout: 20_000 });

    // modèle choisi pour Lina
    await page.goto("/equipe/direction");
    await page.locator("select#agent-model").selectOption(MODEL);
    await page.getByRole("button", { name: "Enregistrer le modèle" }).click();
    await expect(annonce(page, "Modèle enregistré")).toBeVisible();

    // question dans le chat : réponse du modèle choisi
    await page.goto("/equipe/direction?tab=conversation");
    await page.locator("#q").fill("Quelle situation mérite mon attention cette semaine ?");
    await page.getByRole("button", { name: /Envoyer/ }).click();
    const log = page.getByRole("log");
    await expect(log).toContainText("Réponse de test de l'agent", { timeout: 30_000 });
    await expect(log).not.toContainText("Sans clé API");
    await expectNoHorizontalOverflow(page, "chat : modèle d'un autre fournisseur");
    await page.screenshot({ path: test.info().outputPath("chat-openai.png"), fullPage: true });
    await test.info().attach("chat-openai", { path: test.info().outputPath("chat-openai.png"), contentType: "image/png" });
  } finally {
    if (locked) {
      if (seeded) {
        await db.query("delete from llm_qualifications where model_id = $1 and evaluated_by = $2", [MODEL, MARK]);
        await db.query("delete from llm_price_snapshots where id = $1", [priceId]);
        if (createdModel) await db.query("delete from llm_models where model_id = $1", [MODEL]);
        await db.query("update tenants set settings = jsonb_set(settings, '{agentModels}', case when $2::text is null then coalesce(settings->'agentModels', '{}'::jsonb) - 'direction' else coalesce(settings->'agentModels', '{}'::jsonb) || jsonb_build_object('direction', $2::text) end) where id = $1", [tenantId, previousChoice]);
        if (!hadKey) await db.query("delete from llm_credentials where tenant_id = $1 and provider = 'openai'", [tenantId]);
      }
      await db.query("select pg_advisory_unlock($1)", [LOCK]);
    }
    await db.end();
  }
});
