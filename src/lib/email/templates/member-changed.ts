import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * Alerte au membre dont le rôle change ou qui est retiré de l'espace (US-010). Le message part vers l'adresse du compte :
 * la personne sait ce qui s'est passé et qui contacter si elle ne s'y attendait pas.
 */
export function memberChangedEmail(o: { appUrl: string; when: string; tenantName: string; change: "role" | "removed"; roleLabel?: string; previousRoleLabel?: string; byName: string; mfaRequired?: boolean; name?: string }): Rendered {
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const base = o.appUrl.replace(/\/+$/, "");
  const removed = o.change === "removed";
  const subject = removed ? `Vous ne faites plus partie de l'espace « ${o.tenantName} »` : `Votre rôle dans l'espace « ${o.tenantName} » a changé`;
  const heading = removed ? "Accès retiré" : "Rôle modifié";
  const lead = removed
    ? `${o.byName} a retiré votre accès à l'espace « ${o.tenantName} » le ${o.when}. Votre compte NuitSignal a été supprimé et vos sessions sont fermées.`
    : `${o.byName} a modifié votre rôle dans l'espace « ${o.tenantName} » le ${o.when} : vous passez de « ${o.previousRoleLabel} » à « ${o.roleLabel} ». Ce changement s'applique tout de suite.`;
  const extra = !removed && o.mfaRequired ? "Ce rôle exige la double authentification : si elle n'est pas encore active sur votre compte, il vous sera demandé de l'activer à votre prochaine action." : "";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: removed ? "Votre accès à l'espace a été retiré." : `Votre nouveau rôle : ${o.roleLabel}.`,
    heading,
    paragraphs: [esc(hello), esc(lead), ...(extra ? [esc(extra)] : [])],
    ...(removed ? {} : { button: { label: "Ouvrir NuitSignal", url: base } }),
    notice: removed ? "Vous pensez qu'il s'agit d'une erreur ? Contactez la personne qui gère l'espace." : "Ce changement ne vous concerne pas ou vous surprend ? Contactez la personne qui gère l'espace.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité.",
  });
  const text = [hello, "", lead, ...(extra ? ["", extra] : []), "", ...(removed ? [] : [`Ouvrir NuitSignal : ${base}`, ""]), removed ? "Vous pensez qu'il s'agit d'une erreur ? Contactez la personne qui gère l'espace." : "Ce changement ne vous concerne pas ou vous surprend ? Contactez la personne qui gère l'espace."].join("\n");
  return { subject, html, text };
}
