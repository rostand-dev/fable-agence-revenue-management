/**
 * Alertes d'exploitation (US-120) : adressées à l'exploitant de la plateforme (LLM_ADMIN_EMAILS), pas à un propriétaire. Table platform_alerts, sans espace.
 *
 * - Une seule alerte non résolue par clé (index unique) ; une anomalie qui persiste ne fait que rafraîchir son détail.
 * - Résolution automatique : ops-watch.ts résout l'alerte quand la situation revient à la normale.
 * - E-mail (Resend, gabarit email/templates/ops-alert.ts) avec anti-spam (OPS_MAIL) : un e-mail à l'ouverture, un rappel par jour au plus (3 rappels), e-mail différé (non abandonné) tant que la même clé
 *   a été notifiée il y a moins d'une heure (clignotement), plafond de 6 e-mails par heure, 5 tentatives au plus par fenêtre de 24 h (compteur remis à 0 à chaque nouvelle fenêtre). Sans Resend (RESEND_API_KEY ou EMAIL_FROM absents) ou sans
 *   exploitant déclaré, rien n'est tenté : l'alerte reste visible dans « Santé de la plateforme ».
 */
import { and, desc, eq, gte, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { db, newId, schema } from "@/db";
import { opsAlertEmail } from "../email/templates/ops-alert";
import { emailConfigured, sendEmail } from "../email/resend";
import { opsAlertRunbook, runbookUrl } from "../observability/runbooks";
import { llmAdminEmails } from "../llm-registry/admin";
import { log } from "../observability/logger";
import { OPS_MAIL, type Kind, type OpsAction } from "../observability/ops-rules";

const { platformAlerts } = schema;
export type PlatformAlert = typeof platformAlerts.$inferSelect;
const clip = (t: string, max: number) => (t.length > max ? t.slice(0, max - 1) + "…" : t);

/** Lève (ou rafraîchit) l'alerte de cette clé. Renvoie l'alerte seulement si elle vient d'être ouverte ; ne lève jamais d'exception. */
export async function raisePlatformAlert(i: { key: string; kind: Kind; severity: "CRITICAL" | "WARNING"; title: string; detail: string }, now = new Date()): Promise<PlatformAlert | null> {
  try {
    const [row] = await db.insert(platformAlerts).values({ id: newId("pal"), dedupeKey: i.key, kind: i.kind, severity: i.severity, title: clip(i.title, 200), detail: clip(i.detail, 1000), openedAt: now, lastSeenAt: now })
      .onConflictDoNothing({ target: [platformAlerts.dedupeKey], where: sql`status <> 'RESOLVED'` }).returning();
    if (!row) {
      await db.update(platformAlerts).set({ lastSeenAt: now, detail: clip(i.detail, 1000), title: clip(i.title, 200), severity: i.severity }).where(and(eq(platformAlerts.dedupeKey, i.key), ne(platformAlerts.status, "RESOLVED")));
      return null;
    }
    log.warn("alerte d'exploitation ouverte", { alertKey: i.key, kind: i.kind, severity: i.severity, title: i.title });
    await notifyPlatformAlert(row, now).catch((e) => log.error("alerte d'exploitation : envoi impossible", { alertKey: i.key, err: e }));
    return row;
  } catch (e) {
    log.error("alerte d'exploitation non enregistrée", { alertKey: i.key, err: e });
    return null;
  }
}

/** Résout l'alerte ouverte de cette clé (sans effet s'il n'y en a pas). */
export async function resolvePlatformAlert(key: string, resolution: string, now = new Date()): Promise<boolean> {
  const rows = await db.update(platformAlerts).set({ status: "RESOLVED", resolvedAt: now, resolution: clip(resolution, 300) }).where(and(eq(platformAlerts.dedupeKey, key), ne(platformAlerts.status, "RESOLVED"))).returning({ id: platformAlerts.id });
  if (rows.length) log.info("alerte d'exploitation résolue", { alertKey: key, resolution });
  return rows.length > 0;
}

/**
 * Envoie l'e-mail de l'alerte si les règles anti-spam le permettent. Réserve d'abord une tentative en base (atomique : un seul serveur à la fois, espacée de retryAfterMs).
 * Vrai si Resend a accepté au moins un message.
 */
export async function notifyPlatformAlert(a: PlatformAlert, now = new Date()): Promise<boolean> {
  if (!emailConfigured()) return false;
  const to = llmAdminEmails();
  if (!to.length) return false;
  const first = a.notifiedAt === null, reminder = !first;
  if (a.status !== "OPEN") return false;
  if (reminder && (a.notifyCount > OPS_MAIL.maxReminders || +now - +a.notifiedAt! < OPS_MAIL.reminderEveryMs)) return false;
  if (a.notifyAttempts >= OPS_MAIL.maxAttempts) {
    // 5 échecs d'envoi : plus d'essai dans cette fenêtre. Une nouvelle fenêtre quotidienne (24 h après la dernière tentative) remet le compteur à 0, sinon un rappel ou une première
    // notification qui a échoué 5 fois ne serait plus jamais renvoyé alors que l'alerte reste ouverte.
    if (!a.notifyAttemptedAt || +now - +a.notifyAttemptedAt < OPS_MAIL.reminderEveryMs) return false;
    const reset = await db.update(platformAlerts).set({ notifyAttempts: 0 })
      .where(and(eq(platformAlerts.id, a.id), eq(platformAlerts.status, "OPEN"), gte(platformAlerts.notifyAttempts, OPS_MAIL.maxAttempts), eq(platformAlerts.notifyAttemptedAt, a.notifyAttemptedAt))).returning({ id: platformAlerts.id });
    if (!reset.length) return false;
    log.info("alerte d'exploitation : nouvelle fenêtre d'envoi, compteur de tentatives remis à zéro", { alertKey: a.dedupeKey });
  }
  if (a.notifyAttemptedAt && +now - +a.notifyAttemptedAt < OPS_MAIL.retryAfterMs) return false;

  const hourAgo = new Date(+now - 3600_000);
  if (first) {
    // même clé notifiée il y a moins d'une heure (alerte qui clignote) : visible dans l'application, pas de nouvel e-mail
    const [recent] = await db.select({ id: platformAlerts.id }).from(platformAlerts).where(and(eq(platformAlerts.dedupeKey, a.dedupeKey), ne(platformAlerts.id, a.id), gte(platformAlerts.notifiedAt, new Date(+now - OPS_MAIL.reopenQuietMs)))).limit(1);
    // différé, pas abandonné : notifyAttempts n'est pas touché, notifyPending renvoie l'e-mail dès que la dernière notification de la clé a plus d'une heure (si l'alerte est encore ouverte)
    if (recent) { log.debug("alerte d'exploitation : e-mail différé (même clé notifiée il y a moins d'une heure)", { alertKey: a.dedupeKey }); return false; }
  }
  // plafond global : au-delà, on réessaie au passage suivant (l'alerte n'est pas perdue, seulement différée)
  const [sent] = await db.select({ n: sql<number>`count(*)::int` }).from(platformAlerts).where(gte(platformAlerts.notifiedAt, hourAgo));
  if ((sent?.n ?? 0) >= OPS_MAIL.maxPerHour) return false;

  const claimed = await db.update(platformAlerts).set({ notifyAttempts: sql`${platformAlerts.notifyAttempts} + 1`, notifyAttemptedAt: now })
    .where(and(eq(platformAlerts.id, a.id), eq(platformAlerts.status, "OPEN"), lt(platformAlerts.notifyAttempts, OPS_MAIL.maxAttempts), a.notifiedAt ? eq(platformAlerts.notifiedAt, a.notifiedAt) : isNull(platformAlerts.notifiedAt),
      or(isNull(platformAlerts.notifyAttemptedAt), lte(platformAlerts.notifyAttemptedAt, new Date(+now - OPS_MAIL.retryAfterMs))))).returning({ id: platformAlerts.id });
  if (!claimed.length) return false;

  const mail = opsAlertEmail({ appUrl: process.env.APP_URL ?? "", severity: a.severity as "CRITICAL" | "WARNING", title: a.title, detail: a.detail, reminder, openedAt: a.openedAt, runbookUrl: runbookUrl(opsAlertRunbook(a)) });
  // même clé d'idempotence à chaque nouvelle tentative du même envoi : Resend n'envoie pas deux fois un message déjà accepté
  const results = await Promise.all(to.map((email) => sendEmail({ to: email, ...mail, idempotencyKey: `${a.id}:${a.notifyCount}:${email}` })));
  if (!results.some(Boolean)) return false;
  await db.update(platformAlerts).set({ notifiedAt: now, notifyCount: sql`${platformAlerts.notifyCount} + 1`, notifyAttempts: 0 }).where(eq(platformAlerts.id, a.id));
  return true;
}

/** Envois en attente : premières notifications manquées (Resend indisponible ou plafond horaire) et rappels quotidiens. Renvoie le nombre d'alertes notifiées. */
export async function notifyPending(now = new Date()): Promise<number> {
  if (!emailConfigured() || !llmAdminEmails().length) return 0;
  const rows = await db.select().from(platformAlerts).where(eq(platformAlerts.status, "OPEN")).orderBy(platformAlerts.openedAt).limit(50);
  let n = 0;
  for (const a of rows) { try { if (await notifyPlatformAlert(a, now)) n++; } catch (e) { log.error("alerte d'exploitation : relance impossible", { alertKey: a.dedupeKey, err: e }); } }
  return n;
}

/** Applique les décisions de decideOps. Renvoie les nombres d'alertes ouvertes et résolues par ce passage. */
export async function applyOpsActions(actions: OpsAction[], now = new Date()): Promise<{ opened: number; resolved: number }> {
  let opened = 0, resolved = 0;
  for (const a of actions) {
    if (a.action === "raise") { if (await raisePlatformAlert(a, now)) opened++; }
    else if (await resolvePlatformAlert(a.key, a.resolution, now)) resolved++;
  }
  return { opened, resolved };
}

export async function openPlatformAlertKeys(): Promise<Set<string>> {
  const rows = await db.select({ key: platformAlerts.dedupeKey }).from(platformAlerts).where(ne(platformAlerts.status, "RESOLVED"));
  return new Set(rows.map((r) => r.key));
}

/** Alertes ouvertes (critiques d'abord) et dernières résolues, pour l'écran « Santé de la plateforme ». */
export async function listPlatformAlerts(resolvedLimit = 10): Promise<{ open: PlatformAlert[]; resolved: PlatformAlert[] }> {
  const [open, resolved] = await Promise.all([
    db.select().from(platformAlerts).where(ne(platformAlerts.status, "RESOLVED")).orderBy(sql`case when ${platformAlerts.severity} = 'CRITICAL' then 0 else 1 end`, desc(platformAlerts.openedAt)),
    db.select().from(platformAlerts).where(eq(platformAlerts.status, "RESOLVED")).orderBy(desc(platformAlerts.resolvedAt)).limit(resolvedLimit),
  ]);
  return { open, resolved };
}
export async function openPlatformAlertCount(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(platformAlerts).where(ne(platformAlerts.status, "RESOLVED"));
  return r?.n ?? 0;
}
