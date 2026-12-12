/**
 * Catalogue des événements du journal d'audit (US-012, blueprint §12.4 et §13.1).
 *
 * Module pur (aucun accès base) : il dit QUELS événements existent, dans quelle famille, avec quel libellé.
 * Un événement absent d'ici ne peut pas être enregistré proprement : `recordAudit` le refuse en test, le signale en production.
 */
import { isTravellerKey } from "../privacy/pii";

export type AuditCategory = "APPROVAL" | "EXECUTION" | "CONFIGURATION" | "INTEGRATION" | "ACCESS" | "SYSTEM";

export const AUDIT_CATEGORIES: Record<AuditCategory, { label: string; hint: string }> = {
  APPROVAL: { label: "Décisions", hint: "Approbations, rejets, reports, inactions" },
  EXECUTION: { label: "Exécutions", hint: "Exécution, vérification, retour arrière, mesure" },
  CONFIGURATION: { label: "Réglages", hint: "Logements, coûts, équipe, modèles, fonctionnalités" },
  INTEGRATION: { label: "Intégrations", hint: "PriceLabs, SuperHote, coupe-circuit" },
  ACCESS: { label: "Accès", hint: "Création de compte, connexion, mot de passe" },
  SYSTEM: { label: "Système", hint: "Revues, démonstration, relectures" },
};
export const AUDIT_CATEGORY_ORDER: AuditCategory[] = ["APPROVAL", "EXECUTION", "CONFIGURATION", "INTEGRATION", "ACCESS", "SYSTEM"];

/** type → famille et libellé court (affiché dans le journal à la place du code technique) */
export const AUDIT_TYPES = {
  // décisions et approbations
  "action.approved": { category: "APPROVAL", label: "Action approuvée" },
  "opportunity.rejected": { category: "APPROVAL", label: "Proposition rejetée" },
  "opportunity.no_action": { category: "APPROVAL", label: "Inaction retenue" },
  "opportunity.deferred": { category: "APPROVAL", label: "Dossier différé" },
  "opportunity.reopened": { category: "APPROVAL", label: "Dossier rouvert" },
  // exécution et mesure
  "action.executed": { category: "EXECUTION", label: "Action exécutée" },
  "action.failed": { category: "EXECUTION", label: "Exécution en échec" },
  "action.precondition_failed": { category: "EXECUTION", label: "Précondition d'écriture non remplie" },
  "action.verified": { category: "EXECUTION", label: "Action vérifiée" },
  "action.verification_failed": { category: "EXECUTION", label: "Vérification en échec" },
  "promotion.verified": { category: "EXECUTION", label: "Promotion vérifiée dans l'extranet" },
  "action.mismatch_reported": { category: "EXECUTION", label: "Écart constaté : action arrêtée" },
  "runbook.step_checked": { category: "EXECUTION", label: "Étape du guide cochée" },
  "runbook.step_unchecked": { category: "EXECUTION", label: "Étape du guide décochée" },
  "action.rollback_failed": { category: "EXECUTION", label: "Retour arrière en échec" },
  "alert.raised": { category: "EXECUTION", label: "Alerte d'exécution levée" },
  "alert.acknowledged": { category: "EXECUTION", label: "Alerte d'exécution prise en compte" },
  "alert.reopened": { category: "EXECUTION", label: "Prise en compte d'une alerte annulée" },
  "action.rolled_back": { category: "EXECUTION", label: "Retour arrière" },
  "witness.started": { category: "EXECUTION", label: "Écriture témoin lancée" },
  "witness.verified": { category: "EXECUTION", label: "Écriture témoin vérifiée" },
  "witness.failed": { category: "EXECUTION", label: "Écriture témoin en échec" },
  "witness.refused": { category: "EXECUTION", label: "Écriture témoin refusée" },
  "experiment.measured": { category: "EXECUTION", label: "Résultat mesuré" },
  // réglages
  "property.created": { category: "CONFIGURATION", label: "Logement créé" },
  "property.draft_saved": { category: "CONFIGURATION", label: "Saisie enregistrée" },
  "property.updated": { category: "CONFIGURATION", label: "Logement modifié" },
  "property.rules_saved": { category: "CONFIGURATION", label: "Règles de vente enregistrées" },
  "property.economics_versioned": { category: "CONFIGURATION", label: "Version du modèle économique enregistrée" },
  "property.costs_validated": { category: "CONFIGURATION", label: "Coûts et seuils validés" },
  "property.strategy_synced": { category: "CONFIGURATION", label: "Stratégie relue depuis PriceLabs" },
  "property.launched": { category: "CONFIGURATION", label: "Observation lancée" },
  "property.activated": { category: "CONFIGURATION", label: "Logement activé" },
  "property.floors_validated": { category: "CONFIGURATION", label: "Planchers validés" },
  "property.booking_collection_set": { category: "CONFIGURATION", label: "Encaissement Booking.com déclaré" },
  "property.pilot_set": { category: "CONFIGURATION", label: "Logement pilote : réglage modifié" },
  "property.reconciliation_recorded": { category: "CONFIGURATION", label: "Rapprochement de réservations attesté" },
  "property.statement_imported": { category: "CONFIGURATION", label: "Relevé de plateforme importé" },
  "property.statement_removed": { category: "CONFIGURATION", label: "Relevé de plateforme retiré" },
  "property.guest_refund_confirmed": { category: "CONFIGURATION", label: "Remboursement voyageur confirmé" },
  "property.guest_refund_removed": { category: "CONFIGURATION", label: "Remboursement voyageur retiré" },
  "property.booking_tax_confirmed": { category: "CONFIGURATION", label: "Taxe de séjour confirmée d'après un relevé" },
  "property.statement_amounts_confirmed": { category: "CONFIGURATION", label: "Montants repris d'un relevé" },
  "property.statement_confirmation_removed": { category: "CONFIGURATION", label: "Confirmation d'après relevé retirée" },
  "property.deleted": { category: "CONFIGURATION", label: "Logement supprimé" },
  "owner.created": { category: "CONFIGURATION", label: "Propriétaire créé" },
  "owner.updated": { category: "CONFIGURATION", label: "Propriétaire modifié" },
  "owner.deleted": { category: "CONFIGURATION", label: "Propriétaire supprimé" },
  "listing.created": { category: "CONFIGURATION", label: "Annonce créée" },
  "listing.updated": { category: "CONFIGURATION", label: "Annonce modifiée" },
  "listing.archived": { category: "CONFIGURATION", label: "Annonce archivée" },
  "listing.restored": { category: "CONFIGURATION", label: "Annonce rétablie" },
  "listing.deleted": { category: "CONFIGURATION", label: "Annonce supprimée" },
  "mapping.confirmed": { category: "CONFIGURATION", label: "Mapping des identifiants confirmé" },
  "report.drafted": { category: "EXECUTION", label: "Rapport mensuel préparé" },
  "report.edited": { category: "EXECUTION", label: "Texte du rapport mensuel retouché" },
  "report.certified": { category: "APPROVAL", label: "Rapport mensuel certifié" },
  "report.reopened": { category: "EXECUTION", label: "Nouvelle version du rapport mensuel ouverte" },
  "report.exported": { category: "EXECUTION", label: "Rapport ou historique exporté" },
  "promotion.declared": { category: "CONFIGURATION", label: "Promotion déclarée au registre" },
  "promotion.updated": { category: "CONFIGURATION", label: "Promotion modifiée au registre" },
  "promotion.ended": { category: "CONFIGURATION", label: "Promotion terminée" },
  "promotion.expired": { category: "CONFIGURATION", label: "Promotion expirée (séjours terminés)" },
  "strategy.draft_saved": { category: "CONFIGURATION", label: "Brouillon de stratégie enregistré" },
  "strategy.draft_discarded": { category: "CONFIGURATION", label: "Brouillon de stratégie abandonné" },
  "strategy.published": { category: "CONFIGURATION", label: "Stratégie publiée" },
  "strategy.rolled_back": { category: "CONFIGURATION", label: "Stratégie restaurée" },
  "tenant.renamed": { category: "CONFIGURATION", label: "Espace renommé" },
  "flag.changed": { category: "CONFIGURATION", label: "Fonction activée ou désactivée" },
  "settings.agents_renamed": { category: "CONFIGURATION", label: "Prénoms de l'équipe modifiés" },
  "settings.scoring_updated": { category: "CONFIGURATION", label: "Priorisation des dossiers modifiée" },
  "llm.key_saved": { category: "CONFIGURATION", label: "Clé Anthropic enregistrée" },
  "llm.key_removed": { category: "CONFIGURATION", label: "Clé Anthropic supprimée" },
  "llm.models_saved": { category: "CONFIGURATION", label: "Modèles par agent enregistrés" },
  "llm.model_saved": { category: "CONFIGURATION", label: "Modèle d'un agent modifié" },
  "llm.models_refreshed": { category: "CONFIGURATION", label: "Liste des modèles actualisée" },
  "llm.price_validated": { category: "CONFIGURATION", label: "Changement de prix d'un modèle validé" },
  "llm.price_rejected": { category: "CONFIGURATION", label: "Changement de prix d'un modèle refusé" },
  "llm.cap_saved": { category: "CONFIGURATION", label: "Plafond mensuel de dépense des modèles modifié" },
  "llm.bench_failed": { category: "CONFIGURATION", label: "Test d'un modèle interrompu" },
  "llm.bench_run": { category: "CONFIGURATION", label: "Test d'un modèle lancé" },
  // intégrations
  "integration.kill_switch_on": { category: "INTEGRATION", label: "Coupe-circuit activé" },
  "integration.kill_switch_off": { category: "INTEGRATION", label: "Coupe-circuit levé" },
  "integration.pricelabs_connected": { category: "INTEGRATION", label: "PriceLabs connecté" },
  "integration.pricelabs_listing_linked": { category: "INTEGRATION", label: "Annonce PriceLabs rattachée" },
  "integration.pricelabs_listing_unlinked": { category: "INTEGRATION", label: "Annonce PriceLabs détachée" },
  "integration.pricelabs_tested": { category: "INTEGRATION", label: "Connexion PriceLabs testée" },
  "integration.pricelabs_listing_changed": { category: "INTEGRATION", label: "Annonce PriceLabs modifiée chez PriceLabs" },
  "integration.pricelabs_config_changed": { category: "INTEGRATION", label: "Configuration PriceLabs modifiée chez PriceLabs" },
  "integration.pricelabs_disconnected": { category: "INTEGRATION", label: "PriceLabs déconnecté" },
  "integration.superhote_connected": { category: "INTEGRATION", label: "SuperHote connecté" },
  "integration.superhote_rental_linked": { category: "INTEGRATION", label: "Logement SuperHote rattaché" },
  "integration.superhote_rental_unlinked": { category: "INTEGRATION", label: "Logement SuperHote détaché" },
  "integration.superhote_disconnected": { category: "INTEGRATION", label: "SuperHote déconnecté" },
  "integration.superhote_webhook_registered": { category: "INTEGRATION", label: "Webhooks SuperHote activés" },
  "integration.superhote_webhook_removed": { category: "INTEGRATION", label: "Webhooks SuperHote supprimés" },
  "integration.webhook_replayed": { category: "INTEGRATION", label: "Livraison SuperHote rejouée" },
  "integration.webhook_dismissed": { category: "INTEGRATION", label: "Livraison SuperHote écartée" },
  "reservations.channel_overrides": { category: "INTEGRATION", label: "Canaux de réservations précisés" },
  // accès
  "account.created": { category: "ACCESS", label: "Compte créé" },
  "account.login": { category: "ACCESS", label: "Connexion" },
  "account.password_changed": { category: "ACCESS", label: "Mot de passe modifié" },
  "account.login_remembered": { category: "ACCESS", label: "Connexion automatique (appareil reconnu)" },
  "account.logout_everywhere": { category: "ACCESS", label: "Déconnexion de tous les appareils" },
  // double authentification (US-010)
  "mfa.enabled": { category: "ACCESS", label: "Double authentification activée" },
  "mfa.disabled": { category: "ACCESS", label: "Double authentification désactivée" },
  "mfa.recovery_used": { category: "ACCESS", label: "Code de secours utilisé" },
  "mfa.attempts_limited": { category: "ACCESS", label: "Trop d'essais de second facteur" },
  "mfa.recovery_regenerated": { category: "ACCESS", label: "Codes de secours régénérés" },
  "passkey.added": { category: "ACCESS", label: "Passkey ajoutée" },
  "passkey.removed": { category: "ACCESS", label: "Passkey retirée" },
  "passkey.login": { category: "ACCESS", label: "Connexion par passkey" },
  "identity.linked": { category: "ACCESS", label: "Compte Google lié" },
  "identity.unlinked": { category: "ACCESS", label: "Compte Google délié" },
  // membres de l'espace (US-010) : l'invitation n'est désignée que par son identifiant tant qu'elle n'est pas acceptée (aucune adresse d'invité au journal)
  "member.invited": { category: "ACCESS", label: "Membre invité" },
  "member.invitation_revoked": { category: "ACCESS", label: "Invitation révoquée" },
  "member.joined": { category: "ACCESS", label: "Membre arrivé dans l'espace" },
  "member.role_changed": { category: "ACCESS", label: "Rôle d'un membre modifié" },
  "member.removed": { category: "ACCESS", label: "Membre retiré de l'espace" },
  "access.denied": { category: "ACCESS", label: "Action refusée (droits insuffisants)" },
  // données personnelles (US-123) : droits de la personne titulaire du compte, puis conservation
  "account.data_exported": { category: "ACCESS", label: "Export des données du compte" },
  "account.deletion_requested": { category: "ACCESS", label: "Suppression du compte demandée" },
  "account.deletion_cancelled": { category: "ACCESS", label: "Suppression du compte annulée" },
  "account.purged": { category: "SYSTEM", label: "Compte purgé définitivement" },
  "retention.pseudonymized": { category: "SYSTEM", label: "Identités de voyageurs pseudonymisées (conservation)" },
  // système
  "review.completed": { category: "SYSTEM", label: "Revue terminée" },
  "demo.seeded": { category: "SYSTEM", label: "Démonstration installée" },
} as const satisfies Record<string, { category: AuditCategory; label: string }>;

export type AuditType = keyof typeof AUDIT_TYPES;
/** Événements que plus aucun code n'écrit, gardés pour nommer et classer les entrées déjà au journal. */
export const RETIRED_AUDIT_TYPES: readonly AuditType[] = ["property.reconciliation_recorded"];
export const isAuditType = (v: string): v is AuditType => Object.prototype.hasOwnProperty.call(AUDIT_TYPES, v);
/** Libellé lisible ; un type inconnu (ancien événement) reste affiché tel quel plutôt que masqué. */
export const auditLabel = (type: string): string => (isAuditType(type) ? AUDIT_TYPES[type].label : type);
export const auditCategoryOf = (type: string): AuditCategory => (isAuditType(type) ? AUDIT_TYPES[type].category : "SYSTEM");
export const typesOfCategory = (c: AuditCategory): AuditType[] => (Object.keys(AUDIT_TYPES) as AuditType[]).filter((t) => AUDIT_TYPES[t].category === c);
export const isAuditCategory = (v: unknown): v is AuditCategory => typeof v === "string" && Object.prototype.hasOwnProperty.call(AUDIT_CATEGORIES, v);

/** Auteur d'un événement : `user:<id>`, `agent:<id>`, `system` ou `demo`. */
export const userActor = (userId: string) => "user:" + userId;
export const agentActor = (agentId: string) => "agent:" + agentId;

/** Ce qui ne doit jamais entrer dans le journal : secrets, jetons, mots de passe. Les valeurs sont masquées, la clé reste visible. */
const SECRET_KEY = /(secret|token|jeton|password|passwd|mot_?de_?passe|api_?key|apikey|key_?enc|authorization|cookie|private_?key|credential|bearer|pwd|otp|passphrase)/i;
export const MASKED = "[masqué]";
export function redactPayload(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return MASKED;
  if (Array.isArray(value)) return value.map((v) => redactPayload(v, depth + 1));
  // US-034 : l'identité d'un voyageur (nom, e-mail, téléphone, notes privées…) n'entre jamais dans le journal
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEY.test(k) || isTravellerKey(k) ? MASKED : redactPayload(v, depth + 1)]));
}
