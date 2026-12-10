/** Génère src/lib/privacy/policy.generated.ts depuis docs/rgpd/politique-de-confidentialite.md. Usage : npm run docs:privacy */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderPolicyModule } from "../src/lib/privacy/policy-module";

const target = resolve(__dirname, "../src/lib/privacy/policy.generated.ts");
writeFileSync(target, renderPolicyModule());
console.log("Écrit : " + target);
