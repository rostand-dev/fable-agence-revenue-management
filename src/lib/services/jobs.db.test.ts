import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db, newId, schema } from "@/db";
import { makeProperty, makeTenant } from "@/test/db";

const gate = vi.hoisted(() => ({ wait: null as null | Promise<void>, calls: 0 }));
vi.mock("./review", () => ({ runDailyReview: vi.fn(async () => { gate.calls++; if (gate.wait) await gate.wait; return { opened: 0 }; }) }));

import { enqueue, jobsFor, markSeen, sweep } from "./jobs";

// Tâches en arrière-plan sur une base réelle : file, une seule tâche active par type et logement, reprise, délai, isolation par propriétaire.
const { backgroundJobs } = schema;
const row = async (id: string) => (await db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id)))[0];
const settled = async (id: string) => {
  for (let i = 0; i < 100; i++) { const r = await row(id); if (r.status !== "QUEUED" && r.status !== "RUNNING") return r; await new Promise((ok) => setTimeout(ok, 50)); }
  throw new Error("la tâche ne se termine pas : " + JSON.stringify(await row(id)));
};
const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("condition jamais remplie"); };
const hold = () => { let open!: () => void; gate.wait = new Promise<void>((r) => { open = r; }); return () => { gate.wait = null; open(); }; };

beforeAll(() => { process.env.APP_SECRET = "test-secret-0123456789abcdef"; });
afterEach(() => { gate.wait = null; gate.calls = 0; delete process.env.JOBS_MAX_CONCURRENCY; delete process.env.JOBS_TIMEOUT_SECONDS; });

describe("tâches en arrière-plan", () => {
  it("enregistre, exécute puis termine avec le message habituel ; les paramètres d'entrée sont effacés", async () => {
    const t = await makeTenant("job-ok");
    const r = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: null, type: "REVIEW", input: { secret: "texte" } });
    expect(r.ok).toBe(true);
    const done = await settled((r as { id: string }).id);
    expect(done).toMatchObject({ status: "SUCCEEDED", message: "Revue terminée.", isError: false, stepIndex: 0, input: null, attempts: 1 });
    expect(done.finishedAt).toBeTruthy();
  });

  it("une seule tâche active du même type par logement ; un autre logement ou une tâche terminée n'empêchent rien", async () => {
    const t = await makeTenant("job-unique"), p1 = await makeProperty(t.tenantId, "L1"), p2 = await makeProperty(t.tenantId, "L2");
    const release = hold();
    const a = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p1, type: "SUPERHOTE_SYNC" });
    expect(a.ok).toBe(true);
    const again = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p1, type: "SUPERHOTE_SYNC" });
    expect(again).toMatchObject({ ok: false, reason: expect.stringMatching(/déjà en cours pour ce logement/) });
    expect((await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p2, type: "SUPERHOTE_SYNC" })).ok).toBe(true);
    expect((await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p1, type: "PRICELABS_SYNC" })).ok).toBe(true);
    release();
    await settled((a as { id: string }).id);
    expect((await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p1, type: "SUPERHOTE_SYNC" })).ok).toBe(true);
  });

  it("une tâche déjà lancée par un autre membre du propriétaire le dit ; un logement vide est refusé tout de suite", async () => {
    const t = await makeTenant("job-who"), p = await makeProperty(t.tenantId, "L");
    const other = newId("usr");
    await db.insert(schema.users).values({ id: other, tenantId: t.tenantId, email: `${other}@test.local`, name: "Camille", passwordHash: "scrypt$x$y" });
    const release = hold();
    const a = await enqueue({ tenantId: t.tenantId, userId: other, propertyId: p, type: "PRICELABS_SYNC" }) as { id: string };
    expect(await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p, type: "PRICELABS_SYNC" })).toMatchObject({ ok: false, reason: expect.stringContaining("lancée par Camille") });
    expect(await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: "", type: "PRICELABS_SYNC" })).toEqual({ ok: false, reason: "Logement introuvable." });
    release();
    await settled(a.id);
  });

  it("le droit est revérifié à l'exécution : un rôle rétrogradé depuis la mise en file est refusé", async () => {
    const t = await makeTenant("job-role");
    await db.update(schema.users).set({ role: "OWNER_VIEWER" }).where(eq(schema.users.id, t.userId));
    const j = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: null, type: "REVIEW" }) as { id: string };
    expect(await settled(j.id)).toMatchObject({ status: "FAILED", isError: true });
    expect(gate.calls).toBe(0);
  });

  it("un logement d'un autre propriétaire est refusé", async () => {
    const a = await makeTenant("job-a"), b = await makeTenant("job-b"), p = await makeProperty(b.tenantId, "Chez B");
    expect(await enqueue({ tenantId: a.tenantId, userId: a.userId, propertyId: p, type: "REPORT", input: { month: "2026-01" } })).toEqual({ ok: false, reason: "Logement introuvable." });
  });

  it("JOBS_MAX_CONCURRENCY : la seconde tâche attend la fin de la première", async () => {
    process.env.JOBS_MAX_CONCURRENCY = "1";
    const a = await makeTenant("job-c1"), b = await makeTenant("job-c2");
    const release = hold();
    const first = await enqueue({ tenantId: a.tenantId, userId: a.userId, propertyId: null, type: "REVIEW" }) as { id: string };
    await until(async () => (await row(first.id)).status === "RUNNING");
    const second = await enqueue({ tenantId: b.tenantId, userId: b.userId, propertyId: null, type: "REVIEW" }) as { id: string };
    await new Promise((r) => setTimeout(r, 300));
    expect((await row(second.id)).status).toBe("QUEUED");
    release();
    expect((await settled(first.id)).status).toBe("SUCCEEDED");
    expect((await settled(second.id)).status).toBe("SUCCEEDED");
  });

  it("reprise : la tâche d'un processus disparu repart ; trop de reprises l'arrêtent en échec", async () => {
    const t = await makeTenant("job-resume");
    const lost = (over: Partial<typeof backgroundJobs.$inferInsert>) => ({ id: newId("job"), tenantId: t.tenantId, userId: t.userId, type: "REVIEW", label: "Revue", steps: ["x"], status: "RUNNING", workerId: "wrk_disparu", heartbeatAt: new Date(Date.now() - 120_000), stepAt: new Date(), attempts: 1, ...over });
    const resumed = lost({}); await db.insert(backgroundJobs).values(resumed);
    await sweep();
    const done = await settled(resumed.id);
    expect(done).toMatchObject({ status: "SUCCEEDED", attempts: 2 });

    const tired = lost({ attempts: 3 }); await db.insert(backgroundJobs).values(tired);
    await sweep();
    expect(await row(tired.id)).toMatchObject({ status: "FAILED", isError: true, message: expect.stringMatching(/Interrompue à plusieurs reprises/) });
    // un processus vivant n'est pas repris : signe de vie récent
    const alive = lost({ heartbeatAt: new Date(), type: "PRICELABS_SYNC", propertyId: null }); await db.insert(backgroundJobs).values(alive);
    await sweep();
    expect((await row(alive.id)).status).toBe("RUNNING");
    await db.delete(backgroundJobs).where(eq(backgroundJobs.id, alive.id));
  });

  it("JOBS_TIMEOUT_SECONDS : une tâche qui ne change plus d'étape est déclarée en échec, et ne ressuscite pas", async () => {
    process.env.JOBS_TIMEOUT_SECONDS = "10";
    const t = await makeTenant("job-timeout");
    const release = hold();
    const j = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: null, type: "REVIEW" }) as { id: string };
    await until(async () => (await row(j.id)).status === "RUNNING");
    await db.update(backgroundJobs).set({ stepAt: new Date(Date.now() - 60_000) }).where(eq(backgroundJobs.id, j.id));
    await sweep();
    expect(await row(j.id)).toMatchObject({ status: "FAILED", isError: true, message: expect.stringMatching(/n'a plus avancé/) });
    release();
    await new Promise((r) => setTimeout(r, 300));
    expect((await row(j.id)).status).toBe("FAILED");
  });

  it("refus de fond : message lisible, texte du relevé effacé", async () => {
    const t = await makeTenant("job-import"), p = await makeProperty(t.tenantId, "L");
    const j = await enqueue({ tenantId: t.tenantId, userId: t.userId, propertyId: p, type: "STATEMENT_IMPORT", input: { text: "   ", listings: [] } }) as { id: string };
    expect(await settled(j.id)).toMatchObject({ status: "FAILED", isError: true, message: "Choisissez le fichier CSV du relevé.", input: null });
  });

  it("isolation : chacun ne voit que ses tâches, une fin n'est annoncée qu'une fois et seul son propriétaire peut la marquer vue", async () => {
    const a = await makeTenant("job-iso-a"), b = await makeTenant("job-iso-b");
    const j = await enqueue({ tenantId: a.tenantId, userId: a.userId, propertyId: null, type: "REVIEW" }) as { id: string };
    await settled(j.id);
    expect((await jobsFor(a.tenantId, a.userId)).map((x) => x.id)).toEqual([j.id]);
    expect(await jobsFor(b.tenantId, b.userId)).toEqual([]);
    expect(await jobsFor(a.tenantId, b.userId)).toEqual([]);
    await markSeen(b.tenantId, b.userId, [j.id]);
    expect((await row(j.id)).seenAt).toBeNull();
    const view = (await jobsFor(a.tenantId, a.userId))[0];
    expect(view).toMatchObject({ status: "SUCCEEDED", message: "Revue terminée." });
    expect(JSON.stringify(view)).not.toContain("input");
    await markSeen(a.tenantId, a.userId, [j.id]);
    expect(await jobsFor(a.tenantId, a.userId)).toEqual([]);
  });
});
