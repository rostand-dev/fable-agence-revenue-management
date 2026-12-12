import type { CDPSession, Page } from "@playwright/test";

/**
 * Passkeys en E2E : l'authentificateur virtuel de Chromium (protocole DevTools `WebAuthn`) répond aux appels `navigator.credentials` sans aucune intervention :
 * authentificateur interne, justificatifs découvrables, vérification de l'utilisateur réussie, présence simulée.
 * Chromium refuse une adresse IP comme RP ID : les tests de passkeys s'ouvrent sur `localhost` (WEBAUTHN_RP_ID=localhost, WEBAUTHN_ORIGINS=http://localhost:PORT côté application).
 */
export type Virtuel = { cdp: CDPSession; authenticatorId: string; identifiants: () => Promise<{ credentialId: string; signCount: number; isResidentCredential: boolean; userHandle?: string }[]> };

export async function ajouterAuthentificateur(page: Page, o: { verificationUtilisateur?: boolean } = {}): Promise<Virtuel> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: o.verificationUtilisateur ?? true, automaticPresenceSimulation: true },
  });
  return { cdp, authenticatorId, identifiants: async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials as never };
}

/** Adresse de l'application côté `localhost` (E2E_BASE_URL ou 127.0.0.1:3000 par défaut, hôte remplacé). */
export function baseLocalhost(): string {
  const u = new URL(process.env.E2E_BASE_URL?.trim() || "http://127.0.0.1:3000");
  if (u.hostname === "127.0.0.1") u.hostname = "localhost";
  return u.origin;
}
/** L'adresse « autre que celle des passkeys » : l'application répond aussi sur l'adresse IP, qui n'est pas dans WEBAUTHN_ORIGINS (cas d'une preview). */
export function baseAdresseIp(): string {
  const u = new URL(process.env.E2E_BASE_URL?.trim() || "http://127.0.0.1:3000");
  if (u.hostname === "localhost") u.hostname = "127.0.0.1";
  return u.origin;
}
