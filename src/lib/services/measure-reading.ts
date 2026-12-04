import { FALLBACK_LABEL, runAgentTask, type AgentBudget } from "../agents/runner";
import { measureFacts, measureReadingSchema, type MeasureFacts, type ReadingOut } from "../agents/reporting";

/**
 * Lecture d'une mesure d'action par Théo (via l'exécuteur d'agent : prompt versionné, routeur, budget, trace, repli).
 * Elle s'ajoute à l'interprétation par règles, qui reste la référence : elle ne requalifie jamais le résultat et n'attribue aucun effet.
 * Sans modèle, en cas de panne ou de sortie refusée : aucune lecture ajoutée (`reading: null`), l'interprétation par règles s'affiche seule.
 */
export type MeasureReading = { reading: { text: string; model: string | null; promptVersion: string | null } | null; run: Awaited<ReturnType<typeof runAgentTask<ReadingOut>>>["run"] | null };

export async function readMeasurement(budget: AgentBudget, opportunityId: string, m: MeasureFacts): Promise<MeasureReading> {
  const out = await runAgentTask<ReadingOut>({
    budget, agentId: "reporting", opportunityId, operation: "readMeasure", prompt: "reporting.measure_reading", schema: measureReadingSchema(m),
    user: "Mesure à lire :\n" + measureFacts(m),
    summary: ({ mode, reason }) => `Lecture de la mesure ${mode === "LLM" ? "rédigée" : "non rédigée" + (reason && reason !== "NO_PROVIDER" ? " (repli : " + FALLBACK_LABEL[reason] + ")" : ", interprétation par règles seule")}.`,
    fallback: () => ({ reading: m.interpretation }),
  });
  const run = out.reason === "NO_PROVIDER" ? null : out.run;
  return out.mode === "LLM" ? { reading: { text: out.data.reading.trim(), model: out.run.model ?? null, promptVersion: out.run.promptVersion ?? null }, run } : { reading: null, run };
}
