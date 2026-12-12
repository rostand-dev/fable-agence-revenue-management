import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/auth", () => ({ getUser: () => getUser() }));
vi.mock("@/lib/agents/llm", () => ({ streamLlm: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ countAttempts: async () => 0, recordAttempt: async () => "att_x" }));
vi.mock("@/lib/services/chat", () => ({ CHAT_MAX_TOKENS: 1, prepareChat: vi.fn(), finishChat: vi.fn(), completeOther: vi.fn() }));

import { completeOther, finishChat, prepareChat } from "@/lib/services/chat";
import { POST } from "./route";

// Question vide : une requête qui passe le contrôle d'origine s'arrête là (400), sans rien appeler.
const ask = (headers: Record<string, string>) => POST(new Request("http://app.test/api/chat", { method: "POST", headers: { host: "app.test", "content-type": "application/json", ...headers }, body: "{}" }));

describe("POST /api/chat : contrôle d'origine, comme les autres routes", () => {
  beforeEach(() => { getUser.mockResolvedValue({ id: "u1", tenantId: "t1", role: "OWNER" }); });

  it.each(["https://ailleurs.example", "null", "pas une adresse"])("refuse l'origine « %s » sans erreur technique", async (origin) => {
    const res = await ask({ origin });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Requête refusée." });
    expect(prepareChat).not.toHaveBeenCalled();
  });

  it("accepte la même origine, ou aucune", async () => {
    expect((await ask({ origin: "http://app.test" })).status).toBe(400);
    expect((await ask({})).status).toBe(400);
  });

  it("derrière un proxy, compare à l'hôte transmis", async () => {
    expect((await ask({ origin: "https://public.test", host: "interne:3000", "x-forwarded-host": "public.test" })).status).toBe(400);
  });

  it("sans session : 401 avant tout", async () => {
    getUser.mockResolvedValue(null);
    expect((await ask({ origin: "null" })).status).toBe(401);
  });
});

// Autre fournisseur qu'Anthropic : flux relayé, bloc unique, coupure en cours de route.
describe("POST /api/chat : fournisseur autre qu'Anthropic", () => {
  const events = async (res: Response) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  const ask1 = () => POST(new Request("http://app.test/api/chat", { method: "POST", headers: { host: "app.test", "content-type": "application/json" }, body: JSON.stringify({ question: "Bonjour ?", agentId: "direction" }) }));
  const result = { text: "Réponse", inputTokens: 1, outputTokens: 1, durationMs: 1, model: "m", stopReason: null, truncated: false };
  beforeEach(() => {
    getUser.mockResolvedValue({ id: "u1", tenantId: "t1", role: "OWNER" });
    vi.mocked(prepareChat).mockResolvedValue({ llm: null, other: { model: "m" }, system: "s" } as never);
    vi.mocked(finishChat).mockResolvedValue({ id: "msg1", content: "Réponse", mode: "LLM", createdAt: new Date(0) } as never);
  });

  it("relaie les morceaux du flux au fil de l'eau, sans doublon du texte final", async () => {
    vi.mocked(completeOther).mockImplementation((async (_c: unknown, onText: (t: string) => void) => { onText("Rép"); onText("onse"); return result; }) as never);
    const ev = await events(await ask1());
    expect(ev.filter((e) => e.t === "delta").map((e) => e.text)).toEqual(["Rép", "onse"]);
    expect(ev.at(-1).t).toBe("done");
  });
  it("fournisseur sans flux : un seul morceau avec la réponse", async () => {
    vi.mocked(completeOther).mockResolvedValue(result);
    expect((await events(await ask1())).filter((e) => e.t === "delta").map((e) => e.text)).toEqual(["Réponse"]);
  });
  it("coupure après du texte : le texte reçu est gardé ; sans texte : repli avec le message d'erreur", async () => {
    vi.mocked(completeOther).mockRejectedValueOnce(Object.assign(new Error("coupé"), { partial: "Début." }));
    await events(await ask1());
    expect(vi.mocked(finishChat).mock.calls.at(-1)![1]).toMatchObject({ text: "Début.", truncated: true });
    expect(vi.mocked(finishChat).mock.calls.at(-1)![2]).toBeUndefined();
    vi.mocked(completeOther).mockRejectedValueOnce(new Error("hors service"));
    const ev = await events(await ask1());
    expect(ev.at(-1).fallbackError).toBe("hors service");
  });
});
