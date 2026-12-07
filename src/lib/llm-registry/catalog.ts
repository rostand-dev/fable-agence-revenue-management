/**
 * Catalogue du routeur LLM (plan « routeur LLM », section 3, et plan « fournisseur Agnes AI ») : identifiants API figés.
 * Pur : aucune base, aucun réseau. Un modèle absent d'ici n'est jamais routé automatiquement ; un alias mouvant (« -latest ») non plus.
 */
export type ProviderKey = "anthropic" | "openai" | "mistral" | "agnes" | "oneminai";
/** Tous les fournisseurs du catalogue, dans l'ordre d'affichage. */
export const PROVIDERS: readonly ProviderKey[] = ["anthropic", "openai", "mistral", "agnes", "oneminai"];
/**
 * 1min.AI est un agrégateur : ses modèles portent parfois le même identifiant que chez OpenAI ou Mistral (ex. « gpt-6.1-terra »).
 * Pour qu'un identifiant désigne un seul fournisseur, ceux de 1min.AI sont préfixés dans notre registre et dans les réglages ; le préfixe est retiré avant l'appel API.
 */
export const ONEMIN_PREFIX = "1min:";
export const toOneMinApiModel = (id: string): string => (id.startsWith(ONEMIN_PREFIX) ? id.slice(ONEMIN_PREFIX.length) : id);
export type Tier = "eco" | "intermediaire" | "premium";
export const TIER_RANK: Record<Tier, number> = { eco: 0, intermediaire: 1, premium: 2 };

export type CatalogModel = {
  modelId: string;
  provider: ProviderKey;
  label: string;
  tier: Tier;
  /** Clé du modèle dans le fichier de prix LiteLLM : table de correspondance entre notre identifiant figé et leur nom. */
  priceKey: string;
  /**
   * Prix publié par le fournisseur (USD par million de jetons), pour un modèle absent du fichier LiteLLM.
   * Relevé à la main sur la page de tarifs officielle et revu en PR : appliqué directement, mais LLM_PRICE_OVERRIDES et le fichier LiteLLM passent avant.
   */
  officialPrice?: { input: number; output: number; checkedAt: string; source: string };
};

const AGNES_PRICING = "wiki.agnes-ai.com/en/docs/pricing.md";

export const CATALOG: readonly CatalogModel[] = [
  { modelId: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5", tier: "eco", priceKey: "claude-haiku-5-5" },
  { modelId: "gpt-6-luna", provider: "openai", label: "GPT-6 Luna", tier: "eco", priceKey: "gpt-6-luna" },
  // Mistral Small 4 : le fichier LiteLLM le publie sous l'alias « mistral-small-latest » et sous l'identifiant daté « mistral-small-2603 » (mêmes prix).
  // On route l'identifiant daté ; l'alias, lui, ne l'est jamais. La disponibilité réelle est confirmée par la liste officielle de Mistral.
  { modelId: "mistral-small-2603", provider: "mistral", label: "Mistral Small 4", tier: "eco", priceKey: "mistral/mistral-small-2603" },
  { modelId: "gpt-6.1-terra", provider: "openai", label: "GPT-6.1 Terra", tier: "intermediaire", priceKey: "gpt-6.1-terra" },
  { modelId: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5", tier: "premium", priceKey: "claude-sonnet-5-5" },
  // Agnes AI (Sapiens AI, Singapour) : API compatible OpenAI, absente du fichier LiteLLM (seulement via l'intermédiaire « aihubmix ») : prix officiels relevés le 03/12/2026.
  // agnes-2.5-flash est retiré depuis le 30/11/2026 ; agnes-2.0-flash et agnes-1.5-flash n'ont pas de prix publié : aucun n'est au catalogue.
  { modelId: "agnes-3.0-flash", provider: "agnes", label: "Agnes 3.0 Flash", tier: "eco", priceKey: "agnes/agnes-3.0-flash", officialPrice: { input: 0.05, output: 0.15, checkedAt: "2026-12-03", source: AGNES_PRICING } },
  { modelId: "agnes-3.0-pro", provider: "agnes", label: "Agnes 3.0 Pro", tier: "eco", priceKey: "agnes/agnes-3.0-pro", officialPrice: { input: 0.1, output: 0.3, checkedAt: "2026-12-03", source: AGNES_PRICING } },
  { modelId: "agnes-2.5-pro", provider: "agnes", label: "Agnes 2.5 Pro", tier: "eco", priceKey: "agnes/agnes-2.5-pro", officialPrice: { input: 0.45, output: 0.9, checkedAt: "2026-12-03", source: AGNES_PRICING } },
];

export const catalogById = (id: string): CatalogModel | undefined => CATALOG.find((m) => m.modelId === id);

/** Alias mouvants (pointent vers un modèle qui change) : jamais routés, quel que soit le fournisseur. */
export function isMovingAlias(modelId: string): boolean {
  return /-latest$/i.test(modelId) || /^(chatgpt-)?latest$/i.test(modelId);
}
