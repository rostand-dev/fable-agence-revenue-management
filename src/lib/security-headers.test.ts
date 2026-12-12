import { describe, expect, it } from "vitest";
// @ts-expect-error fichier .mjs sans types
import nextConfig from "../../next.config.mjs";

// Audit SEC-002 : chaque page de l'application porte les en-têtes de protection (cadrage, type MIME, Referer, capteurs, HSTS).
describe("en-têtes de sécurité globaux", () => {
  it("la règle /:path* pose les six en-têtes", async () => {
    const rules: { source: string; headers: { key: string; value: string }[] }[] = await nextConfig.headers();
    const all = rules.find((r) => r.source === "/:path*");
    expect(all).toBeTruthy();
    const h = Object.fromEntries(all!.headers.map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Permissions-Policy"]).toContain("camera=()");
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=\d{7,}/);
  });
  it("les pages à jeton dans l'URL gardent no-referrer APRÈS la règle globale (la dernière règle l'emporte)", async () => {
    const rules: { source: string; headers: { key: string; value: string }[] }[] = await nextConfig.headers();
    const iAll = rules.findIndex((r) => r.source === "/:path*");
    for (const source of ["/reinitialisation/:path*", "/confirmation/:path*", "/mot-de-passe-oublie"]) {
      const i = rules.findIndex((r) => r.source === source);
      expect(i, source).toBeGreaterThan(iAll);
      expect(rules[i].headers.find((x) => x.key === "Referrer-Policy")?.value).toBe("no-referrer");
    }
  });
});
