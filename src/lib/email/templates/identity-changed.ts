import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * Alerte de sécurité : un compte Google vient d'être lié au compte NuitSignal, ou délié.
 * Le message part toujours vers l'adresse du compte NuitSignal : si ce n'est pas la personne, elle sait qu'il faut agir tout de suite.
 */
export function identityChangedEmail(o: { appUrl: string; when: string; change: "linked" | "unlinked"; providerEmail: string; name?: string }): Rendered {
  const linked = o.change === "linked";
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const base = o.appUrl.replace(/\/+$/, "");
  const forgot = `${base}/mot-de-passe-oublie`;
  const subject = linked ? "Un compte Google a été lié à votre compte NuitSignal" : "Un compte Google a été délié de votre compte NuitSignal";
  const heading = linked ? "Compte Google lié" : "Compte Google délié";
  const strong = (t: string) => `<strong style="color:#eef1f8;">${esc(t)}</strong>`;
  const lead = linked
    ? `Le compte Google ${strong(o.providerEmail)} a été <strong style="color:#eef1f8;">lié</strong> à votre espace NuitSignal le ${strong(o.when)}. Il permet de vous connecter avec le bouton « Continuer avec Google ».`
    : `Le compte Google ${strong(o.providerEmail)} a été <strong style="color:#eef1f8;">délié</strong> de votre espace NuitSignal le ${strong(o.when)}. Il ne permet plus de vous connecter.`;
  const leadText = linked
    ? `Le compte Google ${o.providerEmail} a été lié à votre espace NuitSignal le ${o.when}. Il permet de vous connecter avec le bouton « Continuer avec Google ».`
    : `Le compte Google ${o.providerEmail} a été délié de votre espace NuitSignal le ${o.when}. Il ne permet plus de vous connecter.`;
  const tip = "Vous pouvez le lier ou le délier à tout moment depuis Paramètres, Compte et sécurité.";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: linked ? "Un compte Google peut maintenant ouvrir votre espace." : "Un compte Google ne peut plus ouvrir votre espace.",
    heading,
    paragraphs: [esc(hello), lead, esc(tip)],
    button: { label: "Ouvrir la sécurité du compte", url: `${base}/parametres/compte#securite` },
    notice: "Ce n'est pas vous ? Changez immédiatement votre mot de passe depuis la page « Mot de passe oublié », puis déliez le compte Google que vous ne reconnaissez pas.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité.",
  });
  const text = [hello, "", leadText, "", tip, "", `Sécurité du compte : ${base}/parametres/compte#securite`, "", `Ce n'est pas vous ? Changez immédiatement votre mot de passe : ${forgot}`].join("\n");
  return { subject, html, text };
}
