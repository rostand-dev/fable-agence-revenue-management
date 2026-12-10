import { describe, expect, it } from "vitest";
import { count5xx, record5xx, reset5xx } from "./http-errors";
import { jobHealth, type JobDef } from "./jobs";
import { decideOps, OPS_THRESHOLDS, overallLevel, type OpsInput } from "./ops-rules";

const MIN = 60_000, NOW = new Date("2026-12-10T12:00:00Z"), BOOT = new Date("2026-11-01T00:00:00Z");
const ago = (ms: number) => new Date(+NOW - ms);
const job = (name: JobDef["name"], lastOkMin: number | null, o: Partial<JobDef> = {}) =>
  jobHealth({ name, label: `Tâche ${name}`, everyMs: 5 * MIN, enabled: true, critical: name === "scheduler", ...o }, { lastOkAt: lastOkMin === null ? null : ago(lastOkMin * MIN), lastFinished: null, runningSince: null }, NOW, BOOT);
const healthy = (): OpsInput => ({ jobs: [job("scheduler", 3), job("ops-watch", 2)], ingestion: { pending: 0, abandoned: 0 }, failing: { superhote: 0, pricelabs: 0 }, http5xx: 0 });
const keys = (a: ReturnType<typeof decideOps>) => a.map((x) => `${x.action}:${x.key}`);

describe("règles des alertes d'exploitation (US-120)", () => {
  it("rien à faire quand tout va bien et qu'aucune alerte n'est ouverte", () => {
    expect(decideOps(healthy(), new Set())).toEqual([]);
    expect(overallLevel(healthy())).toBe("ok");
  });
  it("tâche en retard : une alerte par tâche, critique pour une tâche critique", () => {
    const s = healthy(); s.jobs = [job("scheduler", 40), job("llm-sync", 3)];
    const a = decideOps(s, new Set());
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: "raise", key: "job:scheduler", kind: "JOB_LATE", severity: "CRITICAL" });
    expect((a[0] as { detail: string }).detail).toContain("40 min");
    const s2 = healthy(); s2.jobs = [job("execution-notify", 40, { critical: false })];
    expect((decideOps(s2, new Set())[0] as { severity: string }).severity).toBe("WARNING");
    expect(overallLevel(s)).toBe("critical");
  });
  it("tâche revenue à l'heure : l'alerte ouverte se résout, une tâche désactivée aussi", () => {
    const open = new Set(["job:scheduler", "job:llm-sync"]);
    const s = healthy(); s.jobs = [job("scheduler", 3), job("llm-sync", null, { enabled: false })];
    expect(keys(decideOps(s, open))).toEqual(["resolve:job:scheduler", "resolve:job:llm-sync"]);
  });
  it("file d'ingestion : seuil d'ouverture, hystérésis, résolution", () => {
    const at = (pending: number): OpsInput => ({ ...healthy(), ingestion: { pending, abandoned: 2 } });
    expect(decideOps(at(OPS_THRESHOLDS.ingestionOpenAt - 1), new Set())).toEqual([]);
    expect(keys(decideOps(at(OPS_THRESHOLDS.ingestionOpenAt), new Set()))).toEqual(["raise:ingestion-queue"]);
    const open = new Set(["ingestion-queue"]);
    // entre les deux seuils, l'alerte ouverte reste ouverte (ni relevée à nouveau ni résolue)…
    expect(decideOps(at(15), open)).toEqual([]);
    // …et elle se résout en dessous du seuil bas
    expect(keys(decideOps(at(OPS_THRESHOLDS.ingestionResolveAt), open))).toEqual(["resolve:ingestion-queue"]);
    expect(overallLevel(at(25))).toBe("warning");
  });
  it("intégration en échec répété : seulement à partir de plusieurs logements, par fournisseur", () => {
    const f = (superhote: number, pricelabs: number): OpsInput => ({ ...healthy(), failing: { superhote, pricelabs } });
    expect(decideOps(f(1, 1), new Set())).toEqual([]);
    expect(keys(decideOps(f(2, 5), new Set()))).toEqual(["raise:integration:superhote", "raise:integration:pricelabs"]);
    expect(keys(decideOps(f(0, 3), new Set(["integration:superhote", "integration:pricelabs"])))).toEqual(["resolve:integration:superhote", "raise:integration:pricelabs"]);
    // le détail ne cite ni nom de logement ni de propriétaire : un nombre et le fournisseur
    const d = (decideOps(f(4, 0), new Set())[0] as { detail: string; title: string });
    expect(d.title).toContain("SuperHote"); expect(d.detail).toMatch(/^4 logements ont/);
  });
  it("5xx en rafale : seuil, hystérésis, résolution", () => {
    const e = (n: number): OpsInput => ({ ...healthy(), http5xx: n });
    expect(decideOps(e(OPS_THRESHOLDS.http5xxOpenAt - 1), new Set())).toEqual([]);
    expect(keys(decideOps(e(OPS_THRESHOLDS.http5xxOpenAt), new Set()))).toEqual(["raise:http-5xx"]);
    expect(decideOps(e(5), new Set(["http-5xx"]))).toEqual([]);
    expect(keys(decideOps(e(2), new Set(["http-5xx"])))).toEqual(["resolve:http-5xx"]);
  });
  it("une alerte déjà ouverte est relevée à chaque passage (rafraîchit son détail, sans doublon : l'unicité est en base)", () => {
    const s = healthy(); s.jobs = [job("scheduler", 40)];
    expect(keys(decideOps(s, new Set(["job:scheduler"])))).toEqual(["raise:job:scheduler"]);
  });
});

describe("compteur de 5xx en mémoire", () => {
  it("compte dans la fenêtre glissante seulement", () => {
    reset5xx();
    record5xx(new Date(+NOW - 10 * MIN)); record5xx(new Date(+NOW - 4 * MIN)); record5xx(new Date(+NOW - MIN)); record5xx(NOW);
    expect(count5xx(5 * MIN, NOW)).toBe(3);
    expect(count5xx(30 * 1000, NOW)).toBe(1);
    reset5xx(); expect(count5xx(5 * MIN, NOW)).toBe(0);
  });
});
