import { describe, expect, it } from "vitest";
import { clientIp, trustedProxyHops, UNKNOWN_IP } from "@/lib/password-reset";

const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });

// Audit SEC-001 : l'adresse du visiteur ne doit pas être celle que le visiteur écrit lui-même.
describe("clientIp et proxys de confiance", () => {
  it("1 saut : dernière entrée (Traefik) ; 2 sauts : l'avant-dernière (le visiteur vu par le CDN)", () => {
    const xff = h({ "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.0.0.2" });
    expect(clientIp(xff, 1)).toBe("10.0.0.2");
    expect(clientIp(xff, 2)).toBe("203.0.113.9");
    expect(clientIp(xff, 9)).toBe("6.6.6.6");
  });
  it("sans en-tête : x-real-ip puis « inconnue »", () => {
    expect(clientIp(h({ "x-real-ip": "198.51.100.4" }), 1)).toBe("198.51.100.4");
    expect(clientIp(h({}), 1)).toBe(UNKNOWN_IP);
  });
  it("TRUSTED_PROXY_HOPS : 1 par défaut, valeurs hors de 1 à 5 ignorées", () => {
    expect(trustedProxyHops({})).toBe(1);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "2" })).toBe(2);
    for (const v of ["0", "6", "abc", "", "1.5"]) expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: v })).toBe(1);
  });
});
