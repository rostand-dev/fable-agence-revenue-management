import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * E-mail d'alerte d'exploitation (US-120) à l'exploitant de la plateforme. Gabarit commun (responsive, design system) ; aucune donnée de propriétaire ni de voyageur :
 * le titre et le détail ne contiennent que des compteurs et des noms de tâches.
 */
export function opsAlertEmail(o: { appUrl: string; severity: "CRITICAL" | "WARNING"; title: string; detail: string; reminder?: boolean; openedAt: Date; runbookUrl?: string }): Rendered {
  const base = o.appUrl.replace(/\/+$/, "");
  const critical = o.severity === "CRITICAL";
  const kind = critical ? "Alerte critique" : "Alerte";
  const subject = `[NuitSignal exploitation] ${o.reminder ? "Rappel : " : ""}${kind} : ${o.title}`;
  const opened = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(o.openedAt);
  const url = base ? `${base}/parametres/sante` : "";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: o.detail.slice(0, 110),
    heading: o.title,
    paragraphs: [
      `<strong>${esc(kind)}</strong>${o.reminder ? " (rappel : toujours ouverte)" : ""} · ouverte le ${esc(opened)}.`,
      esc(o.detail),
      ...(o.runbookUrl ? [`Procédure à suivre : <a href="${esc(o.runbookUrl)}">ouvrir le runbook</a>.`] : []),
      "L'alerte se referme d'elle-même quand la situation revient à la normale.",
    ],
    ...(url ? { button: { label: "Ouvrir la santé de la plateforme", url } } : {}),
    notice: critical ? "Alerte critique : à traiter sans attendre." : undefined,
    footer: "NuitSignal — message automatique adressé à l'exploitant de la plateforme (adresses de LLM_ADMIN_EMAILS). Au plus un e-mail par alerte et un rappel par jour.",
  });
  const text = [kind + (o.reminder ? " (rappel)" : ""), "", o.title, "", o.detail, `Ouverte le ${opened}.`, "", url ? `Santé de la plateforme : ${url}` : "", o.runbookUrl ? `Procédure à suivre : ${o.runbookUrl}` : "", "L'alerte se referme d'elle-même quand la situation revient à la normale."].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  return { subject, html, text };
}
