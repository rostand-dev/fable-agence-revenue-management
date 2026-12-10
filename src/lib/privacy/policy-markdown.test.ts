import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isProtectedDemoAccount } from "./account-guard";
import { parseInline, parsePolicy, slugOf } from "./policy-markdown";
import { renderPolicyModule } from "./policy-module";

describe("analyse du Markdown de la politique", () => {
  it("reconnaît titres, paragraphes, listes, citations et tableaux", () => {
    const b = parsePolicy("# Titre\n\nUn **gras** et `code`.\nSuite.\n\n- a\n- b\n\n> note\n\n| A | B |\n|---|---|\n| 1 | 2 |\n");
    expect(b.map((x) => x.t)).toEqual(["h", "p", "ul", "quote", "table"]);
    expect(b[1]).toMatchObject({ inline: [{ t: "text" }, { t: "strong", v: "gras" }, { t: "text" }, { t: "code", v: "code" }, { t: "text", v: ". Suite." }] });
    expect(b[4]).toMatchObject({ t: "table" });
  });
  it("ne garde que les liens sûrs", () => {
    expect(parseInline("[x](https://a.fr)")[0]).toMatchObject({ t: "link", href: "https://a.fr" });
    expect(parseInline("[x](javascript:alert(1))").some((i) => i.t === "link")).toBe(false);
    expect(parseInline("[x](autre.md)").some((i) => i.t === "link")).toBe(false);
  });
  it("produit des ancres stables", () => expect(slugOf("Durées de conservation !")).toBe("durees-de-conservation"));
});

describe("page publique générée", () => {
  it("policy.generated.ts est à jour avec docs/rgpd/politique-de-confidentialite.md (sinon : npm run docs:privacy)", () => {
    const actual = readFileSync(resolve(__dirname, "policy.generated.ts"), "utf8");
    expect(actual, "Régénérez la page avec : npm run docs:privacy").toBe(renderPolicyModule(resolve(__dirname, "../../..")));
  });
});

describe("compte de démonstration protégé", () => {
  it("refuse la démo en lecture seule et le compte de démonstration activé, pas les autres", () => {
    expect(isProtectedDemoAccount("a@b.fr", { DEMO_READONLY: "true" })).toBe(true);
    expect(isProtectedDemoAccount("Demo@B.fr", { DEMO_ACCOUNT_ENABLED: "true", DEMO_ACCOUNT_EMAIL: "demo@b.fr" })).toBe(true);
    expect(isProtectedDemoAccount("demo@b.fr", { DEMO_ACCOUNT_ENABLED: "false", DEMO_ACCOUNT_EMAIL: "demo@b.fr" })).toBe(false);
    expect(isProtectedDemoAccount("x@b.fr", { DEMO_ACCOUNT_ENABLED: "true", DEMO_ACCOUNT_EMAIL: "demo@b.fr" })).toBe(false);
    expect(isProtectedDemoAccount("x@b.fr", {})).toBe(false);
  });
});
