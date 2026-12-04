import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { startFakeLlmServer, type FakeLlmServer } from "@/lib/agents/fake-llm-server";
import { e2eFakeReply } from "@/lib/agents/fake-llm-responder";
import { openBudget } from "@/lib/agents/runner";
import { addDays, todayISO } from "@/lib/dates";
import { lastMonths } from "@/lib/engine/metrics";
import type { Candidate } from "@/lib/engine/types";
import type { Role } from "@/lib/rbac";
import { draftNarrative } from "@/lib/reports/monthly";
import { makeTenant } from "@/test/db";
import { setOwnerKey } from "@/test/llm-keys";
import * as D from "./decisions";
import { getMeasurementOfAction } from "./experiments";
import { getDraftProvenance } from "./report-narrative";
import { certifyReport, draftReport, getReport, ReportError, saveReport } from "./reports";
import { seedDemo } from "./seed";

/**
 * Théo : branchement du modèle de langage (bilan mensuel et lecture des mesures), sur base réelle et faux serveur de modèle.
 * Invariants : les chiffres certifiés, le résultat classé et l'action ne changent jamais ; sans clé ou sur sortie refusée, comportement d'avant.
 */
type T = Awaited<ReturnType<typeof makeTenant>>;
let t: T, srv: FakeLlmServer, propertyId: string;
let mode: "ok" | "invent" | "causal" | "down" = "ok";
const as = (role: Role) => ({ ...t.actor, role });
const MONTHS = lastMonths(todayISO(), 4);
const isReport = (r: { system: string }) => r.system.includes("brouillon du bilan mensuel");
const isReading = (r: { system: string }) => r.system.includes("lecture d'une mesure d'action");
const respond = (req: Parameters<typeof e2eFakeReply>[0]) => {
  if (mode === "down" && (isReport(req) || isReading(req))) return { status: 529 };
  if (mode === "invent" && isReport(req)) return JSON.stringify({ paragraphs: ["Le revenu net a atteint 987 654 € ce mois-ci, tendance croissante.", "Les autres chiffres suivent la même évolution dans les faits.", "Contribution non calculée. Écart à l'objectif inconnu."] });
  if (mode === "invent" && isReading(req)) return JSON.stringify({ reading: "Le résultat est positif : 4 721 nuits de plus, sans période témoin, ce qui ne prouve pas la cause." });
  if (mode === "causal" && isReading(req)) return JSON.stringify({ reading: "Le résultat est positif grâce à l'action, sans période témoin ni preuve de cause établie." });
  return e2eFakeReply(req);
};
const runs = (op: string) => db.select().from(schema.agentRuns).where(and(eq(schema.agentRuns.tenantId, t.tenantId), eq(schema.agentRuns.agentId, "reporting"), eq(schema.agentRuns.operation, op)));
const clearRuns = () => db.delete(schema.agentRuns).where(and(eq(schema.agentRuns.tenantId, t.tenantId), eq(schema.agentRuns.agentId, "reporting")));
const reportCalls = () => srv.requests.filter(isReport).length;

beforeAll(async () => {
  srv = await startFakeLlmServer(respond); t = await makeTenant("theo"); await seedDemo(t.tenantId);
  propertyId = (await db.select().from(schema.properties).where(eq(schema.properties.tenantId, t.tenantId)))[0].id;
}, 180_000);
afterAll(async () => { await srv.close(); });
beforeEach(async () => { process.env.ANTHROPIC_API_BASE = srv.url; await setOwnerKey(t.tenantId); mode = "ok"; srv.requests.length = 0; });
afterEach(() => { delete process.env.ANTHROPIC_API_BASE; });

describe("Théo : brouillon du bilan mensuel", () => {
  it("sans clé de modèle : texte par règles identique à avant, aucun appel, aucune trace", async () => {
    await setOwnerKey(t.tenantId, null); await clearRuns();
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[0]);
    expect(r.narrative).toBe(draftNarrative(r.snapshot));
    expect(reportCalls()).toBe(0);
    expect(await runs("draftReport")).toHaveLength(0);
    expect(await getDraftProvenance(t.tenantId, r)).toBeNull();
  });

  it("régénéré sans clé après un brouillon rédigé par Théo : la provenance de l'ancien texte n'est pas reprise", async () => {
    await clearRuns();
    const first = await draftReport(as("OWNER"), propertyId, MONTHS[2]);
    expect(await getDraftProvenance(t.tenantId, first)).toMatchObject({ mode: "LLM" });
    await setOwnerKey(t.tenantId, null);
    const again = await draftReport(as("OWNER"), propertyId, MONTHS[2], { replaceEdits: true });
    expect(again.narrative).toBe(draftNarrative(again.snapshot));
    expect(await getDraftProvenance(t.tenantId, again)).toBeNull();
  });

  it("avec clé : texte rédigé par le modèle, chiffres certifiés intacts, trace rattachée au rapport, audit qui le dit", async () => {
    await clearRuns();
    const before = await draftReport(as("OWNER"), propertyId, MONTHS[1]);
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[1], { replaceEdits: true });
    expect(r.id).toBe(before.id);
    expect(r.narrative).not.toBe(draftNarrative(r.snapshot));
    expect(r.snapshot.kpis).toEqual(before.snapshot.kpis);
    expect(r.edited).toBe(false);
    const [run] = await runs("draftReport");
    expect(run).toMatchObject({ promptId: "reporting.monthly_report", promptVersion: "2026-12-v1", provider: "anthropic", mode: "LLM", opportunityId: null });
    expect((run.trace as any).narrativeHash).toBeTruthy();
    expect(await getDraftProvenance(t.tenantId, r)).toMatchObject({ mode: "LLM" });
    const a = await db.execute(sql`select summary, payload from audit_events where tenant_id = ${t.tenantId} and type = ${"report.drafted"} and entity_id = ${r.id} order by created_at desc limit 1`) as { rows: { summary: string; payload: any }[] };
    expect(a.rows[0].summary).toMatch(/rédigé par Théo/);
    expect(a.rows[0].payload.writtenBy).toBe("LLM");
  });

  it("le texte du modèle est relu comme tout texte du rapport : enregistré tel quel il n'est pas « retouché », et il se certifie", async () => {
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[2]);
    expect(r.narrative).not.toBe(draftNarrative(r.snapshot));
    const saved = await saveReport(as("OWNER"), r.id, r.narrative);
    expect(saved.edited).toBe(false);
    const certified = await certifyReport(as("OWNER"), r.id, r.narrative);
    expect(certified.status).toBe("CERTIFIED");
    expect(certified.narrative).toBe(r.narrative);
  });

  it("une retouche de la personne reste une retouche ; revenir au texte par règles l'annule", async () => {
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[3]);
    const edited = await saveReport(as("OWNER"), r.id, r.narrative + "\n\nNote de relecture sans chiffre.");
    expect(edited.edited).toBe(true);
    expect((await saveReport(as("OWNER"), r.id, edited.narrative)).edited).toBe(true);
    expect((await saveReport(as("OWNER"), r.id, draftNarrative(r.snapshot))).edited).toBe(false);
  });

  it("brouillon retouché : régénérer sans confirmation est refusé AVANT tout appel au modèle", async () => {
    await saveReport(as("OWNER"), (await getReportOf(MONTHS[3])).id, draftNarrative((await getReportOf(MONTHS[3])).snapshot) + "\n\nAjout manuel sans chiffre.");
    srv.requests.length = 0;
    const e = await draftReport(as("OWNER"), propertyId, MONTHS[3]).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(ReportError);
    expect((e as ReportError).code).toBe("CONFLICT");
    expect(reportCalls()).toBe(0);
  });

  it("sortie refusée (nombre inventé) : texte par règles, trace de repli INVALID_OUTPUT, rien d'inventé dans le rapport", async () => {
    mode = "invent"; await clearRuns();
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[0], { replaceEdits: true });
    expect(r.narrative).toBe(draftNarrative(r.snapshot));
    expect(r.narrative).not.toMatch(/987/);
    const [run] = await runs("draftReport");
    expect(run).toMatchObject({ mode: "DETERMINISTIC", fallbackReason: "INVALID_OUTPUT" });
    expect(await getDraftProvenance(t.tenantId, r)).toMatchObject({ mode: "DETERMINISTIC", reason: "INVALID_OUTPUT" });
  });

  it("fournisseur en panne : la préparation du rapport n'est jamais bloquée", async () => {
    mode = "down";
    const r = await draftReport(as("OWNER"), propertyId, MONTHS[0], { replaceEdits: true });
    expect(r.narrative).toBe(draftNarrative(r.snapshot));
    expect((await runs("draftReport")).at(-1)).toMatchObject({ mode: "DETERMINISTIC", fallbackReason: "PROVIDER_ERROR" });
  });

  it("isolation : un autre espace ne voit ni le rapport ni sa provenance", async () => {
    const other = await makeTenant("theo-autre");
    const r = await getReportOf(MONTHS[0]);
    expect(await getReport(other.tenantId, r.id)).toBeNull();
    expect(await getDraftProvenance(other.tenantId, r)).toBeNull();
  });
});
const getReportOf = async (month: string) => {
  const [row] = await db.select().from(schema.monthlyReports).where(and(eq(schema.monthlyReports.tenantId, t.tenantId), eq(schema.monthlyReports.month, month)));
  return (await getReport(t.tenantId, row.id))!;
};

describe("Théo : lecture d'une mesure", () => {
  const used = new Set<string>();
  async function approveOne(): Promise<string> {
    const opps = await db.select().from(schema.opportunities).where(and(eq(schema.opportunities.tenantId, t.tenantId), eq(schema.opportunities.status, "OPEN")));
    for (const o of opps) {
      if (used.has(o.id)) continue;
      const i = (o.candidates as Candidate[]).findIndex((c) => c.type !== "NO_ACTION" && c.audit.verdict !== "REJECT" && c.executionMode === "API_PRICELABS");
      if (i < 0) continue;
      await D.approve(as("OWNER"), o.id, i, "Validé après relecture du dossier.");
      used.add(o.id);
      return (await db.select().from(schema.revenueActions).where(eq(schema.revenueActions.opportunityId, o.id)))[0].id;
    }
    throw new Error("aucune option approuvable dans la démonstration");
  }
  async function toMeasuring(id: string) {
    await D.execute(as("OWNER"), id); await D.verify(as("OWNER"), id);
    await db.update(schema.revenueActions).set({ measureDueAt: addDays(todayISO(), -1) }).where(eq(schema.revenueActions.id, id));
  }
  const action = async (id: string) => (await db.select().from(schema.revenueActions).where(eq(schema.revenueActions.id, id)))[0];
  let a1: string, a2: string;
  beforeAll(async () => { a1 = await approveOne(); a2 = await approveOne().catch(() => a1); await toMeasuring(a1); }, 120_000);

  it("sans budget (appel hors revue) ou sans clé : aucune lecture, mesure inchangée, aucune trace", async () => {
    await setOwnerKey(t.tenantId, null); await clearRuns();
    expect(await D.measureDueActions(t.tenantId, todayISO(), await openBudget(t.tenantId))).toBeGreaterThanOrEqual(1);
    const a = await action(a1);
    expect(a.status).toBe("CLOSED");
    expect(a.measurement.reading).toBeUndefined();
    expect(await runs("readMeasure")).toHaveLength(0);
  });

  it("avec clé : lecture ajoutée APRÈS la clôture, résultat et interprétation par règles intacts, trace de la revue", async () => {
    expect(a2, "la démonstration doit offrir au moins deux options approuvables").not.toBe(a1);
    await toMeasuring(a2);
    await clearRuns();
    await D.measureDueActions(t.tenantId, todayISO(), await openBudget(t.tenantId));
    const a = await action(a2), m = (await getMeasurementOfAction(t.tenantId, a2))!;
    expect(a.status).toBe("CLOSED");
    expect(a.measurement.reading.text).toMatch(/période témoin/);
    expect(a.measurement.reading).toMatchObject({ promptVersion: "2026-12-v1" });
    expect(a.measurement.outcome).toBe(m.outcome);
    expect(a.measurement.interpretation).toBe(m.interpretation);
    expect(a.measurement.incrementalCents).toBeNull();
    const [run] = await runs("readMeasure");
    expect(run).toMatchObject({ promptId: "reporting.measure_reading", mode: "LLM" });
    expect(run.opportunityId).toBe(a.opportunityId);
  });

  for (const bad of ["invent", "causal", "down"] as const) it(`lecture refusée (${bad}) : aucune lecture, la mesure et la clôture ne bougent pas`, async () => {
    mode = bad;
    const id = await approveOne();
    await toMeasuring(id); await clearRuns();
    await D.measureDueActions(t.tenantId, todayISO(), await openBudget(t.tenantId));
    const a = await action(id);
    expect(a.status).toBe("CLOSED");
    expect(a.measurement.reading).toBeUndefined();
    expect(["INVALID_OUTPUT", "PROVIDER_ERROR"]).toContain((await runs("readMeasure"))[0].fallbackReason);
    expect(a.measurement.outcome).toBe((await getMeasurementOfAction(t.tenantId, id))!.outcome);
  });
});
