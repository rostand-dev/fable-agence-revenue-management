import { describe, expect, it } from "vitest";
import { JOBS_DEFAULTS, jobsMaxConcurrency, jobsPollMs, jobsTimeoutSeconds } from "./config";

describe("réglages des tâches en arrière-plan", () => {
  it("valeurs par défaut quand la variable est absente, vide ou invalide", () => {
    for (const v of [undefined, "", " ", "abc", "-1", "1.5", "2 s"]) {
      expect(jobsPollMs({ JOBS_POLL_INTERVAL_MS: v })).toBe(JOBS_DEFAULTS.pollMs);
      expect(jobsMaxConcurrency({ JOBS_MAX_CONCURRENCY: v })).toBe(JOBS_DEFAULTS.maxConcurrency);
      expect(jobsTimeoutSeconds({ JOBS_TIMEOUT_SECONDS: v })).toBe(JOBS_DEFAULTS.timeoutSeconds);
    }
  });
  it("valeurs valides prises telles quelles, hors plage : défaut", () => {
    expect(jobsPollMs({ JOBS_POLL_INTERVAL_MS: "500" })).toBe(500);
    expect(jobsPollMs({ JOBS_POLL_INTERVAL_MS: "100" })).toBe(2000);
    expect(jobsPollMs({ JOBS_POLL_INTERVAL_MS: "60001" })).toBe(2000);
    expect(jobsMaxConcurrency({ JOBS_MAX_CONCURRENCY: "5" })).toBe(5);
    expect(jobsMaxConcurrency({ JOBS_MAX_CONCURRENCY: "0" })).toBe(2);
    expect(jobsMaxConcurrency({ JOBS_MAX_CONCURRENCY: "21" })).toBe(2);
    expect(jobsTimeoutSeconds({ JOBS_TIMEOUT_SECONDS: "600" })).toBe(600);
    expect(jobsTimeoutSeconds({ JOBS_TIMEOUT_SECONDS: "5" })).toBe(300);
  });
});
