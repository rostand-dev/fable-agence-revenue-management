import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "@/db";
import { makeTenant } from "@/test/db";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); }, delete: (k: string | { name: string }) => { jar.delete(typeof k === "string" ? k : k.name); } }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));

import { createSession } from "@/lib/auth";
import { POST } from "@/app/api/chat/route";

beforeAll(() => { process.env.APP_SECRET = "test-secret-0123456789abcdef"; vi.stubEnv("CHAT_MAX_PER_USER_HOUR", ""); });
beforeEach(() => { jar.clear(); });
const ask = () => POST(new Request("http://x.test/api/chat", { method: "POST", body: JSON.stringify({ question: "a", agentId: "direction" }), headers: { "content-type": "application/json" } }));

// Audit SEC-008 : chaque question coûte un appel au modèle ; 60 par heure et par personne, 300 par espace.
describe("chat des agents : limitation de fréquence", () => {
  it("la 61e question de l'heure est refusée (429), la 60e ne l'est pas (question trop courte : 400)", async () => {
    const t = await makeTenant("chatlimit");
    await createSession(t.userId, { passwordVerified: true });
    try {
      for (let i = 1; i <= 60; i++) expect((await ask()).status, `question ${i}`).toBe(400);
      const r = await ask();
      expect(r.status).toBe(429);
      expect(r.headers.get("retry-after")).toBe("3600");
      // un refus ne consomme pas le quota : insister ne prolonge pas le blocage
      await ask(); await ask();
      expect((await db.select().from(schema.authAttempts).where(eq(schema.authAttempts.kind, "chat-user"))).length).toBe(60);
    } finally {
      await db.delete(schema.authAttempts).where(eq(schema.authAttempts.kind, "chat-user"));
      await db.delete(schema.authAttempts).where(eq(schema.authAttempts.kind, "chat-tenant"));
    }
  });
});
