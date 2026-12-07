import { afterEach, describe, expect, it } from "vitest";
import { ONEMIN_PREFIX, toOneMinApiModel } from "../llm-registry/catalog";
import { listProviderModels, PROVIDER_LABEL } from "./owner-keys";
import { startFakeLlmServer, type FakeLlmServer } from "./fake-llm-server";

// Liste des modèles d'une clé 1min.AI : identifiants préfixés (un même identifiant existe chez OpenAI ou Mistral), nom affiché sans préfixe.
describe("1min.AI : liste des modèles d'une clé", () => {
  let srv: FakeLlmServer;
  afterEach(async () => { await srv?.close(); delete process.env.ONEMINAI_API_BASE; });

  it("préfixe les identifiants, garde le nom brut, appelle /openai/v1/models", async () => {
    srv = await startFakeLlmServer(() => "{}");
    process.env.ONEMINAI_API_BASE = srv.url + "/1min/";
    const models = await listProviderModels("oneminai", "1min-cle-de-test-0123456789");
    expect(models.map((m) => m.id)).toEqual(["1min:gpt-6.1-terra", "1min:mistral-small-2603", "1min:qwen3.8-flash", "1min:moonshotai/kimi-k2.6"]);
    expect(models.map((m) => m.name)).toEqual(["gpt-6.1-terra", "mistral-small-2603", "qwen3.8-flash", "moonshotai/kimi-k2.6"]);
  });

  it("un modèle d'OpenAI et le même modèle via 1min.AI restent deux identifiants distincts", async () => {
    srv = await startFakeLlmServer(() => "{}");
    process.env.ONEMINAI_API_BASE = srv.url + "/1min";
    process.env.OPENAI_API_BASE = srv.url;
    try {
      const viaOneMin = (await listProviderModels("oneminai", "1min-cle-de-test-0123456789")).map((m) => m.id);
      const direct = (await listProviderModels("openai", "sk-openai-test-0123456789")).map((m) => m.id);
      expect(viaOneMin.filter((id) => direct.includes(id))).toEqual([]);
    } finally { delete process.env.OPENAI_API_BASE; }
  });

  it("libellé affiché et retrait du préfixe", () => {
    expect(PROVIDER_LABEL.oneminai).toBe("1min.AI");
    expect(toOneMinApiModel(ONEMIN_PREFIX + "gpt-6.1-terra")).toBe("gpt-6.1-terra");
    expect(toOneMinApiModel("gpt-6.1-terra")).toBe("gpt-6.1-terra");
  });

  it("réponse en erreur (ici 404) : message clair sans la clé", async () => {
    srv = await startFakeLlmServer(() => "{}");
    process.env.ONEMINAI_API_BASE = srv.url + "/inconnu"; // chemin inconnu du faux serveur : 404
    await expect(listProviderModels("oneminai", "1min-cle-secrete-0123456789")).rejects.toThrow(/1min\.AI a répondu par une erreur \(HTTP 404\)/);
  });
});
