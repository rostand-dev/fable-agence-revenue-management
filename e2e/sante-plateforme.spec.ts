import { expect, request as playwrightRequest, test, type Page } from "@playwright/test";
import pg from "pg";
import { httpCredentials } from "./helpers/env";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { createRoleUser, deleteUser, hasDatabase } from "./helpers/roles";
import { VERSION_COMPLETE } from "./helpers/view";

// US-120 : observabilité. Écran « Santé de la plateforme » (exploitant seulement, version complète à toutes les largeurs), /api/health, /api/health/live, identifiant de requête.
// En CI, le compte de démo est l'exploitant (LLM_ADMIN_EMAILS).
test.use(VERSION_COMPLETE);

const capture = async (page: Page, nom: string) => {
  const dir = process.env.E2E_CAPTURES_DIR?.trim();
  const path = dir ? `${dir.replace(/\/$/, "")}/${nom}-${test.info().project.name}.png` : test.info().outputPath(`${nom}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(nom, { path, contentType: "image/png" });
};
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  return errors;
};
const baseURL = () => test.info().project.use.baseURL!;
/** Un client HTTP sans session ni cookie : ce que voient Docker, Coolify et la CI. */
const anonymous = () => playwrightRequest.newContext({ baseURL: baseURL(), httpCredentials });

test("Exploitant : l'écran montre les tâches, les alertes, le résumé et la disponibilité, sans débordement", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/parametres/sante");
  await expect(page.getByRole("heading", { level: 1, name: "Santé de la plateforme" })).toBeVisible();
  await expect(page.getByTestId("sante-niveau")).toBeVisible();

  // les six tâches planifiées, chacune avec son état ; la synchro LLM est coupée en CI (LLM_SYNC_INTERVAL_HOURS=0)
  const taches = page.getByTestId("tache-planifiee");
  await expect(taches).toHaveCount(7);
  for (const job of ["scheduler", "execution-watch", "execution-notify", "execution-drift", "llm-sync", "ops-watch", "retention"]) await expect(page.locator(`[data-testid="tache-planifiee"][data-job="${job}"]`)).toHaveCount(1);
  if ((process.env.LLM_SYNC_INTERVAL_HOURS ?? "").trim() === "0") await expect(page.locator('[data-job="llm-sync"]')).toContainText("Désactivée");
  // l'application tourne depuis un moment : la surveillance d'exécution (premier passage 10 s après le démarrage) a battu
  await expect(async () => {
    await page.reload();
    await expect(page.locator('[data-job="execution-watch"]')).toHaveAttribute("data-state", /^(ok|running)$/);
  }).toPass({ timeout: 40_000, intervals: [2000] });
  await expect(page.locator('[data-job="execution-watch"]')).toContainText("Dernier passage réussi");

  const alertes = page.getByTestId("alertes-exploitation");
  await expect(alertes.getByRole("heading", { name: "Alertes d'exploitation ouvertes" })).toBeVisible();
  // sans Resend (CI) : le dit clairement, les alertes ne sont visibles qu'ici
  await expect(page.getByTestId("mail-inactif")).toContainText("Resend non configuré");

  const resume = page.getByTestId("resume-sante");
  await expect(resume).toContainText("Base de données");
  await expect(resume).toContainText("joignable");
  await expect(resume).toContainText("à jour");
  await expect(resume).toContainText("File des erreurs d'ingestion");
  await expect(resume).toContainText("Intégrations en échec répété");

  // disponibilité : le serveur vient de démarrer, la mesure est annoncée « en cours » plutôt qu'inventée
  const slo = page.getByTestId("slo");
  await expect(slo).toContainText("99,5 %");
  await expect(slo).toContainText("Méthode");
  await expect(slo.locator(".metric")).toHaveCount(2);

  await page.getByTestId("seuils").locator("summary").click();
  await expect(page.getByTestId("seuils")).toContainText("plus de 2 cadences");
  await expectNoHorizontalOverflow(page, "santé de la plateforme");
  await capture(page, "sante-plateforme");
  expect(errors, "erreurs console ou page").toEqual([]);
});

test("Exploitant : une alerte ouverte s'affiche avec son motif et son état d'envoi, les résolues sont à part", async ({ page }) => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : alerte non insérable sur cet environnement");
  const errors = watchErrors(page);
  const tag = `${test.info().project.name}-${Date.now().toString(36)}`;
  const openKey = `e2e:ouverte:${tag}`, doneKey = `e2e:resolue:${tag}`;
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    await c.query("insert into platform_alerts (id, dedupe_key, kind, severity, title, detail) values ($1, $2, 'JOB_LATE', 'CRITICAL', $3, $4)", [`pal_e2e_o_${tag}`.slice(0, 40), openKey, `Tâche planifiée en retard : essai ${tag}`, "Aucun passage réussi depuis 40 min, pour une cadence de 15 min."]);
    await c.query("insert into platform_alerts (id, dedupe_key, kind, severity, title, detail, status, resolved_at, resolution) values ($1, $2, 'HTTP_5XX', 'WARNING', $3, $4, 'RESOLVED', now(), 'Les erreurs serveur 5xx sont redescendues.')", [`pal_e2e_r_${tag}`.slice(0, 40), doneKey, `Erreurs serveur résolues ${tag}`, "12 erreurs en 5 min."]);
    await page.goto("/parametres/sante");
    const ouverte = page.locator(`[data-testid="alerte-exploitation"][data-key="${openKey}"]`);
    await expect(ouverte).toBeVisible();
    await expect(ouverte).toHaveAttribute("data-severity", "CRITICAL");
    await expect(ouverte).toContainText("Critique");
    await expect(ouverte).toContainText("Aucun passage réussi depuis 40 min");
    await expect(ouverte).toContainText("Aucun e-mail envoyé");
    await expect(page.getByTestId("sante-niveau")).toHaveAttribute("data-level", "critical");
    // US-122 : lien vers la procédure (alerte de type JOB_LATE : runbook des tâches en retard), ouvert dans un nouvel onglet ; aucun lien sur une alerte résolue
    const lien = ouverte.getByTestId("runbook-lien");
    await expect(lien).toHaveAttribute("href", "https://github.com/rostand-dev/fable-agence-revenue-management/blob/main/docs/runbooks/tache-planifiee-en-retard.md");
    await expect(lien).toHaveAttribute("target", "_blank");
    await expect(lien).toHaveAttribute("rel", /noopener/);
    // la résolue n'est que dans le repli
    const resolues = page.getByTestId("alertes-resolues");
    await expect(page.locator(`[data-key="${doneKey}"]`)).toBeHidden();
    await resolues.locator("summary").click();
    await expect(page.locator(`[data-key="${doneKey}"]`)).toBeVisible();
    await expect(page.locator(`[data-key="${doneKey}"]`)).toContainText("Résolue");
    await expect(page.locator(`[data-key="${doneKey}"]`).getByTestId("runbook-lien")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "santé : alertes");
    await capture(page, "sante-alertes");

    // le niveau public reflète l'alerte ouverte, sans en dévoiler ni le nombre ni le contenu
    // le niveau est gardé 5 secondes par le serveur (anti-ruée) : on laisse expirer le cache
    const api = await anonymous();
    try {
      await expect.poll(async () => (await (await api.get("/api/health")).json()).summary?.level, { timeout: 15_000, intervals: [1_000] }).toMatch(/^(warning|critical)$/);
      const body = await (await api.get("/api/health")).json();
      expect(body.summary).toEqual({ level: body.summary.level });
      expect(JSON.stringify(body)).not.toContain(tag);
    } finally { await api.dispose(); }
  } finally {
    await c.query("delete from platform_alerts where dedupe_key in ($1, $2)", [openKey, doneKey]);
    await c.end();
  }
  expect(errors, "erreurs console ou page").toEqual([]);
});

test("/api/health : champs historiques conservés, seul le niveau de santé ajouté, sans session ni détail ; /api/health/live minimal", async () => {
  const api = await anonymous();
  try {
    const res = await api.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    // compatibilité : CI Preview (`"status":"ok"`, `"commit"`) et HEALTHCHECK Docker (res.ok)
    expect(body.status).toBe("ok");
    expect(body).toHaveProperty("commit");
    expect(["off", "available", "enforced"].some((v) => body.tenantIsolation === v) || typeof body.tenantIsolation === "string").toBe(true);
    const raw = await res.text();
    expect(raw).toMatch(/"status":"ok"/);
    // US-120
    expect(body.database).toBe("ok");
    expect(res.headers()["cache-control"]).toContain("no-store");
    // public : rien d'autre que status, tenantIsolation, commit, database et summary.level
    expect(Object.keys(body).sort()).toEqual(["commit", "database", "status", "summary", "tenantIsolation"]);
    expect(Object.keys(body.summary)).toEqual(["level"]);
    expect(body.summary.level).toMatch(/^(ok|warning|critical)$/);
    expect(raw).not.toMatch(/@|password|secret|apikey|DATABASE_URL|migrations|scheduler|ingestion|openAlerts/i);

    const live = await api.get("/api/health/live");
    expect(live.status()).toBe(200);
    expect(await live.json()).toEqual({ status: "alive" });
    expect(live.headers()["cache-control"]).toContain("no-store");
  } finally { await api.dispose(); }
});

test("Identifiant de requête : toujours généré par le serveur ; celui du client est gardé à part (pages comme routes API)", async ({ page }) => {
  const api = await anonymous();
  try {
    const mine = `e2e-${Date.now().toString(36)}-req`;
    const withMine = (await api.get("/api/health/live", { headers: { "x-request-id": mine } })).headers();
    expect(withMine["x-request-id"]).toMatch(/^req_[a-f0-9]{20}$/);
    expect(withMine["x-client-request-id"]).toBe(mine);
    const gen = (await api.get("/api/health/live")).headers();
    expect(gen["x-request-id"]).toMatch(/^req_[a-f0-9]{20}$/);
    expect(gen["x-client-request-id"]).toBeUndefined();
    // valeur douteuse : ignorée ; un x-client-request-id envoyé directement par l'appelant n'est jamais repris
    const bad = (await api.get("/api/health/live", { headers: { "x-request-id": "court", "x-client-request-id": "usurpe-par-client" } })).headers();
    expect(bad["x-request-id"]).toMatch(/^req_[a-f0-9]{20}$/);
    expect(bad["x-client-request-id"]).toBeUndefined();
  } finally { await api.dispose(); }
  // route API authentifiée (journal d'accès) et page
  const res = await page.request.get("/api/jobs", { headers: { "x-request-id": "e2e-jobs-0123456" } });
  expect(res.headers()["x-request-id"]).toMatch(/^req_[a-f0-9]{20}$/);
  expect(res.headers()["x-client-request-id"]).toBe("e2e-jobs-0123456");
  const pageRes = await page.goto("/parametres/sante");
  expect(pageRes?.headers()["x-request-id"]).toMatch(/^req_[a-f0-9]{20}$/);
});

test.describe("Autre rôle que l'exploitant", () => {
  test.skip(!hasDatabase(), "DATABASE_URL absent : comptes de rôles non créables sur cet environnement");

  test("Propriétaire : pas de lien dans le menu, l'écran refuse et n'affiche aucune donnée", async ({ browser, page }) => {
    const u = await createRoleUser("OWNER", `sante-${test.info().project.name}-${Date.now().toString(36)}`.replace(/\W/g, "").slice(0, 30));
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: VERSION_COMPLETE.extraHTTPHeaders, viewport: page.viewportSize() ?? undefined, userAgent: await page.evaluate(() => navigator.userAgent), isMobile: test.info().project.use.isMobile, hasTouch: test.info().project.use.hasTouch, locale: "fr-FR", httpCredentials });
    try {
      await ctx.addCookies([{ name: "ns_vue", value: "complet", url: baseURL() }]);
      const p = await ctx.newPage();
      const errors = watchErrors(p);
      await p.goto("/connexion");
      await p.getByLabel("Adresse e-mail").fill(u.email);
      await p.getByLabel("Mot de passe").fill(u.password);
      await p.getByRole("button", { name: "Se connecter", exact: true }).click();
      await p.waitForURL((url) => !url.pathname.startsWith("/connexion"), { timeout: 15_000 });
      await p.goto("/parametres/sante");
      const refus = p.getByTestId("reserve-exploitant");
      await expect(refus).toBeVisible();
      await expect(refus).toContainText("Écran réservé à l'exploitant de la plateforme");
      await expect(refus).toContainText("LLM_ADMIN_EMAILS");
      for (const t of ["tache-planifiee", "alertes-exploitation", "resume-sante", "slo"]) await expect(p.getByTestId(t)).toHaveCount(0);
      await expect(p.getByRole("link", { name: "Santé de la plateforme" })).toHaveCount(0);
      await expectNoHorizontalOverflow(p, "santé : refus");
      await capture(p, "sante-refus");
      expect(errors, "erreurs console ou page").toEqual([]);
    } finally { await ctx.close(); await deleteUser(u.id); }
  });
});
