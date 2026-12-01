/** Types de tâches en arrière-plan, leurs étapes et leurs textes. Partagé par le serveur et l'écran. */
export type JobType = "REVIEW" | "SUPERHOTE_SYNC" | "PRICELABS_SYNC" | "REPORT" | "STATEMENT_IMPORT";
export const JOB_TYPES: JobType[] = ["REVIEW", "SUPERHOTE_SYNC", "PRICELABS_SYNC", "REPORT", "STATEMENT_IMPORT"];

/** Étapes réellement enchaînées par le serveur, dans l'ordre : l'écran n'en invente pas d'autres. */
export const JOB_STEPS: Record<JobType, string[]> = {
  REVIEW: ["Analyse des logements et mise à jour des dossiers"],
  SUPERHOTE_SYNC: ["Lecture des réservations et du calendrier SuperHote", "Revue des dossiers"],
  PRICELABS_SYNC: ["Lecture de la grille de prix PriceLabs", "Revue des dossiers"],
  REPORT: ["Relecture des chiffres du mois et rédaction du brouillon"],
  STATEMENT_IMPORT: ["Lecture du relevé et rapprochement des réservations"],
};

/** Ce qui est dit quand la même tâche tourne déjà. */
export const JOB_ALREADY: Record<JobType, string> = {
  REVIEW: "Une revue est déjà en cours",
  SUPERHOTE_SYNC: "Une lecture SuperHote est déjà en cours pour ce logement",
  PRICELABS_SYNC: "Une lecture PriceLabs est déjà en cours pour ce logement",
  REPORT: "Une préparation de rapport est déjà en cours pour ce logement",
  STATEMENT_IMPORT: "Un import de relevé est déjà en cours pour ce logement",
};
/** Message de lancement (réponse immédiate du bouton). */
export const JOB_LAUNCHED: Record<JobType, string> = {
  REVIEW: "Revue lancée en arrière-plan.",
  SUPERHOTE_SYNC: "Lecture SuperHote lancée en arrière-plan.",
  PRICELABS_SYNC: "Lecture PriceLabs lancée en arrière-plan.",
  REPORT: "Préparation du rapport lancée en arrière-plan.",
  STATEMENT_IMPORT: "Import du relevé lancé en arrière-plan.",
};

export type JobStatus = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
/** Ce que l'écran reçoit d'une tâche. Aucune donnée d'entrée (texte de relevé) n'en fait partie. */
export type JobView = { id: string; type: JobType; label: string; status: JobStatus; steps: string[]; stepIndex: number; message: string | null; isError: boolean };
export const isActive = (s: JobStatus) => s === "QUEUED" || s === "RUNNING";
