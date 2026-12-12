import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * Alerte de sécurité : une passkey vient d'être ajoutée ou retirée du compte.
 * Le message part toujours vers l'adresse du compte : si ce n'est pas la personne, elle sait qu'il faut agir tout de suite.
 */
export function passkeyChangedEmail(o: { appUrl: string; when: string; change: "added" | "removed"; passkeyName: string; name?: string }): Rendered {
  const added = o.change === "added";
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const base = o.appUrl.replace(/\/+$/, "");
  const forgot = `${base}/mot-de-passe-oublie`;
  const subject = added ? "Une passkey a été ajoutée à votre compte NuitSignal" : "Une passkey a été retirée de votre compte NuitSignal";
  const heading = added ? "Passkey ajoutée" : "Passkey retirée";
  const strong = (t: string) => `<strong style="color:#eef1f8;">${esc(t)}</strong>`;
  const lead = added
    ? `La passkey ${strong(o.passkeyName)} a été <strong style="color:#eef1f8;">ajoutée</strong> à votre espace NuitSignal le ${strong(o.when)}. Elle permet de vous connecter sans mot de passe et sert de second facteur quand vous saisissez votre mot de passe.`
    : `La passkey ${strong(o.passkeyName)} a été <strong style="color:#eef1f8;">retirée</strong> de votre espace NuitSignal le ${strong(o.when)}. Elle ne permet plus de vous connecter.`;
  const leadText = added
    ? `La passkey « ${o.passkeyName} » a été ajoutée à votre espace NuitSignal le ${o.when}. Elle permet de vous connecter sans mot de passe et sert de second facteur quand vous saisissez votre mot de passe.`
    : `La passkey « ${o.passkeyName} » a été retirée de votre espace NuitSignal le ${o.when}. Elle ne permet plus de vous connecter.`;
  const tip = added ? "Vous pouvez la renommer ou la retirer à tout moment depuis Paramètres, Compte et sécurité." : "Vous pouvez en ajouter une autre à tout moment depuis Paramètres, Compte et sécurité.";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: added ? "Une nouvelle passkey peut ouvrir votre compte." : "Une passkey ne peut plus ouvrir votre compte.",
    heading,
    paragraphs: [esc(hello), lead, esc(tip)],
    button: { label: "Ouvrir la sécurité du compte", url: `${base}/parametres/compte#securite` },
    notice: "Ce n'est pas vous ? Changez immédiatement votre mot de passe depuis la page « Mot de passe oublié », puis retirez les passkeys que vous ne reconnaissez pas.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité.",
  });
  const text = [hello, "", leadText, "", tip, "", `Sécurité du compte : ${base}/parametres/compte#securite`, "", `Ce n'est pas vous ? Changez immédiatement votre mot de passe : ${forgot}`].join("\n");
  return { subject, html, text };
}
