import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALERT_KINDS } from "@/lib/services/execution-alerts";
import { jobsCatalog } from "./catalog";
import { decideOps, type OpsInput } from "./ops-rules";
import { jobHealth } from "./jobs";
import { EXECUTION_ALERT_RUNBOOKS, opsAlertRunbook, RUNBOOKS, RUNBOOKS_BASE_URL, executionAlertRunbook, runbookUrl } from "./runbooks";

const ROOT = resolve(__dirname, "../../..");
const DIR = join(ROOT, "docs/runbooks");
const read = (f: string) => readFileSync(join(DIR, f), "utf8");

/** Pire cas : tout est en alerte à la fois, pour obtenir toutes les clés que decideOps sait lever. */
function toutesLesAlertes() {
  const now = new Date("2026-12-10T12:00:00Z");
  const jobs = jobsCatalog({}).map((d) => jobHealth(d, { lastOkAt: new Date(+now - 30 * 24 * 3_600_000), lastFinished: null, runningSince: null }, now, new Date(+now - 31 * 24 * 3_600_000)));
  const s: OpsInput = { jobs, ingestion: { pending: 500, abandoned: 50 }, failing: { superhote: 9, pricelabs: 9 }, http5xx: 500 };
  return decideOps(s, new Set()).flatMap((a) => (a.action === "raise" ? [a] : []));
}

describe("runbooks d'incident (US-122)", () => {
  it("chaque runbook référencé existe dans docs/runbooks", () => {
    for (const f of Object.values(RUNBOOKS)) expect(existsSync(join(DIR, `${f}.md`)), `${f}.md`).toBe(true);
  });

  it("aucun fichier de docs/runbooks n'est hors de la table (sinon il n'est lié à aucune alerte ni à l'index)", () => {
    const attendus = new Set(Object.values(RUNBOOKS).map((f) => `${f}.md`));
    for (const f of readdirSync(DIR)) expect(attendus.has(f), f).toBe(true);
  });

  it("les adresses pointent vers GitHub, en .md", () => {
    for (const id of Object.keys(RUNBOOKS) as (keyof typeof RUNBOOKS)[]) {
      const u = runbookUrl(id);
      expect(u.startsWith(RUNBOOKS_BASE_URL)).toBe(true);
      expect(u.startsWith("https://github.com/rostand-dev/fable-agence-revenue-management/blob/main/docs/runbooks/")).toBe(true);
      expect(u.endsWith(".md")).toBe(true);
    }
  });

  it("toute alerte d'exploitation que decideOps peut lever a son runbook propre (pas l'index)", () => {
    const levees = toutesLesAlertes();
    // 6 tâches + file d'ingestion + 2 intégrations + 5xx
    expect(levees.length).toBe(jobsCatalog({}).length + 4);
    for (const a of levees) {
      const id = opsAlertRunbook({ dedupeKey: a.key, kind: a.kind });
      expect(id, a.key).not.toBe("index");
      expect(existsSync(join(DIR, `${RUNBOOKS[id]}.md`)), a.key).toBe(true);
    }
  });

  it("chaque type d'alerte d'exécution a son runbook propre", () => {
    for (const k of Object.keys(ALERT_KINDS)) {
      expect(EXECUTION_ALERT_RUNBOOKS[k], k).toBeDefined();
      expect(executionAlertRunbook(k), k).not.toBe("index");
    }
    for (const k of Object.keys(EXECUTION_ALERT_RUNBOOKS)) expect(k in ALERT_KINDS, `${k} n'existe plus`).toBe(true);
  });

  it("une clé inconnue renvoie à l'index plutôt qu'à une page inexistante", () => {
    expect(opsAlertRunbook({ dedupeKey: "inconnue", kind: "AUTRE" })).toBe("index");
    expect(executionAlertRunbook("AUTRE")).toBe("index");
  });

  it("le repli par type couvre les alertes de test (clé libre) ", () => {
    expect(opsAlertRunbook({ dedupeKey: "e2e:x", kind: "JOB_LATE" })).toBe("tacheEnRetard");
    expect(opsAlertRunbook({ dedupeKey: "e2e:x", kind: "HTTP_5XX" })).toBe("application");
  });

  it("chaque runbook suit le plan commun", () => {
    const plan = ["Symptômes et détection", "Diagnostic pas à pas", "Mitigation", "Retour à la normale et vérification", "Communication", "Post-mortem", "Manques constatés"];
    for (const f of Object.values(RUNBOOKS)) {
      if (f === "README" || f === "modele-post-mortem") continue;
      const t = read(`${f}.md`);
      for (const h of plan) expect(new RegExp(`^## .*${h}`, "m").test(t), `${f}.md : « ${h} »`).toBe(true);
    }
    expect(read("README.md")).toMatch(/^## .*Manques/m);
    expect(read("modele-post-mortem.md")).toMatch(/^## .*Manques constatés/m);
  });

  it("l'index renvoie à chaque runbook", () => {
    const idx = read("README.md");
    for (const f of Object.values(RUNBOOKS)) if (f !== "README") expect(idx.includes(`${f}.md`), f).toBe(true);
  });

  it("les liens relatifs entre documents ne sont pas cassés", () => {
    for (const f of readdirSync(DIR)) {
      const t = read(f);
      for (const m of t.matchAll(/\]\((?!https?:|#|mailto:)([^)\s#]+)(#[^)]*)?\)/g)) {
        const cible = resolve(dirname(join(DIR, f)), m[1]);
        expect(existsSync(cible), `${f} -> ${m[1]}`).toBe(true);
      }
    }
  });

  it("les chemins du dépôt cités entre accents graves existent (docs/rgpd : PR #161 pas encore fusionnée)", () => {
    for (const f of readdirSync(DIR)) {
      for (const m of read(f).matchAll(/`((?:src|scripts|docs|drizzle|e2e)\/[A-Za-z0-9_./\-[\]()]+?)`/g)) {
        const p = m[1].replace(/[.,;:]+$/, "");
        if (p.startsWith("docs/rgpd/") || p.includes("<") || p.includes("*") || p.endsWith("/")) continue;
        expect(existsSync(join(ROOT, p)), `${f} : ${p}`).toBe(true);
      }
    }
  });
});
