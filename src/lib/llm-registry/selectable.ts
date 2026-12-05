/**
 * Modèles proposés dans les listes de choix d'un agent : uniquement les modèles TESTÉS (qualifiés par le banc d'évaluation).
 * Pur : aucune base, aucun réseau. Une seule source pour les pages, la validation serveur et le routeur (un choix manuel non testé repasse en automatique).
 *
 * Un modèle est proposé à un agent s'il est qualifié pour TOUTES les tâches de cet agent (conversation comprise), au catalogue,
 * routable (actif, prix connu), servi par une clé du propriétaire et présent dans la liste de cette clé.
 * Une suspension (échecs observés) retire le modèle des listes : seul le statut « qualifié » compte.
 */
import { CATALOG, type CatalogModel, type ProviderKey } from "./catalog";
import { profileAccepts, requiredTasks } from "./profiles";

/** Clé d'une qualification : « modèle|tâche ». */
export const qualKey = (modelId: string, task: string) => `${modelId}|${task}`;

export type SelectableInput = {
  agentId: string;
  /** Verdict de routage de chaque modèle du registre (actif, prix connu, non alias) ; un modèle absent n'est pas routable */
  routable: ReadonlyMap<string, boolean>;
  /** Couples « modèle|tâche » au statut QUALIFIED */
  qualified: ReadonlySet<string>;
  ownerProviders: ReadonlySet<ProviderKey>;
  /** Liste de chaque clé du propriétaire ; vide ou absente = liste inconnue (ne filtre pas, comme le routeur) */
  ownerModels: Partial<Record<ProviderKey, ReadonlySet<string>>>;
};

/** Ce modèle est-il testé pour cet agent ? (qualifié pour chacune de ses tâches, et ces tâches acceptent son niveau). */
export function isTestedFor(agentId: string, model: CatalogModel, qualified: ReadonlySet<string>): boolean {
  return requiredTasks(agentId).every((t) => profileAccepts(t, model.tier) && qualified.has(qualKey(model.modelId, t)));
}

export function selectableModelsForAgent(i: SelectableInput): CatalogModel[] {
  const out: CatalogModel[] = [];
  for (const m of CATALOG) {
    if (!i.routable.get(m.modelId) || !i.ownerProviders.has(m.provider)) continue;
    const seen = i.ownerModels[m.provider];
    if (seen && seen.size > 0 && !seen.has(m.modelId)) continue;
    if (isTestedFor(i.agentId, m, i.qualified)) out.push(m);
  }
  return out;
}
