/**
 * Règles des alertes d'exploitation (US-120) : seuils et décisions, purs et testés (ops-rules.test.ts). Les seuils sont des constantes, pas des variables d'environnement :
 * ils sont calibrés pour un VPS à un seul exploitant (voir docs/observabilite.md) et les rendre réglables ne ferait que multiplier les réglages à décrire.
 */
import { fmtSpan, LATE_AFTER_CADENCES, type JobHealth } from "./jobs";

export const OPS_THRESHOLDS = {
  /** File d'erreurs d'ingestion (livraisons en échec ou interrompues, tous propriétaires) : alerte à partir de ce nombre… */
  ingestionOpenAt: 20,
  /** …résolue quand elle redescend à ce nombre ou moins (la moitié : pas de va-et-vient autour du seuil). */
  ingestionResolveAt: 10,
  /** Une lecture SuperHote ou PriceLabs compte comme « en échec répété » après ce nombre d'échecs consécutifs (délais croissants de 15 min, 30 min, 1 h : environ 1 h 45 d'échec). */
  integrationFailureStreak: 3,
  /** Alerte d'intégration quand au moins ce nombre de logements sont en échec répété (un seul logement relève de son propriétaire, pas de l'exploitant). */
  integrationMinProperties: 2,
  /** Erreurs serveur 5xx : alerte à partir de ce nombre dans la fenêtre… */
  http5xxOpenAt: 10,
  http5xxWindowMs: 5 * 60_000,
  /** …résolue quand la fenêtre n'en compte plus que ce nombre ou moins. */
  http5xxResolveAt: 2,
} as const;

/** Anti-spam des e-mails d'exploitation. */
export const OPS_MAIL = {
  /** Rappel d'une alerte toujours ouverte : au plus un par jour… */
  reminderEveryMs: 24 * 3600_000,
  /** …et au plus 3 rappels (4 e-mails au total par alerte). */
  maxReminders: 3,
  /** Tentatives d'envoi sans succès avant d'abandonner (l'alerte reste visible dans l'application). */
  maxAttempts: 5,
  /** Délai minimal entre deux tentatives pour une même alerte. */
  retryAfterMs: 4 * 60_000,
  /** Une alerte qui se rouvre moins d'une heure après un e-mail pour la même clé n'en renvoie pas (anti-clignotement). */
  reopenQuietMs: 3600_000,
  /** Plafond global : au plus 6 e-mails d'alerte par heure, toutes clés confondues (une panne générale ne noie pas la boîte). */
  maxPerHour: 6,
} as const;

export type Kind = "JOB_LATE" | "INGESTION_QUEUE" | "INTEGRATION_FAILING" | "HTTP_5XX";
export type OpsAction =
  | { action: "raise"; key: string; kind: Kind; severity: "CRITICAL" | "WARNING"; title: string; detail: string }
  | { action: "resolve"; key: string; resolution: string };

export type OpsInput = {
  jobs: JobHealth[];
  ingestion: { pending: number; abandoned: number };
  failing: { superhote: number; pricelabs: number };
  http5xx: number;
};

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const INTEGRATION_LABEL = { superhote: "SuperHote", pricelabs: "PriceLabs" } as const;

/**
 * Ce que l'instantané commande : une alerte à lever (ou rafraîchir) par anomalie en cours, une résolution pour chaque clé revenue à la normale.
 * `open` : clés des alertes actuellement ouvertes ; elles servent à l'hystérésis (une file entre les deux seuils garde son état).
 * Les actions « resolve » ne sont émises que pour les clés ouvertes : une évaluation saine ne produit aucune écriture.
 */
export function decideOps(s: OpsInput, open: ReadonlySet<string>): OpsAction[] {
  const out: OpsAction[] = [];
  const resolve = (key: string, resolution: string) => { if (open.has(key)) out.push({ action: "resolve", key, resolution }); };

  for (const j of s.jobs) {
    const key = `job:${j.name}`;
    if (j.state === "late") {
      out.push({ action: "raise", key, kind: "JOB_LATE", severity: j.critical ? "CRITICAL" : "WARNING",
        title: `Tâche planifiée en retard : ${j.label}`,
        detail: `Aucun passage réussi depuis ${fmtSpan(j.ageMs ?? 0)}, pour une cadence de ${fmtSpan(j.everyMs)} (alerte au-delà de ${LATE_AFTER_CADENCES} cadences).${j.lastFinished && !j.lastFinished.ok ? " Le dernier passage s'est terminé en erreur ; voir les journaux du serveur." : ""}` });
    } else resolve(key, j.state === "disabled" ? "La tâche est désactivée par la configuration." : "La tâche a de nouveau un passage réussi.");
  }

  const q = s.ingestion;
  if (q.pending >= OPS_THRESHOLDS.ingestionOpenAt) {
    out.push({ action: "raise", key: "ingestion-queue", kind: "INGESTION_QUEUE", severity: "WARNING",
      title: "La file des erreurs d'ingestion grossit",
      detail: `${plural(q.pending, "livraison SuperHote en échec ou interrompue", "livraisons SuperHote en échec ou interrompues")} sur l'ensemble de la plateforme (dont ${plural(q.abandoned, "abandonnée", "abandonnées")}), seuil ${OPS_THRESHOLDS.ingestionOpenAt}.` });
  } else if (q.pending <= OPS_THRESHOLDS.ingestionResolveAt) resolve("ingestion-queue", "La file des erreurs d'ingestion est redescendue.");

  for (const p of ["superhote", "pricelabs"] as const) {
    const key = `integration:${p}`, n = s.failing[p];
    if (n >= OPS_THRESHOLDS.integrationMinProperties) {
      out.push({ action: "raise", key, kind: "INTEGRATION_FAILING", severity: "CRITICAL",
        title: `${INTEGRATION_LABEL[p]} en échec répété sur plusieurs logements`,
        detail: `${plural(n, "logement a", "logements ont")} au moins ${OPS_THRESHOLDS.integrationFailureStreak} lectures ${INTEGRATION_LABEL[p]} consécutives en échec. Cause probable commune : service ${INTEGRATION_LABEL[p]} indisponible, changement d'API ou limite de requêtes.` });
    } else resolve(key, `Moins de ${OPS_THRESHOLDS.integrationMinProperties} logements sont encore en échec répété chez ${INTEGRATION_LABEL[p]}.`);
  }

  if (s.http5xx >= OPS_THRESHOLDS.http5xxOpenAt) {
    out.push({ action: "raise", key: "http-5xx", kind: "HTTP_5XX", severity: "CRITICAL",
      title: "Erreurs serveur 5xx en rafale",
      detail: `${s.http5xx} erreurs serveur (5xx) en ${fmtSpan(OPS_THRESHOLDS.http5xxWindowMs)} sur cette instance, seuil ${OPS_THRESHOLDS.http5xxOpenAt}. Chercher « "level":"error" » dans les journaux, avec le requestId.` });
  } else if (s.http5xx <= OPS_THRESHOLDS.http5xxResolveAt) resolve("http-5xx", "Les erreurs serveur 5xx sont redescendues.");

  return out;
}

/** Niveau global affiché dans le résumé de santé : « ok », « warning » (anomalie non critique) ou « critical ». */
export function overallLevel(s: OpsInput, openAlerts: { severity: string }[] = []): "ok" | "warning" | "critical" {
  if (openAlerts.some((a) => a.severity === "CRITICAL") || s.jobs.some((j) => j.state === "late" && j.critical)) return "critical";
  if (openAlerts.length || s.jobs.some((j) => j.state === "late") || s.ingestion.pending >= OPS_THRESHOLDS.ingestionOpenAt) return "warning";
  return "ok";
}
