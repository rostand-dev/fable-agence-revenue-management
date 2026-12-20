import { describe, expect, it } from "vitest";
import { buildCsp, cspHeaderName, cspMode, newNonce } from "./csp";

describe("CSP à nonce", () => {
  it("le nonce est neuf à chaque appel, en base64 de 128 bits", () => {
    const a = newNonce(), b = newNonce();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
  it("script-src : nonce et strict-dynamic, jamais unsafe-inline ni unsafe-eval en production", () => {
    const p = buildCsp("abc==", false);
    const script = p.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toBe("script-src 'self' 'nonce-abc==' 'strict-dynamic'");
    expect(p).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
  });
  it("unsafe-eval n'est admis qu'en développement", () => {
    expect(buildCsp("n", true)).toContain("'unsafe-eval'");
  });
  it("garde le cadrage, la base et les objets fermés, et ne parle qu'à soi-même", () => {
    const p = buildCsp("n", false);
    for (const d of ["frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "connect-src 'self'", "default-src 'self'"]) expect(p).toContain(d);
  });
  it("CSP_MODE : enforce par défaut, valeur inconnue ou vide comprise", () => {
    expect(cspMode(undefined)).toBe("enforce");
    expect(cspMode("")).toBe("enforce");
    expect(cspMode("n'importe quoi")).toBe("enforce");
    expect(cspMode(" Report-Only ")).toBe("report-only");
    expect(cspMode("OFF")).toBe("off");
  });
  it("l'en-tête dépend du mode ; coupée, aucune CSP à nonce", () => {
    expect(cspHeaderName("enforce")).toBe("Content-Security-Policy");
    expect(cspHeaderName("report-only")).toBe("Content-Security-Policy-Report-Only");
    expect(cspHeaderName("off")).toBeNull();
  });
});
