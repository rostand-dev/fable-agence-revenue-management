import { describe, expect, it } from "vitest";
import { listAgnesModels } from "./agnes";

const KEY = "agnes-cle-de-test-0123456789";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
type Handler = (url: string, body: any) => Response | Promise<Response>;
/** fetch factice : consigne les appels (adresse, modèle sondé, redirection demandée) */
function fake(h: Handler) {
  const calls: { url: string; model?: string; redirect?: RequestRedirect }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), model: body?.model, redirect: init?.redirect });
    return h(String(url), body);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch, env: Record<string, string> = {}) => ({ fetchImpl: f, env });
const isList = (u: string) => u.endsWith("/v1/models");

describe("listAgnesModels : liste officielle quand elle existe", () => {
  it("lit la liste (forme OpenAI) et ne sonde rien ; aucune redirection suivie", async () => {
    const { f, calls } = fake(() => json({ data: [{ id: "agnes-3.0-flash", created: 1767225600 }, { id: "agnes-3.0-pro" }, { nope: 1 }] }));
    const r = await listAgnesModels(KEY, deps(f));
    expect(r).toEqual([{ id: "agnes-3.0-flash", createdAt: "2026-01-01T00:00:00.000Z" }, { id: "agnes-3.0-pro", createdAt: null }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://apihub.agnes-ai.com/v1/models", redirect: "error" });
  });

  it("AGNES_API_BASE remplace l'adresse (faux serveur), barre finale tolérée", async () => {
    const { f, calls } = fake(() => json({ data: [] }));
    await listAgnesModels(KEY, deps(f, { AGNES_API_BASE: "http://127.0.0.1:4011/agnes/" }));
    expect(calls[0].url).toBe("http://127.0.0.1:4011/agnes/v1/models");
  });

  it("clé refusée (401, 403) ou quota (429) : erreur claire en français, sans la clé", async () => {
    for (const [status, text] of [[401, "Clé API refusée par Agnes AI"], [403, "Accès refusé par Agnes AI"], [429, "Trop de requêtes vers Agnes AI"]] as const) {
      const { f } = fake(() => json({}, status));
      const e = await listAgnesModels(KEY, deps(f)).catch((x) => x);
      expect(e.message).toContain(text);
      expect(e.message).not.toContain(KEY);
    }
  });
});

describe("listAgnesModels : sondage du catalogue sans liste officielle", () => {
  it("404 sur la liste : chaque modèle du catalogue est sondé par un « ping » synthétique ; ceux qui répondent sont rendus", async () => {
    const bodies: any[] = [];
    const { f, calls } = fake((u, b) => {
      if (isList(u)) return json({}, 404);
      bodies.push(b);
      return b.model === "agnes-2.5-pro" ? json({ error: { message: "The model `agnes-2.5-pro` does not exist" } }, 400) : json({ choices: [{ message: { content: "pong" } }] });
    });
    const r = await listAgnesModels(KEY, deps(f));
    expect(r.map((m) => m.id)).toEqual(["agnes-3.0-flash", "agnes-3.0-pro"]);
    expect(calls.map((c) => c.model).filter(Boolean)).toEqual(["agnes-3.0-flash", "agnes-3.0-pro", "agnes-2.5-pro"]);
    for (const b of bodies) {
      expect(b.messages).toEqual([{ role: "user", content: "ping" }]);
      expect(b.max_tokens).toBeLessThanOrEqual(16);
    }
    expect(calls.every((c) => c.redirect === "error")).toBe(true);
  });

  it("405, page HTML ou objet sans liste : la liste n'existe pas vraiment, sondage aussi", async () => {
    for (const listReply of [() => json({}, 405), () => new Response("<html>accueil</html>", { status: 200 }), () => json({ object: "autre chose" })]) {
      const { f } = fake((u) => (isList(u) ? listReply() : json({ choices: [] })));
      expect((await listAgnesModels(KEY, deps(f))).map((m) => m.id)).toEqual(["agnes-3.0-flash", "agnes-3.0-pro", "agnes-2.5-pro"]);
    }
  });

  it("un modèle refusé (403) ou introuvable (404) est simplement absent ; tous refusés (403) = la clé n'a aucun droit", async () => {
    const one = fake((u, b) => (isList(u) ? json({}, 404) : b.model === "agnes-3.0-pro" ? json({}, 403) : b.model === "agnes-2.5-pro" ? json({}, 404) : json({ choices: [] })));
    expect((await listAgnesModels(KEY, deps(one.f))).map((m) => m.id)).toEqual(["agnes-3.0-flash"]);
    const all = fake((u) => (isList(u) ? json({}, 404) : json({}, 403)));
    await expect(listAgnesModels(KEY, deps(all.f))).rejects.toThrow("Accès refusé par Agnes AI");
  });

  it("clé refusée (401) pendant le sondage : arrêt immédiat, erreur claire", async () => {
    const { f, calls } = fake((u) => (isList(u) ? json({}, 404) : json({}, 401)));
    await expect(listAgnesModels(KEY, deps(f))).rejects.toThrow("Clé API refusée par Agnes AI");
    expect(calls).toHaveLength(2);
  });

  it("jamais de liste partielle : une panne (500, 429, délai) ou un 400 qui ne parle pas du modèle lève une erreur", async () => {
    const replies: (() => Response)[] = [() => json({}, 500), () => json({}, 429), () => json({ error: { message: "messages: field required" } }, 400)];
    for (const reply of replies) {
      let n = 0;
      const { f } = fake((u) => (isList(u) ? json({}, 404) : n++ === 1 ? reply() : json({ choices: [] })));
      await expect(listAgnesModels(KEY, deps(f))).rejects.toThrow(/Agnes AI/);
    }
    const f = (async (u: string, init: RequestInit) => new Promise<Response>((_, ko) => init.signal?.addEventListener("abort", () => ko(Object.assign(new Error("abort"), { name: "AbortError" }))))) as unknown as typeof fetch;
    await expect(listAgnesModels(KEY, { fetchImpl: f, env: {}, timeoutMs: 20 })).rejects.toThrow("n'a pas répondu à temps");
  });
});
