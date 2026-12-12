import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * Alerte de sécurité : la double authentification vient d'être activée ou désactivée sur le compte.
 * Le message part toujours vers l'adresse du compte : si ce n'est pas la personne, elle sait qu'il faut agir tout de suite.
 */
export function mfaChangedEmail(o: { appUrl: string; when: string; enabled: boolean; name?: string; issuer?: string }): Rendered {
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const base = o.appUrl.replace(/\/+$/, "");
  const forgot = `${base}/mot-de-passe-oublie`;
  const subject = o.enabled ? "La double authentification est activée sur votre compte NuitSignal" : "La double authentification a été désactivée sur votre compte NuitSignal";
  const heading = o.enabled ? "Double authentification activée" : "Double authentification désactivée";
  const lead = o.enabled
    ? `La double authentification par application a été <strong style="color:#eef1f8;">activée</strong> sur votre espace NuitSignal le <strong style="color:#eef1f8;">${esc(o.when)}</strong>. À chaque connexion sur un nouvel appareil, un code à 6 chiffres vous sera demandé en plus de votre mot de passe.`
    : `La double authentification a été <strong style="color:#eef1f8;">désactivée</strong> sur votre espace NuitSignal le <strong style="color:#eef1f8;">${esc(o.when)}</strong>. Votre mot de passe suffit de nouveau pour vous connecter.`;
  const leadText = o.enabled
    ? `La double authentification par application a été activée sur votre espace NuitSignal le ${o.when}. À chaque connexion sur un nouvel appareil, un code à 6 chiffres vous sera demandé en plus de votre mot de passe.`
    : `La double authentification a été désactivée sur votre espace NuitSignal le ${o.when}. Votre mot de passe suffit de nouveau pour vous connecter.`;
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: o.enabled ? "Un code de votre application sera demandé à la connexion." : "Votre compte n'est plus protégé que par son mot de passe.",
    heading,
    paragraphs: [esc(hello), lead, o.enabled ? "Conservez vos codes de secours dans un endroit sûr : ils permettent de vous connecter si vous perdez votre téléphone." : "Vous pouvez la réactiver à tout moment depuis Paramètres, Compte et sécurité."],
    button: { label: "Ouvrir la sécurité du compte", url: `${base}/parametres/compte#securite` },
    notice: "Ce n'est pas vous ? Changez immédiatement votre mot de passe depuis la page « Mot de passe oublié », puis vérifiez vos intégrations.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité.",
  });
  const text = [
    hello, "",
    leadText, "",
    o.enabled ? "Conservez vos codes de secours dans un endroit sûr : ils permettent de vous connecter si vous perdez votre téléphone." : "Vous pouvez la réactiver à tout moment depuis Paramètres, Compte et sécurité.", "",
    `Sécurité du compte : ${base}/parametres/compte#securite`, "",
    `Ce n'est pas vous ? Changez immédiatement votre mot de passe : ${forgot}`,
  ].join("\n");
  return { subject, html, text };
}
