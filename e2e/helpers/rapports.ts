import pg from "pg";
import type { Page } from "@playwright/test";

/**
 * Attend que la préparation d'un rapport (tâche en arrière-plan) ait abouti : un brouillon existe pour ce mois, puis l'écran est rechargé.
 * On attend le résultat dans la base, pas l'annonce : la fin d'une tâche n'est annoncée qu'une fois par personne, et les trois largeurs de test
 * partagent le même compte (une autre largeur peut avoir consommé l'annonce).
 */
export async function waitReportDraft(page: Page, month: string, timeoutMs = 45_000) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const r = await c.query("select 1 from monthly_reports where month = $1 and status = 'DRAFT' and tenant_id = (select tenant_id from users where email = $2) limit 1", [month, process.env.E2E_EMAIL]);
      if (r.rowCount) break;
      if (Date.now() > end) throw new Error(`aucun brouillon de rapport pour ${month} après ${timeoutMs} ms`);
      await new Promise((ok) => setTimeout(ok, 250));
    }
  } finally { await c.end(); }
  await page.goto("/rapports");
}
