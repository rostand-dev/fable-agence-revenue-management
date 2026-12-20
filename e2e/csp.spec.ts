import { expect, test, type Page } from "@playwright/test";

/**
 * CSP à nonce (audit SEC-002, src/lib/csp.ts) : la politique est posée à chaque page, les scripts de Next.js et celui de l'écran de démarrage portent le nonce
 * (aucune violation, la page s'hydrate), et un script injecté sans nonce est refusé. Bureau et téléphones : même politique, mêmes pages.
 */

/** Relève les violations de CSP du navigateur (événement « securitypolicyviolation ») avant tout script de la page. */
async function surveillerViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} : ${e.blockedURI || "inline"} ${e.sourceFile ?? ""}`));
  });
}
/** React a pris la main sur la page : ses scripts (marqués du nonce) ont donc tourné. */
const hydratee = (page: Page) => page.waitForFunction(() => Object.keys(document).some((k) => k.startsWith("__reactContainer")));
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);

const PAGES_CONNECTEES = ["/", "/portefeuille", "/logements", "/historique", "/alertes", "/parametres"];

test.describe("pages connectées", () => {
  for (const url of PAGES_CONNECTEES) {
    test(`${url} : politique à nonce, aucune violation, page hydratée`, async ({ page }) => {
      await surveillerViolations(page);
      const rep = await page.goto(url);
      const csp = rep!.headers()["content-security-policy"] ?? "";
      const script = csp.split("; ").find((d) => d.startsWith("script-src")) ?? "";
      expect(script).toMatch(/'nonce-[A-Za-z0-9+/=]{22,}'/);
      expect(script).toContain("'strict-dynamic'");
      expect(script).not.toContain("'unsafe-inline'");
      expect(csp).toContain("frame-ancestors 'none'");
      // les scripts de Next.js ont tourné : la page est hydratée
      await hydratee(page);
      await page.waitForTimeout(500); // laisse arriver une violation tardive
      expect(await violations(page)).toEqual([]);
    });
  }

  test("le nonce change à chaque requête et le script de démarrage le porte", async ({ page }) => {
    const nonce = async () => /'nonce-([^']+)'/.exec((await page.goto("/portefeuille"))!.headers()["content-security-policy"])![1];
    const a = await nonce();
    const b = await nonce();
    expect(a).not.toBe(b);
    // l'attribut nonce est masqué dans le DOM, sa valeur reste lisible par la propriété
    const porteurs = await page.evaluate(() => Array.from(document.querySelectorAll("script")).filter((s) => s.nonce).length);
    expect(porteurs).toBeGreaterThan(0);
    expect(await page.evaluate(() => Array.from(document.querySelectorAll("script")).filter((s) => !s.src && !s.nonce).length), "script en ligne sans nonce").toBe(0);
  });

  test("un nonce ou une CSP envoyés par le navigateur sont ignorés", async ({ page }) => {
    const faux = "ZmF1eC1ub25jZS0xMjM0NQ==";
    const rep = await page.request.get("/portefeuille", { headers: { "x-nonce": faux, "content-security-policy": `script-src 'nonce-${faux}'` } });
    const csp = rep.headers()["content-security-policy"] ?? "";
    expect(csp).not.toContain(faux);
    expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(await rep.text()).not.toContain(faux);
  });

  test("un code injecté dans la page ne s'exécute pas", async ({ page }) => {
    await surveillerViolations(page);
    await page.goto("/portefeuille");
    await page.evaluate(() => { document.body.insertAdjacentHTML("beforeend", '<img id="xss" src="x" onerror="window.__xss = 1">'); });
    await page.waitForFunction(() => (window as unknown as { __csp: string[] }).__csp.length > 0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect((await violations(page))[0]).toContain("script-src");
  });
});

test.describe("pages publiques", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const url of ["/connexion", "/inscription", "/mot-de-passe-oublie"]) {
    test(`${url} : aucune violation, page hydratée`, async ({ page }) => {
      await surveillerViolations(page);
      const rep = await page.goto(url);
      expect(rep!.headers()["content-security-policy"]).toMatch(/script-src [^;]*'nonce-/);
      await hydratee(page);
      await page.waitForTimeout(500); // laisse arriver une violation tardive
      expect(await violations(page)).toEqual([]);
    });
  }
});
