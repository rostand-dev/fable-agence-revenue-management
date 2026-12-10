import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

const base = (appUrl: string) => appUrl.replace(/\/+$/, "");

/** Confirmation d'une demande de suppression : date de purge, ce qui sera effacé, et le lien pour annuler (sans mot de passe). */
export function accountDeletionRequestedEmail(o: { appUrl: string; cancelLink: string; purgeOn: string; days: number; name?: string }): Rendered {
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const subject = "Suppression de votre compte NuitSignal demandée";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: `Votre compte sera supprimé définitivement le ${o.purgeOn}. Vous pouvez encore annuler.`,
    heading: "Suppression de votre compte demandée",
    paragraphs: [
      esc(hello),
      `Nous avons bien enregistré votre demande de suppression. Vous avez été déconnecté(e) de tous vos appareils, et nous avons cessé de lire vos logements.`,
      `Votre compte et toutes ses données (logements, réservations, décisions, clés enregistrées) seront <strong style="color:#eef1f8;">supprimés définitivement le ${esc(o.purgeOn)}</strong>, soit ${o.days} jours après votre demande. Le journal d'audit est conservé sans votre nom ni votre adresse.`,
      "Vous avez changé d'avis ? Jusqu'à cette date, il suffit de vous reconnecter ou de cliquer ci-dessous : rien n'aura été perdu. Attention : se reconnecter à NuitSignal annule la suppression ; si vous voulez qu'elle aille à son terme, ne vous connectez plus.",
    ],
    button: { label: "Annuler la suppression", url: o.cancelLink },
    fallbackUrl: o.cancelLink,
    notice: "Ce n'est pas vous qui avez fait cette demande ? Annulez-la avec le lien ci-dessus, puis changez votre mot de passe depuis la page « Mot de passe oublié ».",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité ; ne transmettez pas ce lien.",
  });
  const text = [
    hello, "",
    "Nous avons bien enregistré votre demande de suppression. Vous avez été déconnecté(e) de tous vos appareils, et nous avons cessé de lire vos logements.", "",
    `Votre compte et toutes ses données seront supprimés définitivement le ${o.purgeOn}, soit ${o.days} jours après votre demande. Le journal d'audit est conservé sans votre nom ni votre adresse.`, "",
    "Vous avez changé d'avis ? Jusqu'à cette date, reconnectez-vous ou ouvrez ce lien :", "", o.cancelLink, "",
    "Attention : se reconnecter à NuitSignal annule la suppression ; si vous voulez qu'elle aille à son terme, ne vous connectez plus.", "",
    "Ce n'est pas vous qui avez fait cette demande ? Annulez-la avec ce lien, puis changez votre mot de passe depuis la page « Mot de passe oublié ».",
  ].join("\n");
  return { subject, html, text };
}

/** Annulation : le compte est rétabli tel quel. */
export function accountDeletionCancelledEmail(o: { appUrl: string; via: "LOGIN" | "LINK"; name?: string }): Rendered {
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const subject = "La suppression de votre compte NuitSignal est annulée";
  const how = o.via === "LOGIN" ? "Votre reconnexion a annulé la demande." : "Vous avez annulé la demande depuis le lien reçu par e-mail.";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: "Votre compte est conservé, rien n'a été supprimé.",
    heading: "Suppression annulée",
    paragraphs: [esc(hello), esc(how) + " Votre compte et toutes ses données sont conservés, rien n'a été supprimé.", "Les lectures de vos logements reprennent à leur prochaine échéance."],
    button: { label: "Me connecter", url: `${base(o.appUrl)}/connexion` },
    notice: "Ce n'est pas vous ? Changez immédiatement votre mot de passe depuis la page « Mot de passe oublié » et vérifiez vos intégrations.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique de sécurité.",
  });
  const text = [hello, "", `${how} Votre compte et toutes ses données sont conservés, rien n'a été supprimé.`, "", `Me connecter : ${base(o.appUrl)}/connexion`, "", "Ce n'est pas vous ? Changez immédiatement votre mot de passe depuis la page « Mot de passe oublié »."].join("\n");
  return { subject, html, text };
}

/** Dernier message, envoyé avant l'effacement de l'adresse. */
export function accountPurgedEmail(o: { appUrl: string; name?: string }): Rendered {
  const hello = o.name ? `Bonjour ${o.name},` : "Bonjour,";
  const subject = "Votre compte NuitSignal a été supprimé";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: "La suppression de votre compte est terminée.",
    heading: "Votre compte est supprimé",
    paragraphs: [esc(hello), "Comme vous l'aviez demandé, votre compte et toutes ses données ont été supprimés définitivement. Nous ne conservons plus ni votre nom ni votre adresse e-mail.", "Merci d'avoir utilisé NuitSignal. Vous pouvez créer un nouvel espace à tout moment."],
    footer: "NuitSignal — votre agence de revenue management. Ce message est le dernier : votre adresse vient d'être effacée.",
  });
  const text = [hello, "", "Comme vous l'aviez demandé, votre compte et toutes ses données ont été supprimés définitivement. Nous ne conservons plus ni votre nom ni votre adresse e-mail.", "", "Merci d'avoir utilisé NuitSignal."].join("\n");
  return { subject, html, text };
}
