"use client";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { useSyncExternalStore } from "react";

/** Le navigateur sait faire du WebAuthn (faux côté serveur : l'affichage se complète après l'hydratation). */
export const useWebAuthnSupport = (): boolean => useSyncExternalStore(() => () => {}, () => browserSupportsWebAuthn(), () => false);

/** Message en français pour une erreur du navigateur (annulation, délai dépassé, appareil sans passkey…). */
export function passkeyBrowserError(e: unknown): string {
  const name = (e as { name?: string })?.name ?? "";
  const code = (e as { code?: string })?.code ?? "";
  if (name === "NotAllowedError" || code === "ERROR_CEREMONY_ABORTED") return "La vérification a été annulée ou a expiré. Réessayez.";
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || name === "InvalidStateError") return "Cet appareil a déjà une passkey enregistrée pour ce compte.";
  if (name === "SecurityError" || code === "ERROR_INVALID_DOMAIN" || code === "ERROR_INVALID_RP_ID") return "Les passkeys ne sont pas utilisables sur cette adresse.";
  return "La passkey n'a pas pu être utilisée sur cet appareil. Réessayez, ou utilisez un autre moyen.";
}

export async function askPasskey(optionsJSON: PublicKeyCredentialRequestOptionsJSON): Promise<{ response: AuthenticationResponseJSON } | { error: string }> {
  try { return { response: await startAuthentication({ optionsJSON }) }; } catch (e) { return { error: passkeyBrowserError(e) }; }
}
export async function createPasskey(optionsJSON: PublicKeyCredentialCreationOptionsJSON): Promise<{ response: RegistrationResponseJSON } | { error: string }> {
  try { return { response: await startRegistration({ optionsJSON }) }; } catch (e) { return { error: passkeyBrowserError(e) }; }
}
