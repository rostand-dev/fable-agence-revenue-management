import { and, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { serverDefaultModel } from "./llm";
import { providerByKey, type GatewayTarget } from "./gateway";
import { isProviderKey, loadOwnerKeys, PROVIDER_KEYS, PROVIDER_LABEL, type OwnerKey } from "./owner-keys";
import { AGENT_BY_ID, type AgentId } from "./registry";
import { catalogById, ONEMIN_PREFIX, type ProviderKey } from "../llm-registry/catalog";
import { routableVerdict, type Lifecycle } from "../llm-registry/availability";
import { capFromSettings, capState, monthlySpendUsd } from "../llm-registry/cap-state";
import { getPriceBook } from "../llm-registry/pricebook";
import { profileFor, type TaskId } from "../llm-registry/profiles";
import { route, type Qualification, type RouteReason, type RouteTarget } from "../llm-registry/router";
import { qualKey, selectableModelsForAgent } from "../llm-registry/selectable";

/**
 * Résolution des cibles de la passerelle pour un agent d'un propriétaire.
 * Le serveur ne détient AUCUNE clé de modèle : seules les clés saisies par le propriétaire servent, chacune pour son fournisseur.
 * Sans clé exploitable, la liste est vide et l'agent retombe sur son repli déterministe.
 */
export type LlmRouting = {
  targets: GatewayTarget[];
  reason: RouteReason;
  /** Modèles retenus, dans l'ordre d'essai, avec leur coût estimé avant l'appel */
  chosen: RouteTarget[];
  /** Coût estimé de la première cible (USD), null si prix inconnu */
  estimatedCostUsd: number | null;
};

const NO_ROUTING = (reason: RouteReason): LlmRouting => ({ targets: [], reason, chosen: [], estimatedCostUsd: null });

let latencyCache: { at: number; map: Map<string, number> } | null = null;
/** Durée moyenne observée par modèle sur 30 jours (agrégat sans donnée personnelle), mise en cache 10 minutes. */
async function observedLatencies(now: Date): Promise<Map<string, number>> {
  if (latencyCache && now.getTime() - latencyCache.at < 600_000) return latencyCache.map;
  const map = new Map<string, number>();
  try {
    const rows = await db.select({ model: schema.agentRuns.model, ms: sql<string>`avg(${schema.agentRuns.durationMs})` }).from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.mode, "LLM"), ne(schema.agentRuns.operation, "bench"), isNotNull(schema.agentRuns.model), gte(schema.agentRuns.createdAt, new Date(now.getTime() - 30 * 86400_000)))).groupBy(schema.agentRuns.model);
    for (const r of rows) if (r.model) map.set(r.model, Number(r.ms));
  } catch { /* latence inconnue : le départage ignore ce critère */ }
  latencyCache = { at: now.getTime(), map };
  return map;
}
export const resetLatencyCache = () => { latencyCache = null; };

/** Fournisseur d'un modèle choisi à la main : le catalogue, sinon la liste des modèles de l'une des clés du propriétaire, sinon Anthropic (réglages historiques). */
function manualProviderOf(model: string, keys: Map<ProviderKey, OwnerKey>): ProviderKey {
  const c = catalogById(model);
  if (c) return c.provider;
  // un identifiant « 1min: » appartient à 1min.AI, jamais au repli Anthropic : sans clé 1min.AI, la cible est écartée (aucune donnée ne part ailleurs)
  if (model.startsWith(ONEMIN_PREFIX)) return "oneminai";
  for (const [p, k] of keys) if (k.models.some((m) => m.id === model)) return p;
  return "anthropic";
}

export async function resolveRouting(tenantId: string, agentId: AgentId | string, opts: { task?: TaskId; now?: Date } = {}): Promise<LlmRouting> {
  const now = opts.now ?? new Date();
  const keys = await loadOwnerKeys(tenantId);
  if (keys.size === 0) return NO_ROUTING("aucune_cle");
  const profile = profileFor(agentId, opts.task);
  const id = AGENT_BY_ID[agentId as AgentId] ? agentId : "direction";
  const [t] = await db.select({ settings: schema.tenants.settings }).from(schema.tenants).where(eq(schema.tenants.id, tenantId));
  const saved = ((t?.settings?.agentModels ?? {}) as Record<string, string>)[id] || null;
  const [book, rows, quals, latencyMs] = await Promise.all([
    getPriceBook(),
    db.select().from(schema.llmModels),
    db.select().from(schema.llmQualifications).where(eq(schema.llmQualifications.task, profile.qualifiedBy)),
    observedLatencies(now),
  ]);
  const ownerModels: Partial<Record<ProviderKey, Set<string>>> = {};
  for (const [p, k] of keys) ownerModels[p] = new Set(k.models.map((m) => m.id));
  // un choix manuel n'est honoré que s'il figure dans la liste de choix de l'agent (même règle que les pages et la validation serveur :
  // qualifié pour toutes ses tâches, routable, servi par la clé du propriétaire) ; sinon l'agent repasse en automatique.
  // Lecture seule : un agent n'écrit jamais en base ; le choix ignoré est retiré à la prochaine sauvegarde des modèles.
  let manual: string | null = saved;
  if (saved && saved.startsWith(ONEMIN_PREFIX)) {
    // 1min.AI : choix manuel seulement, sans prix ni qualification possibles (facturation en crédits). Honoré si la clé 1min.AI du propriétaire liste ce modèle ;
    // sinon l'agent repasse en automatique (jamais d'envoi ailleurs : voir manualProviderOf).
    const listed = ownerModels.oneminai;
    if (!keys.has("oneminai") || (listed && listed.size > 0 && !listed.has(saved))) manual = null;
  } else if (saved) {
    const mine = await db.select({ task: schema.llmQualifications.task }).from(schema.llmQualifications).where(and(eq(schema.llmQualifications.modelId, saved), eq(schema.llmQualifications.status, "QUALIFIED")));
    const routableMap = new Map(rows.filter((m) => m.modelId === saved).map((m) => [m.modelId, routableVerdict({ ...m, lifecycle: m.lifecycle as Lifecycle }, book.has(m.modelId), now).routable] as const));
    const ok = selectableModelsForAgent({ agentId: id, routable: routableMap, qualified: new Set(mine.map((q) => qualKey(saved, q.task))), ownerProviders: new Set(keys.keys()), ownerModels });
    if (!ok.some((m) => m.modelId === saved)) manual = null;
  }
  const cap = capFromSettings(t?.settings);
  const capRemainingUsd = cap === null ? null : capState(cap, await monthlySpendUsd(tenantId, now)).remainingUsd;
  const qualifications = new Map<string, Qualification>(quals.filter((q) => q.status === "QUALIFIED" || q.status === "SUSPENDED").map((q) => [q.modelId, { status: q.status as Qualification["status"], score: q.benchScore === null ? null : Number(q.benchScore) }]));

  const r = route({
    profile, manualModel: manual, manualProvider: manual ? manualProviderOf(manual, keys) : null, ownerProviders: new Set(keys.keys()), ownerModels,
    models: rows.filter((m) => isProviderKey(m.provider)).map((m) => ({ modelId: m.modelId, provider: m.provider as ProviderKey, tier: m.tier as "eco" | "intermediaire" | "premium", routable: routableVerdict({ ...m, lifecycle: m.lifecycle as Lifecycle }, book.has(m.modelId), now).routable })),
    qualifications, priceBook: book, latencyMs, defaultModel: serverDefaultModel(), capRemainingUsd,
  });
  const targets: GatewayTarget[] = r.targets.map((x) => ({ provider: providerByKey(x.provider), apiKey: keys.get(x.provider)!.apiKey, model: x.modelId, source: "utilisateur" as const }));
  return { targets, reason: r.reason, chosen: r.targets, estimatedCostUsd: r.targets[0]?.estimatedCostUsd ?? null };
}

/** Cibles de la passerelle pour un agent de ce propriétaire (US-070). */
export async function resolveTargets(tenantId: string, agentId: AgentId | string): Promise<GatewayTarget[]> {
  return (await resolveRouting(tenantId, agentId)).targets;
}

export type ProviderStatus = { provider: ProviderKey; keyHint: string; models: { id: string; name: string; createdAt: string | null }[]; modelsFetchedAt: Date | null; verifiedAt: Date | null };
export type LlmStatus = {
  /** « utilisateur » : au moins une clé du propriétaire ; « aucune » : mode déterministe */
  source: "utilisateur" | "aucune";
  providers: ProviderStatus[];
};

/** État de la configuration LLM du propriétaire, sans jamais exposer une clé. */
export async function getLlmStatus(tenantId: string): Promise<LlmStatus> {
  const rows = await db.select().from(schema.llmCredentials).where(eq(schema.llmCredentials.tenantId, tenantId));
  const providers: ProviderStatus[] = rows.filter((c): c is typeof c & { provider: ProviderKey } => isProviderKey(c.provider))
    .map((c) => ({ provider: c.provider, keyHint: c.keyHint, models: c.models, modelsFetchedAt: c.modelsFetchedAt, verifiedAt: c.verifiedAt }))
    .sort((a, b) => PROVIDER_KEYS.indexOf(a.provider) - PROVIDER_KEYS.indexOf(b.provider));
  return { source: providers.length ? "utilisateur" : "aucune", providers };
}

/** Libellé du modèle d'un agent pour l'affichage : le choix manuel, sinon « Automatique » ; null = mode déterministe (aucune clé). Pur. */
export function effectiveModel(source: LlmStatus["source"], agentModel: string | undefined | null): string | null {
  if (source === "aucune") return null;
  return agentModel || "automatique";
}

export type TestedModel = { id: string; name: string; provider: ProviderKey; tier: "eco" | "intermediaire" | "premium"; /** 1min.AI : proposé à la main, sans test possible (aucun prix publié) */ untested?: boolean };
/**
 * Modèles TESTÉS proposés à chaque agent (listes de choix) : qualifiés pour toutes ses tâches, routables, et servis par une clé du propriétaire.
 * Même règle que le choix manuel au routage et que la validation serveur.
 */
export async function loadTestedModels(tenantId: string): Promise<(agentId: string) => TestedModel[]> {
  const [keys, rows, book, quals] = await Promise.all([
    loadOwnerKeys(tenantId), db.select().from(schema.llmModels), getPriceBook(),
    db.select().from(schema.llmQualifications).where(eq(schema.llmQualifications.status, "QUALIFIED")),
  ]);
  const now = new Date();
  const routable = new Map(rows.map((m) => [m.modelId, routableVerdict({ ...m, lifecycle: m.lifecycle as Lifecycle }, book.has(m.modelId), now).routable] as const));
  const qualified = new Set(quals.map((q) => qualKey(q.modelId, q.task)));
  const ownerModels: Partial<Record<ProviderKey, Set<string>>> = {};
  for (const [p, k] of keys) ownerModels[p] = new Set(k.models.map((m) => m.id));
  const ownerProviders = new Set(keys.keys());
  // 1min.AI : modèles de la liste de la clé du propriétaire, proposés à tous les agents mais jamais testés (aucun prix par jeton publié, donc ni banc ni routage automatique)
  const oneMin: TestedModel[] = (keys.get("oneminai")?.models ?? []).map((m) => ({ id: m.id, name: `${PROVIDER_LABEL.oneminai} · ${m.name || m.id.slice(ONEMIN_PREFIX.length)}`, provider: "oneminai" as const, tier: "eco" as const, untested: true }));
  return (agentId) => [
    ...selectableModelsForAgent({ agentId, routable, qualified, ownerProviders, ownerModels })
      .map((m): TestedModel => ({ id: m.modelId, name: `${PROVIDER_LABEL[m.provider]} · ${m.label}`, provider: m.provider, tier: m.tier })),
    ...oneMin,
  ];
}

/** Libellé de l'option « Automatique » des listes de choix de modèle. */
export const AUTO_LABEL = "Automatique (le moins cher qui convient)";
