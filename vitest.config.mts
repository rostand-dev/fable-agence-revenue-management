import { configDefaults, defineConfig } from "vitest/config";
import path from "node:path";
// Tests purs (sans base de données). Ceux qui exigent PostgreSQL s'appellent *.db.test.ts et se lancent avec `npm run test:db`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "src/**/*.db.test.ts"],
    // Sans isolation : les modules partagés ne sont chargés qu'une fois par processus (tests purs : environ 30 s -> 6 s).
    // Contrepartie : un fichier de test ne doit rien laisser derrière lui (variables d'environnement restaurées sur place, minuteries, état de module).
    isolate: false,
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
