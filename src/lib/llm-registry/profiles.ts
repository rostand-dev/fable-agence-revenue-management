/**
 * Profils de tâche du routeur LLM (plan « routeur LLM », section 5).
 * Pur : aucune base, aucun réseau. Un profil dit quel niveau de modèle une tâche exige, si le routeur peut monter de niveau
 * en cas d'échec, et quelle taille d'appel il faut compter pour estimer un coût avant l'appel.
 */
import { AGENT_BY_ID } from "../agents/registry";
import type { PromptId } from "../agents/prompts";
import { TIER_RANK, type ProviderKey, type Tier } from "./catalog";

export type TaskId = PromptId | "chat";

export type TaskProfile = {
  task: TaskId;
  /** Niveau minimal accepté en mode automatique */
  minTier: Tier;
  /** Niveau maximal vers lequel le routeur peut monter */
  maxTier: Tier;
  /** Monter de niveau (jusqu'à 3 cibles de niveaux croissants) quand le modèle économique échoue */
  escalate: boolean;
  /** Jamais rétrogradé : seul un modèle du niveau minimal est candidat en automatique (Victor, l'auditeur) */
  neverDowngrade: boolean;
  /** Tâche dont l'aptitude (qualification) fait foi pour ce profil */
  qualifiedBy: PromptId;
  /** Fournisseurs autorisés pour cette tâche (le chat en flux n'existe que chez Anthropic) */
  providers: readonly ProviderKey[] | null;
  /**
   * Quand `providers` limite le mode automatique (chat : Anthropic, réponse en flux), les autres fournisseurs restent permis dans deux cas :
   * le propriétaire a CHOISI un de leurs modèles pour l'agent, ou il n'a aucun modèle utilisable chez les fournisseurs autorisés.
   */
  openToOthers?: boolean;
  /** Taille d'appel typique, pour estimer le coût avant l'appel */
  estInputTokens: number;
  estOutputTokens: number;
};

const TEXT_TASK = { minTier: "eco", maxTier: "premium", escalate: true, neverDowngrade: false, providers: null, estInputTokens: 2500, estOutputTokens: 600 } as const;

export const PROFILES: Record<TaskId, TaskProfile> = {
  // Lina, Noor, Elias, Hugo : le moins cher qui convient, avec montée de niveau si besoin
  "direction.explain_action": { task: "direction.explain_action", qualifiedBy: "direction.explain_action", ...TEXT_TASK },
  "marche.market_analysis": { task: "marche.market_analysis", qualifiedBy: "marche.market_analysis", ...TEXT_TASK, estInputTokens: 3500 },
  "pricing.option_opinion": { task: "pricing.option_opinion", qualifiedBy: "pricing.option_opinion", ...TEXT_TASK },
  "distribution.option_opinion": { task: "distribution.option_opinion", qualifiedBy: "distribution.option_opinion", ...TEXT_TASK },
  // Théo, reporting propriétaire : le moins cher qui convient, avec montée de niveau si besoin
  "reporting.monthly_report": { task: "reporting.monthly_report", qualifiedBy: "reporting.monthly_report", ...TEXT_TASK, estInputTokens: 1800, estOutputTokens: 900 },
  "reporting.measure_reading": { task: "reporting.measure_reading", qualifiedBy: "reporting.measure_reading", ...TEXT_TASK, estInputTokens: 700, estOutputTokens: 150 },
  // Victor, l'auditeur indépendant : toujours le niveau premium, jamais rétrogradé
  "audit.independent_review": { task: "audit.independent_review", minTier: "premium", maxTier: "premium", escalate: false, neverDowngrade: true, qualifiedBy: "audit.independent_review", providers: null, estInputTokens: 3000, estOutputTokens: 450 },
  // Conversation avec un agent : économique, sans montée de niveau. Automatique : Anthropic d'abord (réponse en flux) ; un choix manuel ou l'absence de clé Anthropic ouvrent les autres fournisseurs (réponse d'un seul bloc)
  chat: { task: "chat", minTier: "eco", maxTier: "eco", escalate: false, neverDowngrade: false, qualifiedBy: "direction.explain_action", providers: ["anthropic"], openToOthers: true, estInputTokens: 1800, estOutputTokens: 500 },
};

/** Tâche d'un agent quand elle n'est pas donnée explicitement (une seule tâche à base de modèle par agent). */
export const TASK_OF_AGENT: Record<string, TaskId> = {
  direction: "direction.explain_action", marche: "marche.market_analysis", pricing: "pricing.option_opinion", distribution: "distribution.option_opinion", audit: "audit.independent_review", reporting: "reporting.monthly_report",
};

/**
 * Tâches à base de modèle de chaque agent (une seule par défaut ; Théo en a deux). Les autres agents n'ont pas de tâche propre :
 * leur modèle ne sert qu'à leur conversation.
 */
export const TASKS_OF_AGENT: Record<string, readonly PromptId[]> = {
  direction: ["direction.explain_action"], marche: ["marche.market_analysis"], pricing: ["pricing.option_opinion"], distribution: ["distribution.option_opinion"],
  audit: ["audit.independent_review"], reporting: ["reporting.monthly_report", "reporting.measure_reading"],
};
/** Tâche dont la qualification fait foi pour la conversation (chat) de n'importe quel agent. */
export const CHAT_QUALIFIED_BY: PromptId = PROFILES.chat.qualifiedBy;

/** Tâches qu'un modèle doit avoir réussies pour être proposé à un agent : ses tâches propres, plus la conversation. */
export function requiredTasks(agentId: string): PromptId[] {
  return [...new Set<PromptId>([...(TASKS_OF_AGENT[agentId] ?? []), CHAT_QUALIFIED_BY])];
}

/** Le niveau d'un modèle est accepté par le profil d'une tâche (un modèle économique n'est jamais testé pour l'audit premium). Pur. */
export function profileAccepts(task: PromptId, tier: Tier): boolean {
  const p = PROFILES[task];
  return TIER_RANK[tier] >= TIER_RANK[p.minTier] && TIER_RANK[tier] <= TIER_RANK[p.maxTier] && (!p.neverDowngrade || tier === p.minTier);
}

export function profileFor(agentId: string, task?: TaskId): TaskProfile {
  if (task) return PROFILES[task];
  const id = AGENT_BY_ID[agentId as keyof typeof AGENT_BY_ID] ? agentId : "direction";
  return PROFILES[TASK_OF_AGENT[id] ?? "direction.explain_action"];
}
