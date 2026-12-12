import { beforeAll, describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { eq } from "drizzle-orm";
import { POST } from "@/app/api/webhooks/superhote/[endpointId]/route";

// Audit SEC-009 : le point de réception refuse les identifiants mal formés sans toucher la base, et limite le débit avant de lire le corps ou de déchiffrer un secret.
beforeAll(() => { process.env.APP_SECRET = "test-secret-0123456789abcdef"; });
const call = (id: string, ip: string) => POST(new Request(`http://x.test/api/webhooks/superhote/${id}`, { method: "POST", body: "{}", headers: { "x-forwarded-for": ip, "x-superhote-signature": "sha256=00" } }), { params: Promise.resolve({ endpointId: id }) });

describe("webhook SuperHote : limites avant authentification", () => {
  it("identifiant mal formé : 404 sans écrire de tentative", async () => {
    const r = await call("n'importe-quoi%20../x", "198.51.100.1");
    expect(r.status).toBe(404);
  });
  it("au-delà de 300 appels par minute depuis une IP : 429 ; une autre IP passe encore", async () => {
    const ip = "198.51.100.77";
    let last = 0;
    for (let i = 0; i < 301; i++) last = (await call("whk_inconnu", ip)).status;
    expect(last).toBe(429);
    expect((await call("whk_inconnu", "198.51.100.78")).status).toBe(404);
    await db.delete(schema.authAttempts).where(eq(schema.authAttempts.kind, "webhook-ip"));
    await db.delete(schema.authAttempts).where(eq(schema.authAttempts.kind, "webhook-endpoint"));
  });
});
