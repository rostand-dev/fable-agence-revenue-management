/**
 * Périmètre de données des conversations avec les agents.
 *
 * Module pur (sans base) : il dit QUELS domaines de données un agent peut voir, puis lesquels l'utilisateur connecté peut lire.
 * Règle : domaines lisibles = périmètre de l'agent ∩ domaines permis par le rôle de l'utilisateur.
 * La direction (Lina) voit le périmètre de tous les autres agents ; l'inverse n'est jamais vrai.
 */
import type { Role } from "../rbac";
import type { AgentId } from "./registry";

export const DOMAINS = ["portefeuille", "dossiers", "donnees", "marche", "tarif", "distribution", "annonce", "controle", "mesure"] as const;
export type Domain = (typeof DOMAINS)[number];

export const DOMAIN_LABEL: Record<Domain, string> = {
  portefeuille: "logements du portefeuille", dossiers: "file des dossiers", donnees: "qualité et fraîcheur des données", marche: "signaux de marché",
  tarif: "stratégie tarifaire et actions", distribution: "promotions", annonce: "qualité d'annonce", controle: "verdicts de l'auditeur", mesure: "indicateurs certifiés",
};

/** Périmètre propre de chaque poste. La direction n'en a pas de propre : elle hérite de tous (voir `agentScope`). */
const OWN_SCOPE: Record<Exclude<AgentId, "direction">, readonly Domain[]> = {
  onboarding: ["portefeuille", "donnees"],
  marche: ["portefeuille", "marche"],
  pricing: ["portefeuille", "tarif"],
  distribution: ["portefeuille", "distribution"],
  annonce: ["portefeuille", "annonce"],
  // l'auditeur reste indépendant : il ne voit que les dossiers et ses propres verdicts, pas les données des autres postes
  audit: ["dossiers", "controle"],
  reporting: ["portefeuille", "mesure", "dossiers"],
};

/** Domaines que voit un agent : les siens ; la direction voit l'union de tous. */
export function agentScope(agentId: AgentId): readonly Domain[] {
  if (agentId === "direction") return DOMAINS;
  return OWN_SCOPE[agentId] ?? [];
}

/** Domaines que le rôle de l'utilisateur peut lire : le propriétaire du bien (lecture) suit la performance et les décisions, sans les coûts, la stratégie ni les contrôles internes. */
export function roleDomains(role: Role): readonly Domain[] {
  return role === "OWNER_VIEWER" ? ["portefeuille", "dossiers", "mesure"] : DOMAINS;
}

/** Domaines effectivement injectés dans une conversation : périmètre de l'agent ∩ droits de l'utilisateur. */
export function allowedDomains(agentId: AgentId, role: Role): Domain[] {
  const own = new Set(agentScope(agentId)), ok = new Set(roleDomains(role));
  return DOMAINS.filter((d) => own.has(d) && ok.has(d));
}
