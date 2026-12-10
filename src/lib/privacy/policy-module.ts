import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parsePolicy } from "./policy-markdown";

/** Contenu du module généré : les blocs de la politique, d'après le document source (voir policy-markdown.ts). */
export function renderPolicyModule(root = process.cwd()): string {
  const md = readFileSync(resolve(root, "docs/rgpd/politique-de-confidentialite.md"), "utf8");
  return [
    "// FICHIER GÉNÉRÉ par `npm run docs:privacy` depuis docs/rgpd/politique-de-confidentialite.md : ne pas modifier à la main.",
    'import type { Block } from "./policy-markdown";',
    "",
    `export const POLICY_BLOCKS: Block[] = ${JSON.stringify(parsePolicy(md), null, 2)};`,
    "",
  ].join("\n");
}
