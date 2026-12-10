import { esc } from "./layout";

/**
 * Corps de l'e-mail d'une alerte d'exécution (US-094) : titre et détail de l'alerte (aucun secret, aucune donnée de voyageur),
 * lien vers l'écran « Alertes » et, quand il est connu, lien vers la procédure d'exploitation correspondante (US-122).
 */
export function executionAlertBody(o: { title: string; detail: string; link: string; runbookUrl?: string }): { text: string; html: string } {
  const text = `${o.title}\n\n${o.detail}\n${o.link ? `\nVoir et traiter l'alerte : ${o.link}\n` : ""}${o.runbookUrl ? `\nProcédure à suivre : ${o.runbookUrl}\n` : ""}`;
  const html = `<p><strong>${esc(o.title)}</strong></p><p>${esc(o.detail)}</p>${o.link ? `<p><a href="${esc(o.link)}">Voir et traiter l'alerte</a></p>` : ""}${o.runbookUrl ? `<p><a href="${esc(o.runbookUrl)}">Procédure à suivre</a></p>` : ""}`;
  return { text, html };
}
