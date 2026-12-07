import pg from "pg";

/**
 * Tâches en arrière-plan (revue, rapport, relevé…) : attendre leur fin dans la base plutôt que par la notification de fin.
 * La notification n'est montrée qu'une fois par personne, et tous les tests partagent le compte de démo : un autre test qui tourne en même temps
 * peut la recevoir à la place de celui qui a lancé la tâche. Le message enregistré est exactement le texte annoncé.
 * Nécessite DATABASE_URL (CI et poste local) ; jamais sur une Preview.
 */
export type Tache = "REVIEW" | "SUPERHOTE_SYNC" | "PRICELABS_SYNC" | "REPORT" | "STATEMENT_IMPORT";

/** Instant de la base (et non de la machine de test), à prendre juste avant le geste qui lance la tâche. */
export async function instantBase(): Promise<Date> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try { return (await c.query<{ now: Date }>("select now() as now")).rows[0].now; } finally { await c.end(); }
}

/**
 * Attend qu'une tâche de ce type, du compte de démo, se termine après `depuis`, et renvoie son message.
 * Une tâche déjà en cours au moment du geste compte aussi (une seule tâche active par type et par logement : le geste s'y rattache).
 * Échoue si la tâche se termine en erreur, ou au bout de `timeoutMs`.
 */
export async function attendreTache(type: Tache, depuis: Date, { propertyId, timeoutMs = 45_000 }: { propertyId?: string; timeoutMs?: number } = {}): Promise<string> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const r = await c.query<{ status: string; message: string | null }>(
        `select status, message from background_jobs
          where type = $1 and finished_at >= $2 and ($3::text is null or property_id = $3)
            and tenant_id = (select tenant_id from users where email = $4)
          order by finished_at desc limit 1`,
        [type, depuis, propertyId ?? null, process.env.E2E_EMAIL],
      );
      const t = r.rows[0];
      if (t?.status === "FAILED") throw new Error(`tâche ${type} en échec : ${t.message ?? "sans message"}`);
      if (t?.status === "SUCCEEDED") return t.message ?? "";
      if (Date.now() > end) throw new Error(`tâche ${type} non terminée après ${timeoutMs} ms`);
      await new Promise((ok) => setTimeout(ok, 250));
    }
  } finally { await c.end(); }
}

/** Attend qu'aucune tâche du compte de démo ne soit en attente ou en cours (une tâche active fait interroger le serveur toutes les demi-secondes). */
export async function attendreAucuneTache(timeoutMs = 60_000): Promise<void> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const r = await c.query("select count(*)::int as n from background_jobs where status in ('QUEUED', 'RUNNING') and tenant_id = (select tenant_id from users where email = $1)", [process.env.E2E_EMAIL]);
      if (r.rows[0].n === 0) return;
      if (Date.now() > end) throw new Error(`${r.rows[0].n} tâche(s) encore active(s) après ${timeoutMs} ms`);
      await new Promise((ok) => setTimeout(ok, 250));
    }
  } finally { await c.end(); }
}
