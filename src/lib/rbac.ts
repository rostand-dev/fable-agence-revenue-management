/**
 * Rôles et droits (US-084, blueprint §2.2 RACI et §16.1).
 *
 * Module pur, sans accès base : il dit QUI peut faire QUOI dans le circuit de décision. Le serveur applique ces droits
 * (services de décision, API) ; les écrans ne font que masquer ce que le serveur refuserait de toute façon.
 *
 * Périmètre de l'épic 8 : le circuit de décision (approuver, rejeter, différer, rouvrir, exécuter, vérifier, revenir en arrière)
 * et la lecture du journal d'audit ; épic 10 : la tenue du registre des promotions (`promotion.manage`). La suppression d'un logement, définitive, est réservée
 * au propriétaire du compte et à l'administrateur (`property.delete`). L'export des données du compte et sa suppression (RGPD, US-123) sont réservés au seul propriétaire du compte (`account.data`) :
 * ils portent sur tout l'espace, pas sur la personne qui se connecte. Toutes les autres écritures sont aussi soumises aux rôles :
 * les logements (`property.manage`) les réglages de l'espace (`workspace.manage`) et l'équipe (`members.manage`, US-010). Le détail, écriture par écriture, est dans lib/rights-catalog.ts.
 */
export const ROLES = ["OWNER", "TENANT_ADMIN", "REVENUE_MANAGER", "ANALYST", "OTA_OPERATOR", "OWNER_VIEWER", "AUDITOR"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: "Propriétaire du compte",
  TENANT_ADMIN: "Administrateur",
  REVENUE_MANAGER: "Revenue manager",
  ANALYST: "Analyste",
  OTA_OPERATOR: "Opérateur OTA",
  OWNER_VIEWER: "Propriétaire du bien (lecture)",
  AUDITOR: "Auditeur",
};
export const ROLE_SUMMARY: Record<Role, string> = {
  OWNER: "Crée le compte : tous les droits, dont la gestion de l'équipe (y compris les propriétaires et administrateurs), la suppression d'un logement, l'export des données du compte et sa suppression.",
  TENANT_ADMIN: "Tous les droits, dont la lecture du journal d'audit, la suppression d'un logement et la gestion de l'équipe (hors propriétaires et administrateurs), sauf l'export et la suppression du compte (réservés au propriétaire du compte).",
  REVENUE_MANAGER: "Arbitre les dossiers, supervise l'exécution et peut revenir en arrière ; gère les logements, sans les supprimer ni régler l'espace.",
  ANALYST: "Lit les dossiers, les analyses et les preuves ; ne décide rien.",
  OTA_OPERATOR: "Applique et prouve les procédures manuelles sur les canaux, tient le registre des promotions, puis relit ; ne décide pas.",
  OWNER_VIEWER: "Suit la performance et les décisions du bien, en lecture seule.",
  AUDITOR: "Lit les dossiers et le journal d'audit, sans pouvoir rien modifier.",
};

export const PERMISSIONS = ["decision.decide", "action.execute.api", "action.execute.manual", "action.verify", "action.rollback", "audit.read", "promotion.manage", "report.certify", "property.delete", "property.manage", "workspace.manage", "members.manage", "account.data"] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABEL: Record<Permission, string> = {
  "decision.decide": "Approuver, rejeter, différer ou rouvrir un dossier",
  "action.execute.api": "Exécuter une action par écriture PriceLabs ou tâche interne",
  "action.execute.manual": "Appliquer une procédure manuelle sur un canal et la déclarer",
  "action.verify": "Vérifier une action exécutée",
  "action.rollback": "Lancer un retour arrière",
  "audit.read": "Lire le journal d'audit",
  "promotion.manage": "Tenir le registre des promotions (déclarer, modifier, terminer)",
  "report.certify": "Préparer, retoucher et certifier le rapport mensuel",
  "property.delete": "Supprimer un logement",
  "property.manage": "Gérer les logements : dossier, annonces, connexions, stratégie et coupe-circuits",
  "workspace.manage": "Régler l'espace : nom, clés et modèles d'IA, plafond, priorisation et démonstration",
  "members.manage": "Gérer l'équipe : inviter des membres, changer leur rôle, les retirer",
  "account.data": "Exporter les données du compte et en demander la suppression définitive (RGPD)",
};
/** Verbe de refus, à la forme infinitive : « votre rôle ne permet pas de … ». */
const DENY_VERB: Record<Permission, string> = {
  "decision.decide": "décider d'un dossier (approuver, rejeter, différer ou rouvrir)",
  "action.execute.api": "exécuter une action par écriture PriceLabs ou tâche interne",
  "action.execute.manual": "appliquer une procédure manuelle",
  "action.verify": "vérifier une action exécutée",
  "action.rollback": "lancer un retour arrière",
  "audit.read": "lire le journal d'audit",
  "promotion.manage": "tenir le registre des promotions (déclarer, modifier ou terminer une promotion)",
  "report.certify": "préparer, retoucher ou certifier un rapport mensuel",
  "property.delete": "supprimer un logement",
  "property.manage": "gérer les logements (dossier, annonces, connexions, stratégie, coupe-circuits)",
  "workspace.manage": "régler l'espace (nom, clés et modèles d'IA, plafond, priorisation, démonstration)",
  "members.manage": "gérer l'équipe (inviter, changer un rôle, retirer un membre)",
  "account.data": "exporter les données du compte ou en demander la suppression (réservé au propriétaire du compte)",
};

const FULL: readonly Permission[] = PERMISSIONS;
/** Matrice des droits : une ligne par rôle, aucune exception ailleurs dans le code. */
export const GRANTS: Record<Role, readonly Permission[]> = {
  OWNER: FULL,
  TENANT_ADMIN: FULL.filter((p) => p !== "account.data"),
  REVENUE_MANAGER: FULL.filter((p) => p !== "property.delete" && p !== "workspace.manage" && p !== "members.manage" && p !== "account.data"),
  ANALYST: [],
  OTA_OPERATOR: ["action.execute.manual", "action.verify", "promotion.manage"],
  OWNER_VIEWER: [],
  AUDITOR: ["audit.read"],
};

export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);
/** Une valeur inconnue en base ne donne jamais de droit : elle est lue comme « lecture seule ». */
export const normalizeRole = (raw: unknown): Role => (isRole(raw) ? raw : "OWNER_VIEWER");

export const can = (role: Role, permission: Permission): boolean => GRANTS[role].includes(permission);

/**
 * Équipe (US-010) : rôles qu'un membre peut en confier à un autre. Seul un propriétaire du compte accorde (ou retire) un rôle de direction (propriétaire, administrateur) ;
 * un administrateur gère les autres rôles. Fonctions pures : le serveur les applique (lib/members/service.ts), l'écran ne fait que masquer.
 */
export const LEADERSHIP_ROLES: readonly Role[] = ["OWNER", "TENANT_ADMIN"];
export const isLeadership = (r: Role): boolean => LEADERSHIP_ROLES.includes(r);
/** `actor` peut-il accorder le rôle `role` (invitation, promotion) ? */
export const canGrantRole = (actor: Role, role: Role): boolean => can(actor, "members.manage") && (!isLeadership(role) || actor === "OWNER");
/** `actor` peut-il modifier le rôle de `target`, ou le retirer ? Un administrateur ne touche ni à un propriétaire ni à un autre administrateur. */
export const canManageMember = (actor: Role, target: Role): boolean => can(actor, "members.manage") && (!isLeadership(target) || actor === "OWNER");

/** Mode d'exécution d'une action (voir `executionMode` des options) → droit requis. */
export const executePermission = (mode: string | null | undefined): Permission => (mode === "MANUAL_RUNBOOK" ? "action.execute.manual" : "action.execute.api");

export const denyMessage = (role: Role, permission: Permission): string => `Votre rôle (${ROLE_LABEL[role]}) ne permet pas de ${DENY_VERB[permission]}.`;

/** Rôles qui possèdent un droit, pour dire à qui s'adresser. */
export const rolesWith = (permission: Permission): Role[] => ROLES.filter((r) => can(r, permission));
