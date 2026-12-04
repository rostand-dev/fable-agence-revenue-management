/**
 * Résumé des tests E2E pour la page d'une exécution GitHub Actions : les 20 tests les plus lents et les tests instables
 * (échec puis réussite à la relance), pour repérer ce qui ralentit ou fragilise la CI avant que cela ne s'accumule.
 *
 * Entrée : rapport JSON de Playwright (chemin en argument, par défaut playwright-report.json).
 * Sortie : Markdown ajouté au fichier GITHUB_STEP_SUMMARY (affiché sur la page de l'exécution), sinon sur la sortie standard.
 * N'échoue jamais : un résumé manquant ne doit pas faire échouer la CI.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

type Result = { duration: number; status: string; retry: number };
type Test = { projectName: string; status: string; results: Result[] };
type Spec = { title: string; file: string; line: number; tests: Test[] };
type Suite = { title?: string; specs?: Spec[]; suites?: Suite[] };
type Report = { suites?: Suite[] };

export type Ligne = { titre: string; lieu: string; projet: string; duree: number; statut: string; essais: number };

export function lignes(report: Report): Ligne[] {
  const out: Ligne[] = [];
  // `parents` : titres des describe englobants (« Version complète », « Sur téléphone »), pour distinguer deux tests de même titre.
  const visit = (s: Suite, parents: string[]) => {
    for (const spec of s.specs ?? []) for (const t of spec.tests) {
      if (t.status === "skipped" || t.results.length === 0) continue;
      out.push({ titre: [...parents, spec.title].join(" › "), lieu: `${spec.file}:${spec.line}`, projet: t.projectName, duree: t.results.reduce((n, r) => n + r.duration, 0), statut: t.status, essais: t.results.length });
    }
    (s.suites ?? []).forEach((sub) => visit(sub, sub.title ? [...parents, sub.title] : parents));
  };
  // premier niveau : un fichier (son titre est le nom du fichier, déjà dans la colonne « Fichier »)
  (report.suites ?? []).forEach((f) => visit(f, []));
  return out;
}

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const cellule = (t: string) => t.slice(0, 110).replace(/\s+/g, " ").replace(/\|/g, "\\|");

export function resume(report: Report, top = 20): string {
  const all = lignes(report);
  const total = all.reduce((n, l) => n + l.duree, 0);
  const lents = [...all].sort((a, b) => b.duree - a.duree).slice(0, top);
  const instables = all.filter((l) => l.statut === "flaky");
  const md = [
    "## Tests E2E : durées",
    "",
    `${all.length} tests exécutés, ${sec(total)} de temps cumulé (somme des tests, tous morceaux et navigateurs confondus).`,
    "",
    `### Les ${lents.length} plus lents`,
    "",
    "| Durée | Largeur | Test | Fichier |",
    "|---:|---|---|---|",
    ...lents.map((l) => `| ${sec(l.duree)} | ${l.projet} | ${cellule(l.titre)} | \`${l.lieu}\` |`),
    "",
    `### Tests instables (réussis seulement à la relance) : ${instables.length}`,
    "",
    ...(instables.length
      ? ["| Largeur | Test | Fichier |", "|---|---|---|", ...instables.map((l) => `| ${l.projet} | ${cellule(l.titre)} | \`${l.lieu}\` |`)]
      : ["Aucun."]),
    "",
  ];
  return md.join("\n");
}

if (process.argv[1]?.endsWith("ci-resume-e2e.ts")) {
  try {
    const path = process.argv[2] ?? "playwright-report.json";
    if (!existsSync(path)) { console.log(`Résumé E2E : ${path} absent, rien à résumer.`); process.exit(0); }
    const md = resume(JSON.parse(readFileSync(path, "utf8")) as Report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); else console.log(md);
  } catch (e) {
    console.log(`Résumé E2E impossible : ${(e as Error).message}`);
  }
}
