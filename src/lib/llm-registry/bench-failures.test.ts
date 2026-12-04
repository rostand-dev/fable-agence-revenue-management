import { describe, expect, it } from "vitest";
import { addFailure, FAILURE_LABELS, TASK_LABELS, BENCH_TASKS, type BenchFailures } from "./bench";

describe("causes des échecs du banc", () => {
  it("compte par cause et garde un exemple (200 signes au plus) de la cause la plus fréquente", () => {
    const acc: BenchFailures = { failures: {}, sample: null };
    addFailure(acc, "SCHEMA", "summary : too_small");
    addFailure(acc, "INVALID_JSON", "Aucun objet JSON dans la réponse.");
    addFailure(acc, "INVALID_JSON", "x".repeat(500));
    expect(acc.failures).toEqual({ SCHEMA: 1, INVALID_JSON: 2 });
    expect(acc.sample).toBe("Aucun objet JSON dans la réponse.");
    const long: BenchFailures = { failures: {}, sample: null };
    addFailure(long, "TRUNCATED", "y".repeat(500));
    expect(long.sample?.length).toBe(200);
  });
  it("un libellé en clair existe pour chaque tâche du banc et chaque cause possible", () => {
    for (const t of BENCH_TASKS) expect(TASK_LABELS[t], t).toBeTruthy();
    for (const k of ["INVALID_JSON", "SCHEMA", "TRUNCATED", "PROVIDER_ERROR"]) expect(FAILURE_LABELS[k], k).toBeTruthy();
  });
});
