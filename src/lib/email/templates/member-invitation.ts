import { esc, renderLayout } from "./layout";
import type { Rendered } from "./reset-password";

/**
 * Invitation à rejoindre un espace NuitSignal (US-010). Le lien est personnel et à usage unique ; il expire au bout de `days` jours.
 * `mfaRequired` : le rôle proposé impose la double authentification (MFA_REQUIRED_ROLES) : le message le dit avant l'acceptation.
 */
export function memberInvitationEmail(o: { appUrl: string; link: string; days: number; tenantName: string; inviterName: string; roleLabel: string; roleSummary: string; mfaRequired: boolean }): Rendered {
  const subject = `${o.inviterName} vous invite à rejoindre « ${o.tenantName} » sur NuitSignal`;
  const lead = `<strong style="color:#eef1f8;">${esc(o.inviterName)}</strong> vous invite à rejoindre l'espace <strong style="color:#eef1f8;">${esc(o.tenantName)}</strong> sur NuitSignal, avec le rôle <strong style="color:#eef1f8;">${esc(o.roleLabel)}</strong>.`;
  const leadText = `${o.inviterName} vous invite à rejoindre l'espace « ${o.tenantName} » sur NuitSignal, avec le rôle ${o.roleLabel}.`;
  const mfaLine = "Ce rôle exige la double authentification : après votre première connexion, vous devrez activer une application d'authentification ou une passkey pour continuer.";
  const html = renderLayout({
    appUrl: o.appUrl,
    preheader: `Invitation avec le rôle ${o.roleLabel}, valable ${o.days} jours.`,
    heading: "Vous êtes invité(e)",
    paragraphs: [lead, esc(o.roleSummary), `Créez votre compte avec cette adresse e-mail, ou continuez avec Google si l'adresse est celle de votre compte Google. Le lien est personnel, à usage unique, et valable ${o.days} jour${o.days > 1 ? "s" : ""}.`, ...(o.mfaRequired ? [esc(mfaLine)] : [])],
    button: { label: "Rejoindre l'espace", url: o.link },
    fallbackUrl: o.link,
    notice: "Vous ne connaissez pas cette personne, ou vous n'attendiez pas cette invitation ? Ignorez ce message : sans action de votre part, rien n'est créé.",
    footer: "NuitSignal — votre agence de revenue management. Message automatique, merci de ne pas y répondre.",
  });
  const text = [
    "Bonjour,", "", leadText, o.roleSummary, "",
    `Créez votre compte avec cette adresse e-mail, ou continuez avec Google si l'adresse est celle de votre compte Google. Le lien est personnel, à usage unique, et valable ${o.days} jour${o.days > 1 ? "s" : ""}.`, "",
    ...(o.mfaRequired ? [mfaLine, ""] : []),
    `Rejoindre l'espace : ${o.link}`, "",
    "Vous ne connaissez pas cette personne, ou vous n'attendiez pas cette invitation ? Ignorez ce message : sans action de votre part, rien n'est créé.",
  ].join("\n");
  return { subject, html, text };
}
