import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "@/db";
import { makeTenant } from "@/test/db";
import { setOwnerKey } from "@/test/llm-keys";
import { startFakeLlmServer, type FakeLlmServer } from "../agents/fake-llm-server";
import { invalidatePriceBook } from "../llm-registry/pricebook";
import { seedCatalog, syncPrices } from "../llm-registry/sync";
import { completeOther, finishChat, flattenChat, prepareChat } from "./chat";

const LITELLM = { "gpt-6-luna": { input_cost_per_token: 2e-7, output_cost_per_token: 1.6e-6 } };
const priceFetch = (async (u: string | URL) => (String(u).includes("model_prices") ? new Response(JSON.stringify(LITELLM)) : new Response("{}", { status: 404 }))) as unknown as typeof fetch;

// Chat d'un agent avec un modèle d'un autre fournisseur qu'Anthropic : avant ce correctif, la question recevait la réponse par règles « sans clé API ».
describe("chat : fournisseurs autres qu'Anthropic (base réelle, faux serveur de modèle)", () => {
  let srv: FakeLlmServer;
  beforeEach(async () => {
    delete process.env.OPENAI_API_BASE;
    // le routeur honore un choix manuel pour le chat seulement si le modèle est testé (qualifié pour la conversation) : registre, prix et qualification
    await db.delete(schema.llmPriceSnapshots); await db.delete(schema.llmModels); invalidatePriceBook();
    await seedCatalog();
    await syncPrices({ fetchImpl: priceFetch, now: new Date(), env: {}, keys: async () => ({}) });
    await db.update(schema.llmModels).set({ lifecycle: "ACTIVE" }); invalidatePriceBook();
    await db.insert(schema.llmQualifications).values({ modelId: "gpt-6-luna", task: "direction.explain_action", status: "QUALIFIED", benchScore: "0.9700", benchCases: 8 }).onConflictDoNothing();
  });
  afterEach(async () => { await srv?.close(); delete process.env.OPENAI_API_BASE; });

  async function tenantWithOpenAiChoice() {
    const t = await makeTenant("chat-openai");
    await setOwnerKey(t.tenantId, "sk-openai-proprietaire-0123456789", "openai", ["gpt-6-luna"]);
    await db.update(schema.tenants).set({ settings: { agentModels: { direction: "gpt-6-luna" } } }).where(eq(schema.tenants.id, t.tenantId));
    return t;
  }

  it("modèle OpenAI choisi pour l'agent : réponse du modèle (mode LLM), trace avec le bon fournisseur, texte masqué", async () => {
    srv = await startFakeLlmServer(() => "Voici ma réponse, fondée sur le dossier.");
    process.env.OPENAI_API_BASE = srv.url;
    const t = await tenantWithOpenAiChoice();
    const c = await prepareChat(t.tenantId, "direction", null, "Peux-tu écrire à jean.dupont@exemple.fr ?");
    expect(c.llm).toBeNull();
    expect(c.other?.provider.id).toBe("openai");
    const r = await completeOther(c);
    const a = await finishChat(c, r);
    expect(a).toMatchObject({ mode: "LLM", content: "Voici ma réponse, fondée sur le dossier." });
    expect(srv.requests).toHaveLength(1);
    expect(srv.requests[0]).toMatchObject({ provider: "openai", model: "gpt-6-luna", apiKey: "sk-openai-proprietaire-0123456789" });
    expect(JSON.stringify(srv.requests[0].body)).not.toContain("jean.dupont@exemple.fr");
    const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.tenantId, t.tenantId));
    expect(run).toMatchObject({ operation: "chat", mode: "LLM", provider: "openai", model: "gpt-6-luna" });
  });

  it("l'historique est joint à la nouvelle question pour un fournisseur sans liste de messages", () => {
    expect(flattenChat([{ role: "user", content: "Bonjour" }, { role: "assistant", content: "Bonjour, je vous écoute." }, { role: "user", content: "Et l'inaction ?" }]))
      .toBe("Échanges précédents :\nPropriétaire : Bonjour\nVous : Bonjour, je vous écoute.\n\nNouvelle question du propriétaire : Et l'inaction ?");
    expect(flattenChat([{ role: "user", content: "Seule question" }])).toBe("Seule question");
  });

  it("fournisseur en panne : réponse par règles honnête (ne parle plus de clé manquante), échec tracé avec le bon fournisseur", async () => {
    srv = await startFakeLlmServer(() => ({ status: 500 }));
    process.env.OPENAI_API_BASE = srv.url;
    const t = await tenantWithOpenAiChoice();
    const c = await prepareChat(t.tenantId, "direction", null, "Quelle est ta mission ?");
    let err: unknown, r = null;
    try { r = await completeOther(c); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    const a = await finishChat(c, r, err);
    expect(a.mode).toBe("DETERMINISTIC");
    expect(a.content).toContain("Le modèle de langage n'a pas répondu pour le moment");
    expect(a.content).not.toContain("Sans clé API");
    const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.tenantId, t.tenantId));
    expect(run).toMatchObject({ mode: "DETERMINISTIC", provider: "openai" });
  });

  it("sans aucune clé : réponse par règles, aucun appel", async () => {
    srv = await startFakeLlmServer(() => "ne doit pas être appelé");
    process.env.OPENAI_API_BASE = srv.url;
    const t = await makeTenant("chat-sans-cle");
    const c = await prepareChat(t.tenantId, "direction", null, "Quelle est ta mission ?");
    expect(c.llm).toBeNull(); expect(c.other).toBeNull();
    expect((await finishChat(c, null)).mode).toBe("DETERMINISTIC");
    expect(srv.requests).toHaveLength(0);
  });
});
