import { expect, test } from "@playwright/test";
import pg from "pg";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { hasDatabase } from "./helpers/roles";
import { annonce } from "./helpers/toasts";
import { LOCK_MODELES } from "./helpers/verrou-modeles";
import { VERSION_COMPLETE } from "./helpers/view";

// fiche agent (écran complet) aux trois largeurs : bureau, 390 et 360 px
test.use({ ...VERSION_COMPLETE, actionTimeout: 20_000 });

// 1min.AI : choix manuel (modèle « non testé », aucun prix publié), puis conversation avec Lina servie par ce modèle, en flux.
// Le compte de démo est partagé entre les trois formats d'écran : verrou commun avec les autres tests qui écrivent des clés ou des choix de modèle.
test("1min.AI : modèle choisi à la main pour Lina, réponse du chat sans repli « Sans clé API »", async ({ page }) => {
  test.skip(!hasDatabase() || !!process.env.E2E_BASE_URL?.trim(), "base locale et faux serveur de modèle seulement");
  test.setTimeout(240_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const tenantId = (await db.query<{ tenant_id: string }>("select tenant_id from users where email = $1", [process.env.E2E_EMAIL])).rows[0].tenant_id;
  let locked = false, previousChoice: string | null = null, hadKey = false, touched = false;
  try {
    await db.query("select pg_advisory_lock($1)", [LOCK_MODELES]); locked = true;
    previousChoice = (await db.query<{ c: string | null }>("select settings->'agentModels'->>'direction' as c from tenants where id = $1", [tenantId])).rows[0]?.c ?? null;
    await page.goto("/modeles/cles");
    const s = page.locator('section[data-provider="oneminai"]');
    hadKey = (await s.textContent())?.includes("Votre clé") ?? false;
    test.skip(hadKey, "une clé 1min.AI existe déjà sur ce compte : le test ne la remplace pas");
    await expect(s).toContainText("Avant d'utiliser 1min.AI"); // avertissement de confidentialité visible avant la saisie
    await s.locator('input[name="apiKey"]').fill("1min-e2e-chat-0123456789abcdef");
    touched = true;
    await s.getByRole("button", { name: /Vérifier et enregistrer/ }).click();
    await expect(s).toContainText("Votre clé", { timeout: 20_000 });
    await expectNoHorizontalOverflow(page, "clés : 1min.AI");

    await page.goto("/equipe/direction");
    const select = page.locator("select#agent-model");
    const option = select.locator("option", { hasText: "(non testé)" }).first();
    await expect(option).toHaveCount(1);
    await select.selectOption({ label: (await option.textContent())!.trim() });
    await page.getByRole("button", { name: "Enregistrer le modèle" }).click();
    await expect(annonce(page, "Modèle enregistré")).toBeVisible();
    await expect(page.getByTestId("agent-model-aide")).toContainText("Non testé");

    await page.goto("/equipe/direction?tab=conversation");
    await page.locator("#q").fill("Quelle situation mérite mon attention cette semaine ?");
    await page.getByRole("button", { name: /Envoyer/ }).click();
    const log = page.getByRole("log");
    await expect(log).toContainText("Réponse de test de l'agent", { timeout: 30_000 });
    await expect(log).not.toContainText("Sans clé API");
    await expectNoHorizontalOverflow(page, "chat : modèle 1min.AI");
    await page.screenshot({ path: test.info().outputPath("chat-1min.png"), fullPage: true });
    await test.info().attach("chat-1min", { path: test.info().outputPath("chat-1min.png"), contentType: "image/png" });
  } finally {
    if (locked) {
      if (touched) {
        await db.query("update tenants set settings = jsonb_set(settings, '{agentModels}', case when $2::text is null then coalesce(settings->'agentModels', '{}'::jsonb) - 'direction' else coalesce(settings->'agentModels', '{}'::jsonb) || jsonb_build_object('direction', $2::text) end) where id = $1", [tenantId, previousChoice]);
        await db.query("delete from llm_credentials where tenant_id = $1 and provider = 'oneminai'", [tenantId]);
      }
      await db.query("select pg_advisory_unlock($1)", [LOCK_MODELES]);
    }
    await db.end();
  }
});
