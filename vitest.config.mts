import { configDefaults, defineConfig } from "vitest/config";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Tests purs (sans base de données). Ceux qui exigent PostgreSQL s'appellent *.db.test.ts et se lancent avec `npm run test:db`.
const INCLUDE = ["src/**/*.test.ts", "scripts/**/*.test.ts"];
const EXCLUDE = [...configDefaults.exclude, "**/*.db.test.ts"];

/**
 * Fichiers qui simulent des modules (vi.mock, vi.doMock) : repérés automatiquement et exécutés isolés. Sans isolation, un module chargé
 * à travers une simulation resterait en cache, simulé, pour les fichiers suivants du même processus.
 */
const simulent = (["src", "scripts"] as const).flatMap((dir) =>
  readdirSync(path.join(__dirname, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.test\.ts$/.test(f) && !/\.db\.test\.ts$/.test(f))
    .map((f) => `${dir}/${f.split(path.sep).join("/")}`)
    .filter((f) => /\bvi\.(do)?[mM]ock\(/.test(readFileSync(path.join(__dirname, f), "utf8"))),
);

export default defineConfig({
  test: {
    // Filet commun : variables d'environnement, globales et espions remis en l'état après chaque test.
    unstubEnvs: true,
    unstubGlobals: true,
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: "purs",
          include: INCLUDE,
          exclude: [...EXCLUDE, ...simulent],
          // Sans isolation : les modules partagés ne sont chargés qu'une fois par processus (tests purs : environ 30 s -> 6 s).
          // Contrepartie : un fichier ne doit rien laisser derrière lui. src/test/env-restore.ts rend à chaque fichier les variables
          // d'environnement qu'il avait en entrant ; minuteries simulées et état de module restent à remettre par le test lui-même.
          isolate: false,
          setupFiles: ["./src/test/env-restore.ts"],
        },
      },
      ...(simulent.length ? [{ extends: true, test: { name: "simulations", include: simulent, isolate: true, setupFiles: ["./src/test/env-restore.ts"] } }] : []),
    ],
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
