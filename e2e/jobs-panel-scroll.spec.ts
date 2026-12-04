import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { JOB_STEPS, JOB_TYPES, type JobType } from "../src/lib/jobs/types";
import { hasDatabase } from "./helpers/roles";
import { loginNewTenant, sql } from "./helpers/tenant";
import { versionComplete } from "./helpers/view";

/**
 * Bandeau des tâches en arrière-plan, pour chaque type de tâche (revue, lecture SuperHote, lecture PriceLabs, rapport, import de relevé) et pour
 * plusieurs tâches à la fois : au défilement, il reste collé sous les bandeaux de la page, rien ne le recouvre (titre, fil d'Ariane), et il ne mange
 * pas l'écran. Les tâches sont posées directement en base, « en cours » avec un signe de vie lointain : aucun appel externe, aucune attente.
 */
test.skip(!hasDatabase(), "Base de données requise");
test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(120_000);

let drop = async () => {}, tenant = "", propertyId = "", userId = "";
async function start(page: Page, info: TestInfo, complete: boolean) {
  ({ drop, tenant } = await loginNewTenant(page, info, "Test bandeau tâches"));
  if (complete) await versionComplete(page.context());
  const res = await page.request.post("/api/v1/properties", { data: { name: `Bandeau ${Date.now().toString(36)}`, city: "Châtillon", kind: "T3", bedrooms: 2, capacity: 4 } });
  expect(res.status(), await res.text()).toBe(201);
  propertyId = (await res.json()).id as string;
  userId = (await sql("select id from users where tenant_id = $1", [tenant])).rows[0].id as string;
}
test.afterEach(async () => { await drop(); });

const LABEL: Record<JobType, string> = { REVIEW: "Revue des logements", SUPERHOTE_SYNC: "Lecture SuperHote", PRICELABS_SYNC: "Lecture PriceLabs", REPORT: "Rapport mensuel", STATEMENT_IMPORT: "Import de relevé" };

/** Pose des tâches « en cours » : signe de vie dans une heure, donc jamais reprises ni arrêtées pendant le test. */
async function seed(types: JobType[], stepIndex = 0) {
  await sql("delete from background_jobs where tenant_id = $1", [tenant]);
  for (const [i, type] of types.entries()) {
    await sql(
      `insert into background_jobs (id, tenant_id, property_id, user_id, type, scope, label, status, steps, step_index, worker_id, heartbeat_at, step_at, attempts)
       values ($1, $2, $3, $4, $5, $6, $7, 'RUNNING', $8::jsonb, $9, 'wrk_e2e_fake', now() + interval '1 hour', now(), 1)`,
      [`job_e2e_${i}_${Date.now().toString(36)}`, tenant, type === "REVIEW" ? null : propertyId, userId, type, "", type === "REVIEW" ? LABEL[type] : `${LABEL[type]} · Bandeau`, JSON.stringify(JOB_STEPS[type]), Math.min(stepIndex, JOB_STEPS[type].length - 1)],
    );
  }
}

/** Ce qui est affiché maintenant : bas des bandeaux de page, position du bandeau de tâches, et ce qui se trouve à son coin supérieur gauche. */
const geometry = (page: Page) => page.evaluate(() => {
  const shown = (sel: string) => { const el = document.querySelector<HTMLElement>(`.nav-page ${sel}`); return el && getComputedStyle(el).display !== "none" ? el.getBoundingClientRect() : null; };
  const chrome = ["topbar", "navbar", "crumbs"].map((s) => shown(`.${s}`)).filter((r): r is DOMRect => !!r);
  const panel = document.querySelector<HTMLElement>("[data-testid=taches-panneau]")!;
  const r = panel.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + 12, Math.max(0, r.top) + 4);
  return { chromeBottom: Math.max(0, ...chrome.map((c) => c.bottom)), top: r.top, bottom: r.bottom, scrollY: window.scrollY, maxScroll: document.documentElement.scrollHeight - window.innerHeight, vh: window.innerHeight, covered: !hit || !panel.contains(hit) };
});

async function check(page: Page, label: string, y: number, poche = false) {
  await page.evaluate((to) => window.scrollTo(0, to), y);
  // la position se stabilise (défilement et recalage des bandeaux) : on interroge jusqu'à l'obtenir
  let g = await geometry(page);
  await expect.poll(async () => { g = await geometry(page); return Math.round(g.scrollY); }, { message: label }).toBe(Math.round(Math.min(y, (await geometry(page)).maxScroll)));
  const info = `${label} : ${JSON.stringify(g)}`;
  expect(g.top, info).toBeGreaterThanOrEqual(g.chromeBottom - 1);
  expect(g.covered, `${info} : quelque chose recouvre le coin du bandeau`).toBe(false);
  // le bandeau ne mange pas l'écran : de quoi lire la page en dessous
  if (!poche) expect(g.bottom, info).toBeLessThanOrEqual(g.vh * 0.7);
}

for (const [name, types] of [
  ...JOB_TYPES.map((t) => [`${LABEL[t]} seule`, [t]] as const),
  ["les cinq types à la fois", JOB_TYPES] as const,
]) {
  test(`Bandeau des tâches : ${name}, version complète`, async ({ page }, info) => {
    await start(page, info, true);
    for (const stepIndex of types.length === 1 ? [0, 1] : [0]) {
      await seed([...types], stepIndex);
      await page.goto(`/logements/${propertyId}?tab=pricelabs`);
      await expect(page.getByTestId("tache")).toHaveCount(types.length);
      expect((await geometry(page)).maxScroll, "la page doit être assez haute pour défiler").toBeGreaterThanOrEqual(300);
      for (const y of [0, 150, 300]) await check(page, `${name}, étape ${stepIndex + 1}, défilement ${y}`, y);
      if (types.length > 1) await page.screenshot({ path: info.outputPath("bandeau-cinq.png"), animations: "disabled" });
    }
    await page.goto("/logements");
    await expect(page.getByTestId("tache")).toHaveCount(types.length);
    await check(page, `${name}, liste des logements`, 0);
  });
}

test("Bandeau des tâches : mode poche (téléphone)", async ({ page }, info) => {
  test.skip(!info.project.use.isMobile, "mode poche : projets téléphone seulement");
  await start(page, info, false);
  await seed(["PRICELABS_SYNC", "REPORT"]);
  await page.goto(`/logements/${propertyId}`);
  await expect(page.getByTestId("tache")).toHaveCount(2);
  for (const y of [0, 150]) await check(page, `poche, défilement ${y}`, y, true);
});

const jobsH = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--jobs-h")) || 0);

test("Bandeau des tâches : la hauteur est publiée, et les éléments collants de la page se placent sous lui", async ({ page }, info) => {
  test.skip(!!info.project.use.isMobile, "barre d'outils du Glossaire collante dès 1024 px : projet bureau seulement");
  await start(page, info, true);
  await seed(["PRICELABS_SYNC", "REPORT"]);
  await page.goto("/glossaire");
  await expect(page.getByTestId("tache")).toHaveCount(2);
  const panel = page.getByTestId("taches-panneau");
  const h = (await panel.boundingBox())!.height;
  expect(Math.abs((await jobsH(page)) - h), "--jobs-h suit la hauteur réelle du bandeau (à 1 px près)").toBeLessThanOrEqual(1);
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(100);
  const g = await page.evaluate(() => {
    const tools = document.querySelector<HTMLElement>(".gloss-tools")!.getBoundingClientRect();
    const p = document.querySelector<HTMLElement>("[data-testid=taches-panneau]")!.getBoundingClientRect();
    return { toolsTop: tools.top, panelBottom: p.bottom };
  });
  expect(g.toolsTop, JSON.stringify(g)).toBeGreaterThanOrEqual(g.panelBottom - 1);
  // fin des tâches (annoncée et vue) : le bandeau disparaît, la hauteur retombe à 0
  await sql("update background_jobs set status = 'SUCCEEDED', message = 'ok', finished_at = now(), seen_at = now() where tenant_id = $1", [tenant]);
  await expect(page.getByTestId("tache")).toHaveCount(0, { timeout: 30_000 });
  expect(await jobsH(page)).toBe(0);
});
