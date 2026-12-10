import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { todayISO } from "../dates";
import { db, newId, schema } from "@/db";
import { recordAudit } from "../audit/log";
import { emailConfigured, sendEmail } from "../email/resend";
import { rolesWith } from "../rbac";
import { requestHash } from "../integrations/pricelabs-write";
import { readBackPriceLabsWrite, type SafePlan } from "./pricelabs-write";
import { trackJob } from "../observability/heartbeat";

// US-094 : alertes d'exécution PriceLabs. Une alerte naît au moment de l'échec (donc bien avant les 15 minutes du blueprint) ou à la surveillance planifiée
// (dérive, exécution bloquée). Une seule alerte non résolue par clé de dédoublonnage ; elle se résout d'elle-même quand la situation redevient conforme.
// Exigence du blueprint : notification en 15 minutes au plus. Pour les alertes de la surveillance, le pire cas est STUCK_AFTER_MS (ou PENDING_AFTER_MS) + cadence
// de la surveillance (executionWatchEveryMs) : 8 + 7 = 15 minutes au maximum, 8 + 5 = 13 avec la cadence par défaut (voir docs/epic-9-execution-pricelabs.md).
const { executionAlerts, revenueActions, externalWrites, properties, users } = schema;
export type Alert = typeof executionAlerts.$inferSelect;

export const ALERT_KINDS = {
  WRITE_FAILED: { severity: "WARNING", label: "Écriture refusée par PriceLabs" },
  WRITE_UNCONFIRMED: { severity: "CRITICAL", label: "Écriture non confirmée" },
  ROLLBACK_FAILED: { severity: "CRITICAL", label: "Retour arrière en échec" },
  PRECONDITION_FAILED: { severity: "WARNING", label: "Précondition non remplie" },
  DRIFT: { severity: "CRITICAL", label: "Écart chez PriceLabs" },
  STUCK: { severity: "CRITICAL", label: "Exécution bloquée" },
  STUCK_WRITE: { severity: "CRITICAL", label: "Écriture restée en préparation" },
  UNREADABLE: { severity: "WARNING", label: "Relecture impossible" },
  PROMO_MISMATCH: { severity: "WARNING", label: "Écart constaté dans l'extranet" },
} as const;
export type AlertKind = keyof typeof ALERT_KINDS;
export const isAlertKind = (k: string): k is AlertKind => k in ALERT_KINDS;

/** Une action restée « en exécution » plus longtemps est considérée comme bloquée (arrêt brutal du serveur, par exemple). Seuil + cadence de la surveillance ≤ 15 minutes. */
export const STUCK_AFTER_MS = 8 * 60_000;
/** Une ligne de journal « en préparation » plus ancienne que cela n'a jamais été envoyée ou n'a jamais reçu de réponse. Seuil + cadence de la surveillance ≤ 15 minutes. */
export const PENDING_AFTER_MS = 8 * 60_000;
/** Délai maximal toléré par le blueprint entre l'événement et la notification. */
export const ALERT_DEADLINE_MS = 15 * 60_000;
/** Nombre maximal d'envois d'e-mail par alerte (le premier compris) : au-delà, l'alerte reste visible dans l'application mais n'est plus renvoyée. */
export const MAX_NOTIFY_ATTEMPTS = 5;
/** Délai minimal entre deux envois pour une même alerte (laisse aussi l'envoi initial se terminer avant toute relance). Un peu moins que la cadence minimale (1 min) : l'écart de 60 s entre deux passages ne fait jamais sauter une relance. */
export const NOTIFY_RETRY_AFTER_MS = 50_000;
/** Ancienneté maximale d'une alerte relancée : seules sont renotifiées celles créées, ou dont un envoi a été tenté (réouverture comprise), depuis moins d'une heure. Évite une salve d'anciennes alertes au déploiement ou quand Resend est configuré après coup ; elles restent visibles dans l'application. */
export const NOTIFY_RETRY_MAX_AGE_MS = 3600_000;
/** Temps maximal d'un passage lent (relances d'e-mail ; dérive) : plus aucune nouvelle relance ni relecture PriceLabs n'est commencée au-delà. Le reste est repris au passage suivant. */
export const WATCH_SLOW_BUDGET_MS = 90_000;

/**
 * Cadence de la surveillance planifiée, en minutes : variable d'environnement EXECUTION_WATCH_MINUTES (facultative).
 * Défaut 5, de 1 à 7 : au-delà, seuil de blocage (8 min) + cadence dépasserait les 15 minutes du blueprint ; une valeur invalide ou absente revient à 5.
 * Lue au démarrage du serveur (redéployer après modification).
 */
export function executionWatchEveryMs(env: string | undefined = process.env.EXECUTION_WATCH_MINUTES): number {
  const n = Number(env);
  return (Number.isInteger(n) && n >= 1 && n <= 7 ? n : 5) * 60_000;
}
/** Une action écrite est relue chez PriceLabs au plus une fois par cette durée. */
export const DRIFT_EVERY_MS = 6 * 3600_000;
/** Plafond de relectures par passage du planificateur : PriceLabs limite les appels (60 par minute). */
const DRIFT_BATCH = 8;

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clip = (t: string, max: number) => (t.length > max ? t.slice(0, max - 1) + "…" : t);

export type RaiseInput = { tenantId: string; kind: AlertKind; severity?: "CRITICAL" | "WARNING"; /** résout les autres alertes du même type pour la même action (un nouvel écart remplace l'ancien) */ supersedes?: boolean; title: string; detail: string; propertyId?: string | null; actionId?: string | null; writeId?: string | null; dedupeKey: string };

/**
 * Lève une alerte. Retourne null si une alerte non résolue existe déjà pour la même clé (rien n'est dupliqué, aucun second e-mail).
 * Ne lève jamais d'exception : une alerte qui ne s'écrit pas ne doit pas masquer l'échec qu'elle signale.
 */
export async function raiseAlert(i: RaiseInput): Promise<Alert | null> {
  try {
    const [row] = await db.insert(executionAlerts).values({
      id: newId("alr"), tenantId: i.tenantId, propertyId: i.propertyId ?? null, actionId: i.actionId ?? null, writeId: i.writeId ?? null,
      kind: i.kind, severity: i.severity ?? ALERT_KINDS[i.kind].severity, title: clip(i.title, 200), detail: clip(i.detail, 1200), dedupeKey: clip(i.dedupeKey, 200),
    }).onConflictDoNothing({ target: [executionAlerts.tenantId, executionAlerts.dedupeKey], where: sql`status <> 'RESOLVED'` }).returning();
    if (!row) {
      // une alerte non résolue existe pour cette clé : si le motif a changé, elle est mise à jour, et rouverte si elle avait été prise en compte (le nouveau motif n'a pas été vu)
      const [cur] = await db.select().from(executionAlerts).where(and(eq(executionAlerts.tenantId, i.tenantId), eq(executionAlerts.dedupeKey, clip(i.dedupeKey, 200)), ne(executionAlerts.status, "RESOLVED")));
      const detail = clip(i.detail, 1200);
      if (!cur || cur.detail === detail) return null;
      const reopen = cur.status === "ACKNOWLEDGED";
      const [upd] = await db.update(executionAlerts).set({ detail, title: clip(i.title, 200), ...(reopen ? { status: "OPEN", acknowledgedBy: null, acknowledgedAt: null, notifiedAt: null, notifyAttempts: 0, notifyAttemptedAt: null } : {}) }).where(eq(executionAlerts.id, cur.id)).returning();
      if (reopen && upd) { await notifyAlert(upd).catch(() => {}); return upd; }
      return null;
    }
    if (i.supersedes && i.actionId) await db.update(executionAlerts).set({ status: "RESOLVED", resolvedAt: new Date(), resolution: "Remplacée par un écart plus récent." }).where(and(eq(executionAlerts.tenantId, i.tenantId), eq(executionAlerts.actionId, i.actionId), eq(executionAlerts.kind, i.kind), ne(executionAlerts.status, "RESOLVED"), ne(executionAlerts.id, row.id)));
    await recordAudit(db, { tenantId: i.tenantId, actor: "system", type: "alert.raised", entity: "RevenueAction", entityId: i.actionId ?? row.id, summary: `Alerte « ${ALERT_KINDS[i.kind].label} » : ${clip(i.title, 200)}`, payload: { alertId: row.id, kind: i.kind, severity: row.severity, writeId: i.writeId ?? null } }).catch(() => {});
    await notifyAlert(row).catch(() => {});
    return row;
  } catch (e) {
    console.error("[alertes] alerte non enregistrée", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * E-mail aux rôles qui peuvent décider, si l'envoi est configuré. Aucun secret ni donnée de voyageur : seulement le titre et le détail de l'alerte.
 * Sans Resend (RESEND_API_KEY ou EMAIL_FROM absents), rien n'est tenté ni compté : l'alerte reste ouverte et visible dans l'écran « Alertes » et la pastille du menu.
 * Chaque envoi réserve d'abord une tentative en base (atomique, une seule à la fois par alerte, plafonnée à MAX_NOTIFY_ATTEMPTS) ;
 * notifiedAt n'est posé que si Resend a accepté au moins un message : sinon la surveillance relance (retryPendingNotifications).
 */
async function notifyAlert(a: Alert, now = new Date()): Promise<boolean> {
  if (!emailConfigured()) return false;
  const claimed = await db.update(executionAlerts).set({ notifyAttempts: sql`${executionAlerts.notifyAttempts} + 1`, notifyAttemptedAt: now })
    .where(and(eq(executionAlerts.id, a.id), eq(executionAlerts.status, "OPEN"), isNull(executionAlerts.notifiedAt), lt(executionAlerts.notifyAttempts, MAX_NOTIFY_ATTEMPTS),
      or(isNull(executionAlerts.notifyAttemptedAt), lte(executionAlerts.notifyAttemptedAt, new Date(+now - NOTIFY_RETRY_AFTER_MS))))).returning({ id: executionAlerts.id });
  if (!claimed.length) return false;
  const to = await db.select({ email: users.email }).from(users).where(and(eq(users.tenantId, a.tenantId), inArray(users.role, rolesWith("action.rollback"))));
  if (!to.length) return false;
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const link = base ? `${base}/alertes` : "";
  const subject = `[NuitSignal] ${a.severity === "CRITICAL" ? "Alerte critique" : "Alerte"} : ${ALERT_KINDS[a.kind as AlertKind]?.label ?? a.kind}`;
  const text = `${a.title}\n\n${a.detail}\n${link ? `\nVoir et traiter l'alerte : ${link}\n` : ""}`;
  const html = `<p><strong>${esc(a.title)}</strong></p><p>${esc(a.detail)}</p>${link ? `<p><a href="${esc(link)}">Voir et traiter l'alerte</a></p>` : ""}`;
  // la clé d'idempotence est la même à chaque relance : un message déjà accepté par Resend n'est pas envoyé deux fois
  const sent = await Promise.all(to.map((r) => sendEmail({ to: r.email, subject, html, text, idempotencyKey: `${a.id}:${r.email}` })));
  if (!sent.some(Boolean)) return false;
  await db.update(executionAlerts).set({ notifiedAt: now }).where(eq(executionAlerts.id, a.id));
  return true;
}

/**
 * Relance des alertes ouvertes jamais notifiées (Resend refusé ou indisponible lors de l'envoi initial) : à chaque passage lent de la surveillance,
 * dans la limite de MAX_NOTIFY_ATTEMPTS envois par alerte et de NOTIFY_RETRY_MAX_AGE_MS d'ancienneté (créée, ou envoi tenté, depuis moins d'une heure).
 * Une alerte déjà notifiée, prise en compte ou résolue n'est jamais renvoyée. Sans Resend configuré : aucune tentative.
 * Bornée par un budget de temps : aucune nouvelle relance n'est commencée au-delà de budgetMs (le reste est repris au passage suivant).
 */
export async function retryPendingNotifications(now = new Date(), budgetMs = WATCH_SLOW_BUDGET_MS): Promise<number> {
  if (!emailConfigured()) return 0;
  const started = performance.now(), recentCut = new Date(+now - NOTIFY_RETRY_MAX_AGE_MS);
  const rows = await db.select().from(executionAlerts).where(and(eq(executionAlerts.status, "OPEN"), isNull(executionAlerts.notifiedAt), lt(executionAlerts.notifyAttempts, MAX_NOTIFY_ATTEMPTS),
    or(gte(executionAlerts.createdAt, recentCut), gte(executionAlerts.notifyAttemptedAt, recentCut)),
    or(isNull(executionAlerts.notifyAttemptedAt), lte(executionAlerts.notifyAttemptedAt, new Date(+now - NOTIFY_RETRY_AFTER_MS))))).orderBy(asc(executionAlerts.createdAt)).limit(50);
  let n = 0;
  for (const a of rows) {
    if (performance.now() - started >= budgetMs) break;
    try { if (await notifyAlert(a, now)) n++; } catch (e) { console.error("[alertes] relance impossible", a.id, e instanceof Error ? e.message : e); }
  }
  return n;
}

/** Résout les alertes non résolues d'une action (toutes, ou seulement certains types) : la situation est redevenue conforme ou a été traitée. */
export async function resolveAlerts(tenantId: string, actionId: string, resolution: string, kinds?: AlertKind[]): Promise<number> {
  try {
    const rows = await db.update(executionAlerts).set({ status: "RESOLVED", resolvedAt: new Date(), resolution: clip(resolution, 300) })
      .where(and(eq(executionAlerts.tenantId, tenantId), eq(executionAlerts.actionId, actionId), ne(executionAlerts.status, "RESOLVED"), ...(kinds ? [inArray(executionAlerts.kind, kinds)] : []))).returning({ id: executionAlerts.id });
    return rows.length;
  } catch (e) { console.error("[alertes] résolution impossible", e instanceof Error ? e.message : e); return 0; }
}

/** Motif d'une alerte refermée par sa seule prise en compte : il la distingue d'une résolution constatée, qui ne s'annule pas. */
const CLOSED_BY_ACK = "Prise en compte : rien n'avait été modifié.";

/**
 * Prise en compte par une personne : l'alerte reste visible, l'e-mail n'est pas renvoyé, et elle n'est pas relevée de nouveau pour le même écart.
 * Le plafond de tentatives est posé : une alerte vue par une personne n'a plus besoin d'e-mail, même si elle est remise « à traiter » ensuite (unacknowledgeAlert).
 */
export async function acknowledgeAlert(tenantId: string, id: string, userId: string): Promise<Alert | null> {
  // un refus certain (rien n'a été modifié) ou une précondition non remplie n'a plus d'objet une fois vue : elle se referme
  const [cur] = await db.select({ kind: executionAlerts.kind }).from(executionAlerts).where(and(eq(executionAlerts.id, id), eq(executionAlerts.tenantId, tenantId)));
  const informative = cur?.kind === "WRITE_FAILED" || cur?.kind === "PRECONDITION_FAILED";
  const [row] = await db.update(executionAlerts).set({ status: informative ? "RESOLVED" : "ACKNOWLEDGED", acknowledgedBy: userId, acknowledgedAt: new Date(), notifyAttempts: sql`greatest(${executionAlerts.notifyAttempts}, ${MAX_NOTIFY_ATTEMPTS})`, ...(informative ? { resolvedAt: new Date(), resolution: CLOSED_BY_ACK } : {}) })
    .where(and(eq(executionAlerts.id, id), eq(executionAlerts.tenantId, tenantId), eq(executionAlerts.status, "OPEN"))).returning();
  return row ?? null;
}

/**
 * Retour sur une prise en compte, par la personne qui l'a faite : l'alerte redevient « à traiter », sans nouvel e-mail.
 * Rend null si elle a changé entre-temps (résolue, rouverte avec un nouveau motif, ou remplacée par une alerte plus récente sur le même sujet).
 */
export async function unacknowledgeAlert(tenantId: string, id: string, userId: string): Promise<Alert | null> {
  try {
    const [row] = await db.update(executionAlerts).set({ status: "OPEN", acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null, resolution: null })
      .where(and(eq(executionAlerts.id, id), eq(executionAlerts.tenantId, tenantId), eq(executionAlerts.acknowledgedBy, userId),
        or(eq(executionAlerts.status, "ACKNOWLEDGED"), and(eq(executionAlerts.status, "RESOLVED"), eq(executionAlerts.resolution, CLOSED_BY_ACK)))))
      .returning();
    return row ?? null;
  } catch (e) {
    // une seule alerte non résolue par sujet (index unique) : une plus récente a pris la place
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
    if (code === "23505") return null;
    throw e;
  }
}

export async function getAlert(tenantId: string, id: string): Promise<Alert | null> {
  const [row] = await db.select().from(executionAlerts).where(and(eq(executionAlerts.id, id), eq(executionAlerts.tenantId, tenantId)));
  return row ?? null;
}

export async function listAlerts(tenantId: string, opts: { actionId?: string; resolvedLimit?: number } = {}) {
  const base = [eq(executionAlerts.tenantId, tenantId), ...(opts.actionId ? [eq(executionAlerts.actionId, opts.actionId)] : [])];
  const [active, resolved] = await Promise.all([
    db.select().from(executionAlerts).where(and(...base, ne(executionAlerts.status, "RESOLVED"))).orderBy(desc(executionAlerts.createdAt)),
    db.select().from(executionAlerts).where(and(...base, eq(executionAlerts.status, "RESOLVED"))).orderBy(desc(executionAlerts.resolvedAt)).limit(opts.resolvedLimit ?? 20),
  ]);
  return { active, resolved };
}

/** Nombre d'alertes à traiter (ouvertes, pas encore prises en compte) : pastille de la navigation. */
export async function openAlertCount(tenantId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(executionAlerts).where(and(eq(executionAlerts.tenantId, tenantId), eq(executionAlerts.status, "OPEN")));
  return r?.n ?? 0;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Surveillance planifiée (tâche indépendante du planificateur des lectures, toutes les executionWatchEveryMs() : 5 minutes par défaut)
// ---------------------------------------------------------------------------------------------------------------------------------------------------
export type WatchResult = { stuck: number; pending: number; renotified: number; driftChecked: number; drift: number; resolved: number };
export type FastWatchResult = Pick<WatchResult, "stuck" | "pending" | "resolved">;
export type DriftWatchResult = Pick<WatchResult, "driftChecked" | "drift" | "resolved">;

/**
 * Détection et fermeture rapides (étapes 1 à 3) : actions bloquées en exécution, lignes de journal jamais parties, fermeture des alertes devenues sans objet.
 * Quelques requêtes en base, sans appel réseau : c'est ce passage qui porte le délai de 15 minutes, il ne doit jamais attendre PriceLabs ni Resend.
 */
export async function runFastWatch(now = new Date()): Promise<FastWatchResult> {
  const out: FastWatchResult = { stuck: 0, pending: 0, resolved: 0 };

  // 1) action restée « en exécution »
  const stuck = await db.select().from(revenueActions).where(and(eq(revenueActions.status, "EXECUTING"), lte(revenueActions.updatedAt, new Date(+now - STUCK_AFTER_MS))));
  for (const a of stuck) {
    const r = await raiseAlert({ tenantId: a.tenantId, propertyId: a.propertyId, actionId: a.id, kind: "STUCK", dedupeKey: `STUCK:${a.id}`,
      title: `« ${a.label} » est restée en exécution depuis plus de ${Math.round(STUCK_AFTER_MS / 60_000)} minutes`,
      detail: "L'exécution ne s'est jamais terminée (arrêt du serveur ?). L'écriture a pu partir chez PriceLabs : vérifiez la grille dans PriceLabs, puis marquez l'action comme interrompue pour pouvoir lancer un retour arrière." });
    if (r) out.stuck++;
  }

  // 2) ligne de journal restée « en préparation » (plantage entre l'écriture au journal et l'envoi, ou envoi sans réponse) ; seulement si l'action n'est pas déjà traitée
  const pending = await db.select({ w: externalWrites }).from(externalWrites).innerJoin(revenueActions, eq(revenueActions.id, externalWrites.actionId))
    .where(and(eq(externalWrites.status, "PENDING"), lte(externalWrites.updatedAt, new Date(+now - PENDING_AFTER_MS)), inArray(revenueActions.status, ["EXECUTING", "EXECUTED", "VERIFIED", "MEASURING"])));
  for (const { w } of pending) {
    const r = await raiseAlert({ tenantId: w.tenantId, propertyId: w.propertyId, actionId: w.actionId, writeId: w.id, kind: "STUCK_WRITE", dedupeKey: `STUCK_WRITE:${w.id}`,
      title: `Une ${w.phase === "ROLLBACK" ? "étape de retour arrière" : "écriture"} PriceLabs est restée « en préparation »`,
      detail: "Le journal a gardé la trace de l'appel sans en connaître l'issue. Vérifiez la grille dans PriceLabs avant toute nouvelle tentative." });
    if (r) out.pending++;
  }

  // 3) fermeture automatique, en une requête chacune : l'action n'est plus en exécution, la ligne n'est plus en préparation, l'action est arrivée à un état final
  const close = async (cond: ReturnType<typeof sql>, why: string) => (await db.update(executionAlerts).set({ status: "RESOLVED", resolvedAt: now, resolution: why }).where(and(ne(executionAlerts.status, "RESOLVED"), cond)).returning({ id: executionAlerts.id })).length;
  out.resolved += await close(sql`${executionAlerts.kind} = 'STUCK' and ${executionAlerts.actionId} in (select id from revenue_actions where status <> 'EXECUTING')`, "L'action n'est plus en exécution.");
  out.resolved += await close(sql`${executionAlerts.kind} = 'STUCK_WRITE' and ${executionAlerts.writeId} in (select id from external_writes where status <> 'PENDING')`, "La ligne du journal n'est plus en préparation.");
  out.resolved += await close(sql`${executionAlerts.actionId} in (select id from revenue_actions where status in ('REJECTED','CANCELLED','EXPIRED','ROLLED_BACK','CLOSED'))`, "L'action est arrivée à un état final.");
  return out;
}

/**
 * Dérive : relecture des écritures déjà faites, au plus une action par logement et par passage (PriceLabs limite les appels), plafonnée à DRIFT_BATCH relectures
 * et bornée par un budget de temps : aucune nouvelle relecture n'est commencée au-delà de budgetMs (une relecture en cours peut durer jusqu'au délai d'attente de PriceLabs).
 * Une erreur sur un élément n'arrête pas les autres.
 */
export async function runDriftWatch(now = new Date(), budgetMs = WATCH_SLOW_BUDGET_MS): Promise<DriftWatchResult> {
  const out: DriftWatchResult = { driftChecked: 0, drift: 0, resolved: 0 };
  const started = performance.now();
  const dueCut = new Date(+now - DRIFT_EVERY_MS), today = todayISO(now), seen = new Set<string>();
  const cands = await db.select().from(revenueActions).where(and(inArray(revenueActions.status, ["EXECUTED", "VERIFIED", "MEASURING"]), sql`${revenueActions.execution}->>'mode' = 'PRICELABS_API'`, or(isNull(revenueActions.driftCheckedAt), lte(revenueActions.driftCheckedAt, dueCut)))).orderBy(sql`${revenueActions.driftCheckedAt} asc nulls first`).limit(DRIFT_BATCH * 4);
  let tried = 0;
  for (const a of cands) {
    if (tried >= DRIFT_BATCH || performance.now() - started >= budgetMs) break;
    if (seen.has(a.propertyId)) continue;
    try {
      // réserve la relecture : un seul serveur la fait, même avec plusieurs instances
      const claimed = await db.update(revenueActions).set({ driftCheckedAt: now }).where(and(eq(revenueActions.id, a.id), or(isNull(revenueActions.driftCheckedAt), lte(revenueActions.driftCheckedAt, dueCut)))).returning({ id: revenueActions.id });
      if (!claimed.length) continue;
      const [p] = await db.select().from(properties).where(and(eq(properties.id, a.propertyId), eq(properties.tenantId, a.tenantId)));
      const plan = a.execution?.plan as SafePlan | undefined;
      if (!p || p.isDemo || !plan) continue;
      // une écriture plus récente du même type sur ce logement la remplace : ce n'est pas une dérive
      const [newer] = await db.select({ id: revenueActions.id }).from(revenueActions).where(and(eq(revenueActions.tenantId, a.tenantId), eq(revenueActions.propertyId, a.propertyId), eq(revenueActions.type, a.type), ne(revenueActions.id, a.id), inArray(revenueActions.status, ["EXECUTED", "VERIFIED", "MEASURING", "CLOSED"]), sql`${revenueActions.executedAt} > ${a.executedAt}`)).limit(1);
      if (newer) continue;
      // les prix datés d'une nuit passée disparaissent chez PriceLabs : on ne contrôle que les dates à venir
      const scoped: SafePlan = plan.kind === "OVERRIDES" ? { ...plan, items: plan.items.filter((it) => it.date >= today) } : plan;
      if (scoped.kind === "OVERRIDES" && !scoped.items.length) continue;
      seen.add(a.propertyId); tried++;
      let back;
      try { back = await readBackPriceLabsWrite(p, scoped); }
      catch (e) {
        // une relecture impossible (clé invalide, annonce supprimée, PriceLabs en panne) ne doit pas laisser une action sans surveillance sans le dire ; nouvel essai dans 1 h
        await db.update(revenueActions).set({ driftCheckedAt: new Date(+now - DRIFT_EVERY_MS + 3600_000) }).where(eq(revenueActions.id, a.id));
        await raiseAlert({ tenantId: a.tenantId, propertyId: a.propertyId, actionId: a.id, kind: "UNREADABLE", dedupeKey: `UNREADABLE:${a.id}`, title: `« ${a.label} » : PriceLabs n'a pas pu être relu`, detail: `${e instanceof Error ? e.message : "Relecture impossible"} L'écart éventuel n'est pas contrôlé tant que la lecture échoue.` });
        continue;
      }
      out.driftChecked++;
      await resolveAlerts(a.tenantId, a.id, "Relecture de nouveau possible.", ["UNREADABLE"]);
      if (back.mismatches.length) {
        const r = await raiseAlert({ tenantId: a.tenantId, propertyId: a.propertyId, actionId: a.id, kind: "DRIFT", supersedes: true, dedupeKey: `DRIFT:${a.id}:${requestHash(back.mismatches).slice(0, 12)}`,
          title: `« ${a.label} » : PriceLabs ne correspond plus à l'écriture faite`,
          detail: `${back.mismatches.join(" ; ")}. Quelqu'un a peut-être modifié la grille dans PriceLabs. Si ce n'est pas voulu, lancez un retour arrière ; sinon prenez l'alerte en compte.` });
        if (r) out.drift++;
      } else out.resolved += await resolveAlerts(a.tenantId, a.id, "Relecture chez PriceLabs conforme à l'écriture.", ["DRIFT"]);
    } catch (e) { console.error("[alertes] relecture de dérive impossible", a.id, e instanceof Error ? e.message : e); }
  }
  return out;
}

/**
 * Passage complet, en séquence : détection rapide, relance des e-mails, puis dérive. Utilisé par les tests et pour un passage manuel ; en production, ces trois
 * étapes sont des tâches distinctes à verrous distincts (runExecutionWatchTick, runExecutionSlowTick), pour qu'une dérive ou une relance lente ne retarde jamais la détection.
 */
export async function runExecutionWatch(now = new Date(), budgetMs = WATCH_SLOW_BUDGET_MS): Promise<WatchResult> {
  const fast = await runFastWatch(now);
  let renotified = 0;
  try { renotified = await retryPendingNotifications(now, budgetMs); } catch (e) { console.error("[alertes] relance", e instanceof Error ? e.message : e); }
  const dr = await runDriftWatch(now, budgetMs);
  return { stuck: fast.stuck, pending: fast.pending, renotified, driftChecked: dr.driftChecked, drift: dr.drift, resolved: fast.resolved + dr.resolved };
}

/** Tri stable des alertes pour l'affichage : critiques d'abord. */
export const bySeverity = (a: Alert, b: Alert) => (a.severity === b.severity ? +b.createdAt - +a.createdAt : a.severity === "CRITICAL" ? -1 : 1);

const gw = globalThis as unknown as { __nsWatchBusy?: boolean; __nsWatchDriftBusy?: boolean; __nsWatchRetryBusy?: boolean };
type LockKey = "__nsWatchBusy" | "__nsWatchDriftBusy" | "__nsWatchRetryBusy";
/** Exécute `fn` sous un verrou propre à ce serveur ; null si un passage du même verrou est déjà en cours ou si `fn` échoue (l'erreur est journalisée). */
async function locked<T>(key: LockKey, fn: () => Promise<T>): Promise<T | null> {
  if (gw[key]) return null;
  gw[key] = true;
  try { return await fn(); }
  catch (e) { console.error("[alertes]", e instanceof Error ? e.message : e); return null; }
  finally { gw[key] = false; }
}

/**
 * Passage rapide de la surveillance (détection et fermeture, étapes 1 à 3), avec son propre verrou : indépendant du planificateur des lectures et revues (runDue)
 * et du passage lent (dérive, relances), dont les appels réseau ne peuvent donc jamais le faire sauter. Un passage à la fois par serveur ; plusieurs serveurs sans risque
 * (une seule alerte par clé).
 */
export const runExecutionWatchTick = (now = new Date()): Promise<FastWatchResult | null> => locked("__nsWatchBusy", () => trackJob("execution-watch", () => runFastWatch(now)));

/**
 * Passage lent : relance des e-mails et dérive, deux verrous distincts exécutés en parallèle (une dérive lente ne retarde pas une relance), chacun borné par WATCH_SLOW_BUDGET_MS.
 * Un passage encore en cours fait sauter le suivant du même verrou, sans conséquence : seule la détection rapide porte le délai de 15 minutes.
 */
export async function runExecutionSlowTick(now = new Date(), budgetMs = WATCH_SLOW_BUDGET_MS): Promise<{ renotified: number | null; drift: DriftWatchResult | null }> {
  const [renotified, drift] = await Promise.all([locked("__nsWatchRetryBusy", () => trackJob("execution-notify", async () => ({ renotified: await retryPendingNotifications(now, budgetMs) })).then((r) => r.renotified)), locked("__nsWatchDriftBusy", () => trackJob("execution-drift", () => runDriftWatch(now, budgetMs)))]);
  return { renotified, drift };
}
