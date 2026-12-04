import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { FALLBACK_LABEL, openBudget, runAgentTask } from "../agents/runner";
import { reportFacts, reportSchema, reportText, type ReportOut } from "../agents/reporting";
import { checkNarrative, draftNarrative, type ReportSnapshot } from "../reports/monthly";

/**
 * Théo rédige le brouillon du bilan mensuel (via l'exécuteur d'agent : prompt versionné, routeur, budget, trace, repli).
 * Le modèle ne reçoit que les faits de l'instantané ; son texte repasse par `checkNarrative`, comme tout texte du rapport.
 * Sans clé, sans budget, en cas de panne ou de sortie refusée : le texte par règles (`draftNarrative`), exactement comme avant.
 */
export type ComposedReport = { narrative: string; mode: "LLM" | "DETERMINISTIC"; model: string | null; reason: string | null; run: typeof schema.agentRuns.$inferInsert | null };

export async function composeReportNarrative(tenantId: string, snapshot: ReportSnapshot, now: Date = new Date()): Promise<ComposedReport> {
  const rules = draftNarrative(snapshot);
  const out = await runAgentTask<ReportOut>({
    budget: await openBudget(tenantId, now), agentId: "reporting", operation: "draftReport", prompt: "reporting.monthly_report", schema: reportSchema(snapshot),
    user: "Faits certifiés du rapport :\n" + reportFacts(snapshot),
    summary: ({ mode, reason }) => `Brouillon du rapport de ${snapshot.month} (${snapshot.property.name}) ${mode === "LLM" ? "rédigé" : "composé par règles" + (reason && reason !== "NO_PROVIDER" ? " (repli : " + FALLBACK_LABEL[reason] + ")" : "")}.`,
    fallback: () => ({ paragraphs: rules.split("\n\n") }),
  });
  // une trace n'existe que si un modèle était en jeu : sans clé, aucune ligne (comportement inchangé)
  const run = out.reason === "NO_PROVIDER" ? null : out.run;
  if (out.mode === "LLM") {
    const text = reportText(out.data), check = checkNarrative(text, snapshot);
    if (check.ok) return { narrative: check.text, mode: "LLM", model: out.run.model ?? null, reason: null, run };
  }
  return { narrative: rules, mode: "DETERMINISTIC", model: null, reason: out.reason ?? (out.mode === "LLM" ? "INVALID_OUTPUT" : null), run: out.mode === "LLM" && run ? { ...run, mode: "DETERMINISTIC", fallbackReason: "INVALID_OUTPUT" } : run };
}

export const narrativeHash = (text: string): string => createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);

export type DraftProvenance = { mode: "LLM" | "DETERMINISTIC"; model: string | null; reason: string | null };
/**
 * Comment le texte actuel du brouillon a été rédigé : la trace de Théo dont l'empreinte est celle du texte affiché.
 * Un texte régénéré sans modèle, retouché puis ramené aux règles, ou concurrent d'une autre régénération ne reprend donc jamais la provenance d'un autre texte ; null alors.
 */
export async function getDraftProvenance(tenantId: string, r: { propertyId: string; month: string; narrative: string }): Promise<DraftProvenance | null> {
  const [x] = await db.select({ mode: schema.agentRuns.mode, model: schema.agentRuns.model, reason: schema.agentRuns.fallbackReason }).from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.tenantId, tenantId), eq(schema.agentRuns.agentId, "reporting"), eq(schema.agentRuns.operation, "draftReport"),
      sql`${schema.agentRuns.trace}->>'propertyId' = ${r.propertyId}`, sql`${schema.agentRuns.trace}->>'month' = ${r.month}`, sql`${schema.agentRuns.trace}->>'narrativeHash' = ${narrativeHash(r.narrative)}`))
    .orderBy(desc(schema.agentRuns.createdAt)).limit(1);
  return x ? { mode: x.mode === "LLM" ? "LLM" : "DETERMINISTIC", model: x.model, reason: x.reason } : null;
}
