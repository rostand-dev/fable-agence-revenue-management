import { describe, expect, it } from "vitest";
import { CATALOG } from "../llm-registry/catalog";
import { AGNES_PROBE, errorCodeOf, isAgnesTextModel, listAgnesModels, parseRetryAfter, readErrorBody } from "./agnes";

const KEY = "agnes-cle-de-test-0123456789";
const IDS = ["agnes-3.0-flash", "agnes-3.0-pro", "agnes-2.5-pro"];
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const pong = () => json({ choices: [{ message: { content: "pong" } }] });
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
/** liste absente (404), puis une réponse par modèle sondé */
const probe = (byModel: (model: string) => Response) => fake((u, b) => (isList(u) ? json({}, 404) : byModel(b.model)));

// Liste réelle renvoyée par Agnes le 03/12/2026 (clé de test) : 13 modèles, texte, images, vidéo et modèle de décision mêlés.
const REAL_LIST = { data: [
  ["agnes-2.5-pro-alpha", "openai"], ["agnes-2.5-pro-theta", "openai"], ["agnes-video-2.5-flash", "openai"], ["agnes-3.0-flash", "openai"], ["agnes-image-2.1-flash", "openai"],
  ["agnes-video-2.5", "openai"], ["agnes-image-2.0-flash", "openai"], ["agnes-2.5-flash", "openai"], ["agnes-3.0-pro", "openai"], ["agnes-2.5-pro", "openai"],
  ["agnes-2.5-pro-beta", "openai"], ["agnes-image-2.5-flash", "openai"], ["agnes-sys1-1.0", "systemone"],
].map(([id, t]) => ({ id, object: "model", created: 1626777600, owned_by: "custom", supported_endpoint_types: [t] })) };

describe("isAgnesTextModel : seuls les modèles de texte sont proposés aux agents", () => {
  it("sur la liste réelle : 7 modèles de texte, ni images, ni vidéo, ni modèle de décision", () => {
    expect(REAL_LIST.data.filter(isAgnesTextModel).map((m) => m.id).sort()).toEqual(["agnes-2.5-flash", "agnes-2.5-pro", "agnes-2.5-pro-alpha", "agnes-2.5-pro-beta", "agnes-2.5-pro-theta", "agnes-3.0-flash", "agnes-3.0-pro"]);
  });
  it("garde-fou : chaque modèle Agnes du catalogue passe le filtre (sinon la liste officielle le déclarerait absent pour tous)", () => {
    for (const m of CATALOG.filter((x) => x.provider === "agnes")) expect(isAgnesTextModel({ id: m.modelId, supported_endpoint_types: ["openai"] }), m.modelId).toBe(true);
  });
  it("écarte les familles non textuelles même sans tiret, et toute famille sans version en tête", () => {
    for (const id of ["agnes-image2-flash", "agnes-video3", "agnes-img-1.0", "agnes-t2v-1.0", "agnes-music-1", "agnes-3.0-rerank", "agnes-sys1-1.0", "agnes-coder-1"]) expect(isAgnesTextModel({ id }), id).toBe(false);
    expect(isAgnesTextModel({ id: "agnes-3.0-vision" })).toBe(true);
  });
  it("refuse un modèle tiers, et un modèle dont le type d'appel n'est pas « openai »", () => {
    expect(isAgnesTextModel({ id: "gpt-6-luna" })).toBe(false);
    expect(isAgnesTextModel({ id: "agnes-4.0-flash", supported_endpoint_types: ["autre"] })).toBe(false);
    expect(isAgnesTextModel({ id: "agnes-4.0-flash" })).toBe(true);
  });
});

describe("listAgnesModels : liste officielle quand elle existe", () => {
  it("liste réelle : 7 modèles de texte gardés, les 3 du catalogue y figurent", async () => {
    const { f } = fake(() => json(REAL_LIST));
    const r = await listAgnesModels(KEY, deps(f));
    expect(r.source).toBe("liste");
    expect(r.models).toHaveLength(7);
    for (const id of IDS) expect(r.models.map((m) => m.id)).toContain(id);
  });

  it("lit la liste (forme OpenAI), ne garde que les modèles Agnes, ne sonde rien ; aucune redirection suivie", async () => {
    const { f, calls } = fake(() => json({ data: [{ id: "agnes-3.0-flash", created: 1767225600 }, { id: "agnes-3.0-pro" }, { id: "gpt-6-luna" }, { nope: 1 }] }));
    const r = await listAgnesModels(KEY, deps(f));
    expect(r).toEqual({ source: "liste", absent: [], models: [{ id: "agnes-3.0-flash", createdAt: "2026-01-01T00:00:00.000Z" }, { id: "agnes-3.0-pro", createdAt: null }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://apihub.agnes-ai.com/v1/models", redirect: "error" });
  });

  it("AGNES_API_BASE remplace l'adresse (faux serveur), barre finale tolérée", async () => {
    const { f, calls } = fake(() => json({ data: [{ id: "agnes-3.0-flash" }] }));
    await listAgnesModels(KEY, deps(f, { AGNES_API_BASE: "http://127.0.0.1:4011/agnes/" }));
    expect(calls[0].url).toBe("http://127.0.0.1:4011/agnes/v1/models");
  });

  it("clé refusée (401, 403), quota (429) ou solde (402) : erreur claire en français, sans la clé", async () => {
    for (const [status, text] of [[401, "Clé API refusée par Agnes AI"], [403, "Accès refusé par Agnes AI"], [429, "Trop de requêtes vers Agnes AI"], [402, "Solde ou quota épuisé"]] as const) {
      const { f } = fake(() => json({}, status));
      const e = await listAgnesModels(KEY, deps(f)).catch((x) => x);
      expect(e.message).toContain(text);
      expect(e.message).not.toContain(KEY);
    }
  });
});

describe("listAgnesModels : sondage du catalogue sans liste officielle", () => {
  it("404 sur la liste : chaque modèle est sondé par la sonde synthétique ; introuvable (404) = absent explicite", async () => {
    const bodies: any[] = [];
    const { f, calls } = fake((u, b) => {
      if (isList(u)) return json({}, 404);
      bodies.push(b);
      return b.model === "agnes-2.5-pro" ? json({}, 404) : pong();
    });
    const r = await listAgnesModels(KEY, deps(f));
    expect(r).toEqual({ source: "sondage", models: [{ id: "agnes-3.0-flash", createdAt: null }, { id: "agnes-3.0-pro", createdAt: null }], absent: ["agnes-2.5-pro"] });
    expect(calls.map((c) => c.model).filter(Boolean).sort()).toEqual([...IDS].sort());
    for (const b of bodies) {
      expect(b.messages).toEqual([{ role: "user", content: AGNES_PROBE.content }]);
      expect(b.max_tokens).toBe(AGNES_PROBE.maxTokens);
    }
    expect(calls.every((c) => c.redirect === "error")).toBe(true);
  });

  it("405, page HTML, objet sans liste ou liste sans aucun modèle Agnes : la liste n'est pas crédible, sondage", async () => {
    for (const listReply of [() => json({}, 405), () => new Response("<html>accueil</html>", { status: 200 }), () => json({ object: "autre chose" }), () => json({ data: [] }), () => json({ data: [{ id: "gpt-6-luna" }] })]) {
      const { f } = fake((u) => (isList(u) ? listReply() : pong()));
      expect(await listAgnesModels(KEY, deps(f))).toMatchObject({ source: "sondage", models: IDS.map((id) => ({ id })) });
    }
  });

  it("400 avec le code « model_not_found » = absent ; un 403 isolé = ni vu ni absent (peut-être un blocage réseau)", async () => {
    const { f } = probe((m) => (m === "agnes-3.0-pro" ? json({ error: { code: "model_not_found", message: "x" } }, 400) : m === "agnes-2.5-pro" ? json({}, 403) : pong()));
    expect(await listAgnesModels(KEY, deps(f))).toEqual({ source: "sondage", models: [{ id: "agnes-3.0-flash", createdAt: null }], absent: ["agnes-3.0-pro"] });
  });

  it("solde épuisé (403 « insufficient_user_quota », relevé réel) : modèle écarté pour cette clé ; tous dans ce cas = message de solde", async () => {
    const quota = () => json({ message: "Insufficient user quota", type: "AgnesAI_error", code: "insufficient_user_quota" }, 403);
    expect(await listAgnesModels(KEY, deps(probe((m) => (m === "agnes-3.0-flash" ? pong() : quota())).f))).toEqual({ source: "sondage", models: [{ id: "agnes-3.0-flash", createdAt: null }], absent: [] });
    await expect(listAgnesModels(KEY, deps(probe(quota).f))).rejects.toThrow("Solde ou quota épuisé");
    await expect(listAgnesModels(KEY, deps(fake(() => quota()).f))).rejects.toThrow("Solde ou quota épuisé"); // sur la liste elle-même
  });

  it("tous refusés (403) = la clé n'a aucun droit ; clé refusée (401) l'emporte sur tout", async () => {
    await expect(listAgnesModels(KEY, deps(probe(() => json({}, 403)).f))).rejects.toThrow("Accès refusé par Agnes AI");
    await expect(listAgnesModels(KEY, deps(probe((m) => (m === "agnes-3.0-pro" ? json({}, 401) : json({}, 500))).f))).rejects.toThrow("Clé API refusée par Agnes AI");
  });

  it("aucune réponse positive (tout en 404 : adresse mal réglée, chemin changé) = erreur, jamais « tous les modèles ont disparu »", async () => {
    await expect(listAgnesModels(KEY, deps(probe(() => json({}, 404)).f))).rejects.toThrow("ne reconnaît aucun de ses modèles");
  });

  it("jamais de liste partielle : panne (500, 429), 400 ambigu ou 200 sans réponse de modèle lèvent une erreur", async () => {
    const replies: (() => Response)[] = [
      () => json({}, 500), () => json({}, 429),
      () => json({ error: { message: "invalid max_tokens for this model" } }, 400), // le texte parle du modèle, mais ce n'est pas une absence
      () => json({ error: { message: "model is temporarily not available" } }, 422),
      () => json({ error: { message: "quota" } }, 200), // passerelle « compatible » : 200 avec une erreur dans le corps
    ];
    for (const reply of replies) {
      const { f } = probe((m) => (m === "agnes-3.0-pro" ? reply() : pong()));
      await expect(listAgnesModels(KEY, deps(f))).rejects.toThrow(/Agnes AI/);
    }
  });

  it("délai global : liste et sondes partagent un seul délai, erreur claire", async () => {
    const f = (async (_u: string, init: RequestInit) => new Promise<Response>((_, ko) => init.signal?.addEventListener("abort", () => ko(Object.assign(new Error("abort"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const t0 = Date.now();
    await expect(listAgnesModels(KEY, { fetchImpl: f, env: {}, timeoutMs: 30 })).rejects.toThrow("n'a pas répondu à temps");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("parseRetryAfter : délai demandé par le fournisseur", () => {
  const now = Date.parse("2026-12-04T18:00:00Z");
  it("secondes, décimales et date HTTP", () => {
    expect(parseRetryAfter("30", now)).toBe(30000);
    expect(parseRetryAfter("1.5", now)).toBe(1500);
    expect(parseRetryAfter("Fri, 04 Dec 2026 18:00:45 GMT", now)).toBe(45000);
  });
  it("absent, illisible, nul, passé ou démesuré : null ou borné à 5 minutes", () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("", now)).toBeNull();
    expect(parseRetryAfter("bientôt", now)).toBeNull();
    expect(parseRetryAfter("Fri, 04 Dec 2026 17:00:00 GMT", now)).toBeNull();
    expect(parseRetryAfter("0", now)).toBeNull();
    expect(parseRetryAfter("-5", now)).toBeNull();
    expect(parseRetryAfter("86400", now)).toBe(300000);
  });
});

describe("lecture bornée des erreurs", () => {
  it("ne lit jamais plus de 4 Kio, code lu à la racine ou au format OpenAI, corps non JSON sans erreur", async () => {
    const big = new Response("x".repeat(100_000));
    expect((await readErrorBody(big)).length).toBe(4096);
    expect(errorCodeOf('{"code":"insufficient_user_quota"}')).toBe("insufficient_user_quota");
    expect(errorCodeOf('{"error":{"code":"model_not_found"}}')).toBe("model_not_found");
    expect(errorCodeOf("<html>")).toBeNull();
    expect(await readErrorBody(new Response(null))).toBe("");
  });
});

