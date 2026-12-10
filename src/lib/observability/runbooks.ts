/**
 * Runbooks d'incident (US-122) : à chaque alerte, la procédure qui la traite. Module pur (aucun accès base) : l'écran « Santé de la plateforme », l'écran « Alertes »,
 * les e-mails d'alerte et le test runbooks.test.ts s'appuient sur la même table. Les fichiers sont dans docs/runbooks/ ; le lien pointe vers leur version sur GitHub
 * (dépôt public, lisible depuis un téléphone sans accès au VPS). Une alerte dont le type n'a pas de runbook propre renvoie à l'index (README), jamais à une page inexistante.
 */
export const RUNBOOKS_BASE_URL = "https://github.com/rostand-dev/fable-agence-revenue-management/blob/main/docs/runbooks/";

/** Identifiant de runbook → nom du fichier (sans « .md ») dans docs/runbooks/. */
export const RUNBOOKS = {
  index: "README",
  application: "application-indisponible",
  base: "base-de-donnees-indisponible",
  restauration: "restauration-sauvegarde",
  superhote: "superhote-degrade",
  pricelabsLecture: "pricelabs-lecture-degradee",
  pricelabsEcriture: "pricelabs-ecriture-en-echec",
  tacheEnRetard: "tache-planifiee-en-retard",
  secret: "fuite-de-secret",
  violation: "violation-donnees-personnelles",
  resend: "resend-en-panne",
  llm: "fournisseur-llm-en-panne",
  postMortem: "modele-post-mortem",
} as const;
export type RunbookId = keyof typeof RUNBOOKS;

/** Adresse GitHub du runbook. */
export const runbookUrl = (id: RunbookId): string => `${RUNBOOKS_BASE_URL}${RUNBOOKS[id]}.md`;

/**
 * Alertes d'exploitation (platform_alerts) : le runbook se déduit de la clé de dédoublonnage (`job:<tâche>`, `ingestion-queue`, `integration:<fournisseur>`, `http-5xx`),
 * à défaut du type (`kind`). Voir ops-rules.ts pour les clés que decideOps lève.
 */
export function opsAlertRunbook(a: { dedupeKey: string; kind: string }): RunbookId {
  const key = a.dedupeKey;
  if (key.startsWith("job:")) return "tacheEnRetard";
  if (key === "ingestion-queue") return "superhote";
  if (key === "integration:superhote") return "superhote";
  if (key === "integration:pricelabs") return "pricelabsLecture";
  if (key === "http-5xx") return "application";
  switch (a.kind) {
    case "JOB_LATE": return "tacheEnRetard";
    case "INGESTION_QUEUE": return "superhote";
    case "INTEGRATION_FAILING": return "superhote";
    case "HTTP_5XX": return "application";
    default: return "index";
  }
}

/**
 * Alertes d'exécution (execution_alerts, US-094) : un runbook par type. UNREADABLE (PriceLabs n'a pas pu être relu) relève de la lecture ; tous les autres
 * types touchent l'écriture chez PriceLabs ou la procédure manuelle qui la remplace.
 */
export const EXECUTION_ALERT_RUNBOOKS: Record<string, RunbookId> = {
  WRITE_FAILED: "pricelabsEcriture",
  WRITE_UNCONFIRMED: "pricelabsEcriture",
  ROLLBACK_FAILED: "pricelabsEcriture",
  PRECONDITION_FAILED: "pricelabsEcriture",
  DRIFT: "pricelabsEcriture",
  STUCK: "pricelabsEcriture",
  STUCK_WRITE: "pricelabsEcriture",
  PROMO_MISMATCH: "pricelabsEcriture",
  UNREADABLE: "pricelabsLecture",
};
export const executionAlertRunbook = (kind: string): RunbookId => EXECUTION_ALERT_RUNBOOKS[kind] ?? "index";
