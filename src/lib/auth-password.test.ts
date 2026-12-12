import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, verifyPasswordDummy } from "@/lib/auth";

// Audit SEC-001 / SEC-010 : le hachage ne bloque plus la boucle d'événements, et un compte inconnu coûte autant de calcul qu'un compte réel.
describe("mot de passe (scrypt asynchrone)", () => {
  it("accepte le bon mot de passe, refuse les autres et les empreintes mal formées", async () => {
    const h = await hashPassword("un-mot-de-passe-solide-1");
    expect(await verifyPassword("un-mot-de-passe-solide-1", h)).toBe(true);
    expect(await verifyPassword("autre-mot-de-passe-12", h)).toBe(false);
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "bcrypt$a$b")).toBe(false);
  });
  it("ne gèle pas la boucle d'événements pendant le calcul", async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 5);
    await Promise.all(Array.from({ length: 8 }, () => hashPassword("mot-de-passe-test-1234")));
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0); // en synchrone, aucun tick ne passerait avant la fin
  });
  it("le hachage factice ne valide jamais (il passe par le même scrypt qu'une vraie vérification)", async () => {
    expect(await verifyPasswordDummy("n'importe quoi")).toBe(false);
    expect(await verifyPasswordDummy("")).toBe(false);
  });
});
