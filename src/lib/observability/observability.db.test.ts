import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";
import { applyOpsActions, listPlatformAlerts, notifyPending, openPlatformAlertKeys, raisePlatformAlert, resolvePlatformAlert } from "../services/platform-alerts";
import { runDriftWatch, runExecutionWatchTick } from "../services/execution-alerts";
import { computeLevel, healthLevel, migrationsStatus, resetHealthCache } from "./health";
import { beatSummaries, closeInterruptedRuns, measuredAvailability, purgeHeartbeats, trackJob } from "./heartbeat";
import { SLOT_MS } from "./jobs";
import { decideOps, OPS_MAIL } from "./ops-rules";
import { runOpsWatch } from "./ops-watch";
import { collectSnapshot, failingIntegrations } from "./snapshot";
import { currentLogContext } from "./logger";
import { reset5xx, record5xx } from "./http-errors";
import { GET as health } from "@/app/api/health/route";
import { GET as live } from "@/app/api/health/live/route";

const { jobHeartbeats, platformAlerts } = schema;
const MIN = 60_000, HOUR = 3600_000, DAY = 24 * HOUR;
const NOW = new Date("2026-12-10T12:00:00.000Z");
const ago = (ms: number) => new Date(+NOW - ms);
const beat = (job: string, startedAgo: number, status = "OK", o: Partial<typeof jobHeartbeats.$inferInsert> = {}) =>
  db.insert(jobHeartbeats).values({ id: `hb_${Math.random().toString(36).slice(2, 12)}`, job, startedAt: ago(startedAgo), finishedAt: status === "RUNNING" ? null : ago(startedAgo - 1000), durationMs: 1000, status, ...o });
// base partagée par tous les fichiers de test : la file d'ingestion laissée par d'autres fichiers fausserait les compteurs de la surveillance
const clear = async () => { await db.delete(jobHeartbeats); await db.delete(platformAlerts); await db.delete(schema.webhookDeliveries); };

beforeEach(async () => { await clear(); reset5xx(); resetHealthCache(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("battement de cœur des tâches planifiées", () => {
  it("enregistre début, fin, durée et résultat d'un passage réussi, avec le contexte de journal de la tâche", async () => {
    let ctx = {};
    const r = await trackJob("scheduler", async () => { ctx = currentLogContext(); await new Promise((r) => setTimeout(r, 20)); return { read: 2, reviewed: 1, note: "ok", ignored: { a: 1 } }; });
    expect(r).toMatchObject({ read: 2, reviewed: 1 });
    const [row] = await db.select().from(jobHeartbeats);
    expect(row).toMatchObject({ job: "scheduler", status: "OK", error: null });
    expect(row.finishedAt).not.toBeNull(); expect(row.durationMs).toBeGreaterThanOrEqual(15);
    expect(+row.finishedAt! - +row.startedAt).toBeGreaterThanOrEqual(15);
    expect(row.result).toEqual({ read: 2, reviewed: 1, note: "ok" });
    expect(ctx).toMatchObject({ job: "scheduler", jobId: row.id });
  });
  it("enregistre l'erreur (masquée, tronquée) et la relance telle quelle", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true); // le passage en échec est journalisé en erreur : pas de JSON dans la sortie des tests
    const boom = new Error("connexion refusée pour marie@example.org " + "x".repeat(900));
    await expect(trackJob("execution-watch", async () => { throw boom; })).rejects.toBe(boom);
    const [row] = await db.select().from(jobHeartbeats);
    expect(row.status).toBe("ERROR"); expect(row.finishedAt).not.toBeNull();
    expect(row.error).toContain("[e-mail masqué]"); expect(row.error).not.toContain("marie@example.org"); expect(row.error!.length).toBeLessThanOrEqual(500);
  });
  it("résume chaque tâche : dernier succès, dernier passage terminé, passage en cours", async () => {
    await beat("scheduler", 50 * MIN); await beat("scheduler", 20 * MIN, "ERROR", { error: "boum" }); await beat("scheduler", 2 * MIN, "RUNNING");
    await beat("llm-sync", 3 * HOUR);
    const m = await beatSummaries(NOW);
    const s = m.get("scheduler")!;
    expect(+s.lastOkAt!).toBe(+ago(50 * MIN - 1000));
    expect(s.lastFinished).toMatchObject({ ok: false, error: "boum" });
    expect(+s.runningSince!).toBe(+ago(2 * MIN));
    expect(m.get("llm-sync")!.lastFinished?.ok).toBe(true);
    expect(m.has("ops-watch")).toBe(false);
  });
  it("au démarrage, les passages restés « en cours » d'un processus disparu sont clos en erreur", async () => {
    await beat("scheduler", 3 * MIN, "RUNNING"); await beat("ops-watch", 1000, "RUNNING");
    expect(await closeInterruptedRuns(ago(2 * MIN))).toBe(1);
    const rows = await db.select().from(jobHeartbeats);
    expect(rows.find((r) => r.job === "scheduler")).toMatchObject({ status: "ERROR" });
    expect(rows.find((r) => r.job === "ops-watch")?.status).toBe("RUNNING");
  });
  it("purge les battements au-delà de la conservation seulement", async () => {
    await beat("scheduler", 36 * DAY); await beat("scheduler", 10 * DAY);
    expect(await purgeHeartbeats(NOW)).toBe(1);
    expect(await db.select().from(jobHeartbeats)).toHaveLength(1);
  });
  it("les surveillances d'exécution laissent un battement par passage (détection, relances, dérive)", async () => {
    await runExecutionWatchTick(NOW);
    const jobs = (await db.select().from(jobHeartbeats)).map((r) => r.job);
    expect(jobs).toContain("execution-watch");
    await runDriftWatch(NOW, 1000); // appel direct : pas de battement (c'est le passage planifié qui bat)
    expect((await db.select().from(jobHeartbeats)).filter((r) => r.job === "execution-drift")).toHaveLength(0);
  });
});

describe("disponibilité mesurée", () => {
  const slotBeats = async (fromAgo: number, toAgo: number, skip: (i: number) => boolean = () => false) => {
    const rows = [];
    for (let t = fromAgo, i = 0; t > toAgo; t -= 5 * MIN, i++) if (!skip(i)) rows.push({ id: `hb_s_${t}`, job: "ops-watch", startedAt: ago(t), finishedAt: ago(t - 100), durationMs: 100, status: "OK" });
    await db.insert(jobHeartbeats).values(rows);
  };
  it("sans battement : aucune mesure ; avec peu de battements : mesure en cours", async () => {
    expect((await measuredAvailability(7 * DAY, NOW)).ratio).toBeNull();
    await slotBeats(60 * MIN, 0);
    expect((await measuredAvailability(7 * DAY, NOW)).ratio).toBeNull();
  });
  it("100 % quand chaque créneau de 10 minutes a un battement, et les trous comptent comme indisponibilité", async () => {
    await slotBeats(2 * DAY + 3 * MIN, 0);
    const full = await measuredAvailability(7 * DAY, NOW);
    expect(full.ratio).toBe(1); expect(full.slots).toBeGreaterThan(280);
    // un trou de 3 h (36 battements de 5 minutes) sur une période de 3 jours
    await db.delete(jobHeartbeats);
    await slotBeats(3 * DAY, 0, (i) => i >= 100 && i < 136);
    const holed = await measuredAvailability(7 * DAY, NOW);
    expect(holed.downMinutes).toBeGreaterThanOrEqual(170); expect(holed.downMinutes).toBeLessThanOrEqual(190);
    expect(holed.ratio!).toBeCloseTo(1 - holed.downMinutes * MIN / (holed.slots * SLOT_MS), 5);
    expect(holed.ratio!).toBeLessThan(0.995);
  });
  it("un passage en erreur ne compte pas comme disponible", async () => {
    await slotBeats(2 * HOUR + 3 * MIN, 0);
    await db.update(jobHeartbeats).set({ status: "ERROR" }).where(eq(jobHeartbeats.job, "ops-watch"));
    const a = await measuredAvailability(7 * DAY, NOW);
    expect(a.covered).toBe(0); expect(a.ratio).toBe(0);
  });
});

describe("alertes d'exploitation : ouverture, unicité, résolution", () => {
  const input = { key: "job:scheduler", kind: "JOB_LATE" as const, severity: "CRITICAL" as const, title: "Tâche en retard", detail: "40 min" };
  it("une seule alerte ouverte par clé ; la persistance ne fait que rafraîchir le détail", async () => {
    expect(await raisePlatformAlert(input, NOW)).not.toBeNull();
    expect(await raisePlatformAlert({ ...input, detail: "55 min" }, new Date(+NOW + 5 * MIN))).toBeNull();
    const rows = await db.select().from(platformAlerts);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "OPEN", detail: "55 min" });
    expect(+rows[0].lastSeenAt).toBe(+NOW + 5 * MIN);
    expect((await openPlatformAlertKeys()).has("job:scheduler")).toBe(true);
  });
  it("résolution automatique, puis une nouvelle anomalie ouvre une nouvelle alerte (historique conservé)", async () => {
    await raisePlatformAlert(input, NOW);
    expect(await resolvePlatformAlert("job:scheduler", "revenue", ago(-MIN))).toBe(true);
    expect(await resolvePlatformAlert("job:scheduler", "revenue")).toBe(false);
    expect(await raisePlatformAlert(input, ago(-2 * MIN))).not.toBeNull();
    const l = await listPlatformAlerts();
    expect(l.open).toHaveLength(1); expect(l.resolved).toHaveLength(1); expect(l.resolved[0].resolution).toBe("revenue");
  });
  it("la surveillance ouvre l'alerte d'une tâche en retard puis la résout quand le passage réussit", async () => {
    vi.stubEnv("EXECUTION_WATCH_MINUTES", "5");
    // un passage réussi ancien de la planification (60 min) et des passages récents des autres tâches
    await beat("scheduler", 60 * MIN);
    for (const j of ["execution-watch", "execution-notify", "execution-drift", "ops-watch"]) await beat(j, 2 * MIN);
    // le processus de test vient de démarrer (bootedAt = maintenant) : le décompte repart du démarrage, la tâche est « en attente », pas en retard ; on force l'état « en retard » ici
    const snap = await collectSnapshot(NOW);
    const sched = { ...snap.jobs.find((j) => j.name === "scheduler")!, state: "late" as const, ageMs: 60 * MIN };
    const out = await applyOpsActions(decideOps({ ...snap, jobs: snap.jobs.map((j) => (j.name === "scheduler" ? sched : j)) }, new Set()), NOW);
    expect(out.opened).toBe(1);
    expect((await listPlatformAlerts()).open.map((a) => a.dedupeKey)).toEqual(["job:scheduler"]);
    // retour à la normale
    await beat("scheduler", 1 * MIN);
    const r = await runOpsWatch(new Date(NOW.getTime() + 0));
    expect(r.late).toBe(0);
    expect((await listPlatformAlerts()).open).toHaveLength(0);
    expect(r.resolved).toBe(1);
  });
  it("une file d'ingestion qui dépasse le seuil ouvre une alerte, qui se résout quand elle redescend", async () => {
    const t = await makeTenant("ing");
    const old = new Date(+NOW - 10 * MIN);
    await db.insert(schema.webhookDeliveries).values(Array.from({ length: 22 }, (_, i) => ({ id: `dl_o_${i}_${Math.random().toString(36).slice(2, 8)}`, tenantId: t.tenantId, endpointId: null, deliveryId: `d-${i}-${Math.random()}`, event: "reservation.created", externalId: String(i), status: "FAILED", attempts: i < 3 ? 3 : 1, error: "x", payload: {}, receivedAt: old })));
    const r1 = await runOpsWatch(NOW);
    expect(r1.opened).toBeGreaterThanOrEqual(1);
    const open = (await listPlatformAlerts()).open.find((a) => a.dedupeKey === "ingestion-queue")!;
    expect(open.detail).toContain("22 livraisons");
    expect(open.detail).toContain("3 abandonnées");
    await db.delete(schema.webhookDeliveries).where(eq(schema.webhookDeliveries.tenantId, t.tenantId));
    await runOpsWatch(new Date(+NOW + 5 * MIN));
    expect((await listPlatformAlerts()).open.find((a) => a.dedupeKey === "ingestion-queue")).toBeUndefined();
  });
  it("les 5xx en rafale (compteur en mémoire) ouvrent puis résolvent l'alerte", async () => {
    for (let i = 0; i < 10; i++) record5xx(new Date(+NOW - i * 1000));
    await runOpsWatch(NOW);
    expect((await listPlatformAlerts()).open.map((a) => a.dedupeKey)).toContain("http-5xx");
    await runOpsWatch(new Date(+NOW + 6 * MIN)); // la fenêtre de 5 minutes est vide
    expect((await listPlatformAlerts()).open.map((a) => a.dedupeKey)).not.toContain("http-5xx");
  });
});

describe("intégrations en échec répété : compteurs seuls, tous propriétaires confondus", () => {
  const fail = (n: number, key: "sh" | "pl") => ({ failures: { [key]: { n, at: "2026-12-10T10:00:00Z" } } });
  it("compte les logements en échec répété par fournisseur, sans exposer ni propriétaire ni logement", async () => {
    const a = await makeTenant("integA"), b = await makeTenant("integB");
    const mk = async (t: typeof a, name: string, sh: object | null, pl: object | null, cadence: object, isDemo = false) => {
      const id = await makeProperty(t.tenantId, name);
      await db.update(schema.properties).set({ superhote: sh, pricelabs: pl, cadence, isDemo }).where(eq(schema.properties.id, id));
    };
    const bad = { lastSync: { ok: false, at: "2026-12-10T10:00:00Z", error: "401" } }, good = { lastSync: { ok: true, at: "2026-12-10T10:00:00Z" } };
    const base = await failingIntegrations();
    await mk(a, "SecretA1", bad, good, fail(3, "sh"));
    await mk(a, "SecretA2", bad, null, fail(5, "sh"));
    await mk(b, "SecretB1", bad, bad, { failures: { sh: { n: 2 }, pl: { n: 4 } } }); // SH : série trop courte ; PL : répété
    await mk(b, "SecretB2", good, null, fail(0, "sh"));
    await mk(b, "SecretDemo", bad, bad, { failures: { sh: { n: 9 }, pl: { n: 9 } } }, true); // démonstration : ignorée
    const now = await failingIntegrations();
    expect(now.superhote - base.superhote).toBe(2);
    expect(now.pricelabs - base.pricelabs).toBe(1);
    // l'instantané (lu par l'écran exploitant) ne contient que des compteurs
    const snap = JSON.stringify(await collectSnapshot(NOW));
    for (const secret of ["SecretA1", "SecretA2", "SecretB1", "SecretDemo", a.tenantId, b.tenantId, "Espace integA"]) expect(snap, secret).not.toContain(secret);
    expect((JSON.parse(snap) as { failing: unknown }).failing).toEqual({ superhote: now.superhote, pricelabs: now.pricelabs });
  });
  it("le niveau public ne contient ni erreur de tâche ni détail par propriétaire", async () => {
    await beat("scheduler", 5 * MIN, "ERROR", { error: "secret interne marie@example.org" });
    expect(["ok", "warning", "critical"]).toContain(await computeLevel(NOW));
    expect(JSON.stringify(await healthLevel())).not.toContain("secret interne");
  });
  it("les migrations sont signalées à jour", async () => {
    const m = await migrationsStatus();
    expect(m.upToDate).toBe(true); expect(m.applied).toBe(m.expected);
  });
});

describe("e-mail d'exploitation avec anti-spam", () => {
  const sent: { to: string[]; subject: string; headers: Record<string, string> }[] = [];
  const input = (key = "job:scheduler") => ({ key, kind: "JOB_LATE" as const, severity: "CRITICAL" as const, title: "Tâche en retard", detail: "40 min" });
  beforeEach(() => {
    sent.length = 0;
    vi.stubEnv("RESEND_API_KEY", "re_test_key"); vi.stubEnv("EMAIL_FROM", "NuitSignal <noreply@example.test>"); vi.stubEnv("LLM_ADMIN_EMAILS", "expl1@example.test, expl2@example.test"); vi.stubEnv("APP_URL", "https://nuit-signal.example");
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => { const b = JSON.parse(init.body); sent.push({ to: b.to, subject: b.subject, headers: init.headers }); return new Response("{}", { status: 200 }); }));
  });
  it("un e-mail par exploitant à l'ouverture, aucun doublon aux passages suivants", async () => {
    await raisePlatformAlert(input(), NOW);
    expect(sent.map((s) => s.to[0]).sort()).toEqual(["expl1@example.test", "expl2@example.test"]);
    expect(sent[0].subject).toContain("Alerte critique");
    await raisePlatformAlert(input(), new Date(+NOW + 10 * MIN));
    await notifyPending(new Date(+NOW + 20 * MIN));
    expect(sent).toHaveLength(2);
    const [row] = await db.select().from(platformAlerts);
    expect(row).toMatchObject({ notifyCount: 1, notifyAttempts: 0 }); expect(row.notifiedAt).not.toBeNull();
  });
  it("rappel après 24 h, au plus 3 rappels", async () => {
    await raisePlatformAlert(input(), NOW);
    let t = +NOW;
    for (let day = 1; day <= 5; day++) { t += DAY + MIN; await notifyPending(new Date(t)); }
    expect(sent.length).toBe(2 * (1 + OPS_MAIL.maxReminders));
    expect(sent.some((s) => s.subject.includes("Rappel"))).toBe(true);
  });
  it("sans Resend, ou sans exploitant déclaré : rien n'est tenté, l'alerte reste visible dans l'application", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    await raisePlatformAlert(input(), NOW);
    expect(sent).toHaveLength(0);
    expect((await listPlatformAlerts()).open).toHaveLength(1);
    expect((await db.select().from(platformAlerts))[0].notifyAttempts).toBe(0);
    vi.stubEnv("RESEND_API_KEY", "re_test_key"); vi.stubEnv("LLM_ADMIN_EMAILS", "");
    expect(await notifyPending(new Date(+NOW + 10 * MIN))).toBe(0);
    expect(sent).toHaveLength(0);
  });
  it("Resend refuse : nouvelles tentatives espacées, plafonnées, puis l'alerte reste visible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    await raisePlatformAlert(input(), NOW);
    for (let i = 1; i <= 8; i++) await notifyPending(new Date(+NOW + i * 5 * MIN));
    const [row] = await db.select().from(platformAlerts);
    expect(row.notifiedAt).toBeNull(); expect(row.notifyAttempts).toBe(OPS_MAIL.maxAttempts);
    expect((await listPlatformAlerts()).open).toHaveLength(1);
    expect(vi.mocked(fetch as unknown as () => unknown).mock.calls.length).toBe(OPS_MAIL.maxAttempts * 2);
  });
  it("anti-clignotement : la même clé rouverte moins d'une heure après un e-mail n'en renvoie pas", async () => {
    await raisePlatformAlert(input(), NOW);
    await resolvePlatformAlert("job:scheduler", "ok", new Date(+NOW + 10 * MIN));
    await raisePlatformAlert(input(), new Date(+NOW + 20 * MIN));
    expect(sent).toHaveLength(2);
    expect((await listPlatformAlerts()).open).toHaveLength(1);
    // plus d'une heure après : un nouvel e-mail est permis
    await resolvePlatformAlert("job:scheduler", "ok", new Date(+NOW + 30 * MIN));
    await raisePlatformAlert(input(), new Date(+NOW + 2 * HOUR));
    expect(sent).toHaveLength(4);
  });
  it("rouverte dans l'heure : l'envoi est différé (notifyAttempts intact), puis envoyé par notifyPending dès que la dernière notification de la clé a plus d'une heure", async () => {
    await raisePlatformAlert(input(), NOW);
    expect(sent).toHaveLength(2);
    await resolvePlatformAlert("job:scheduler", "ok", new Date(+NOW + 10 * MIN));
    await raisePlatformAlert(input(), new Date(+NOW + 20 * MIN));
    expect(sent).toHaveLength(2);
    const reopened = async () => (await db.select().from(platformAlerts).where(eq(platformAlerts.status, "OPEN")))[0];
    expect(await reopened()).toMatchObject({ notifiedAt: null, notifyAttempts: 0, notifyCount: 0 });
    // toujours dans l'heure qui suit l'e-mail d'origine : rien, et le compteur reste à 0
    expect(await notifyPending(new Date(+NOW + 50 * MIN))).toBe(0);
    expect(await reopened()).toMatchObject({ notifyAttempts: 0 });
    expect(sent).toHaveLength(2);
    // plus d'une heure après : l'alerte, toujours ouverte, est enfin notifiée
    expect(await notifyPending(new Date(+NOW + 61 * MIN))).toBe(1);
    expect(sent).toHaveLength(4);
    expect(await reopened()).toMatchObject({ notifyCount: 1, notifyAttempts: 0 });
    expect((await reopened()).notifiedAt).not.toBeNull();
  });
  it("après 5 échecs d'envoi d'un rappel, une nouvelle fenêtre quotidienne remet les tentatives à 0 et le rappel repart", async () => {
    await raisePlatformAlert(input(), NOW);
    expect(sent).toHaveLength(2);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    const day1 = +NOW + DAY + MIN;
    for (let i = 0; i < 8; i++) await notifyPending(new Date(day1 + i * 5 * MIN));
    expect((await db.select().from(platformAlerts))[0]).toMatchObject({ notifyAttempts: OPS_MAIL.maxAttempts, notifyCount: 1 });
    // même fenêtre : plus rien, même si Resend répond de nouveau
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => { sent.push({ to: JSON.parse(init.body).to, subject: JSON.parse(init.body).subject, headers: {} }); return new Response("{}", { status: 200 }); }));
    expect(await notifyPending(new Date(day1 + 2 * HOUR))).toBe(0);
    expect(sent).toHaveLength(2);
    // 24 h après la dernière tentative : nouvelle fenêtre
    expect(await notifyPending(new Date(day1 + 7 * 5 * MIN + DAY + MIN))).toBe(1);
    expect(sent).toHaveLength(4);
    expect((await db.select().from(platformAlerts))[0]).toMatchObject({ notifyAttempts: 0, notifyCount: 2 });
  });
  it("plafond global : au plus 6 alertes notifiées par heure, le reste est différé puis envoyé", async () => {
    for (let i = 0; i < 8; i++) await raisePlatformAlert(input(`job:t${i}`), NOW);
    expect(new Set(sent.map((s) => s.subject)).size).toBe(1);
    expect(sent.length).toBe(2 * OPS_MAIL.maxPerHour);
    await notifyPending(new Date(+NOW + 61 * MIN));
    expect(sent.length).toBe(2 * 8);
  });
});

describe("routes /api/health et /api/health/live", () => {
  it("public : seulement status, tenantIsolation, commit, database et summary.level ; aucun détail ni secret", async () => {
    await beat("scheduler", 2 * MIN);
    const res = await health();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["commit", "database", "status", "summary", "tenantIsolation"]);
    expect(body).toMatchObject({ status: "ok", tenantIsolation: expect.any(String), commit: null, database: "ok" });
    expect(Object.keys(body.summary)).toEqual(["level"]);
    expect(body.summary.level).toMatch(/^(ok|warning|critical)$/);
    expect(JSON.stringify(body)).not.toMatch(/secret|password|apikey|@|migrations|jobs|ingestion|openAlerts|scheduler/i);
  });
  it("un retard de tâche ou une alerte n'abaisse pas le code HTTP (le conteneur ne doit pas sortir de Traefik) mais le niveau le dit", async () => {
    await raisePlatformAlert({ key: "http-5xx", kind: "HTTP_5XX", severity: "CRITICAL", title: "t", detail: "d" }, NOW);
    const res = await health();
    expect(res.status).toBe(200);
    expect((await res.json()).summary).toEqual({ level: "critical" });
  });
  it("anti-ruée : des sondes simultanées partagent un seul calcul (la promesse est gardée), puis le cache expire", async () => {
    const a = healthLevel(1_000), b = healthLevel(1_001);
    expect(b).toBe(a);
    await a;
    expect(healthLevel(1_000 + 4_999)).toBe(a);
    expect(healthLevel(1_000 + 5_001)).not.toBe(a);
  });
  it("la sonde « vivant » ne touche pas à la base", async () => {
    const res = live();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "alive" });
  });
});
