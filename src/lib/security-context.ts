import { headers } from "next/headers";
import type { CurrentUser } from "@/lib/auth";
import type { AddMode } from "@/components/PasskeyPanel";
import type { MfaMode } from "@/components/PersonalData";
import type { ReauthKind } from "@/components/GoogleUi";
import { isMfaFresh } from "@/lib/mfa/policy";
import { hasMfa, hasTotp, recoveryCodesLeft } from "@/lib/mfa/service";
import { googleEnabledFor, isIdpFresh } from "@/lib/oidc/config";
import { googleIdentityOf, signInMethods } from "@/lib/oidc/service";
import { isProtectedDemoAccount } from "@/lib/privacy/account-guard";
import { passkeysOf } from "@/lib/webauthn/service";
import { passkeysEnabledFor, requestOrigin, webauthnConfig } from "@/lib/webauthn/config";

/**
 * Tout ce que les écrans de sécurité de la personne connectée (Paramètres › Compte & sécurité, et la page « Activez la double authentification ») doivent savoir :
 * seconds facteurs, passkeys, Google, et la preuve d'identité que chaque action sensible redemande.
 */
export async function securityContext(user: CurrentUser) {
  const demo = isProtectedDemoAccount(user.email), totpOn = !demo && (await hasTotp(user.id)), anyFactor = !demo && (await hasMfa(user.id));
  const passkeyRows = demo ? [] : await passkeysOf(user.id), recoveryLeft = anyFactor ? await recoveryCodesLeft(user.id) : 0;
  const cfg = webauthnConfig(), origin = requestOrigin(await headers()), passkeysAvailable = passkeysEnabledFor(origin, cfg);
  const googleCfg = googleEnabledFor(origin);
  const methods = await signInMethods(user.id), identity = demo ? null : await googleIdentityOf(user.id);
  // compte sans mot de passe : le second facteur remplace le mot de passe, il est demandé à chaque fois (lib/reauth.ts, verifySecondFactorNow)
  const mfaMode: MfaMode = !anyFactor ? "off" : isMfaFresh(user.mfaVerifiedAt) && methods.password ? "fresh" : "needed";
  // confirmation d'identité des actions sensibles : mot de passe ; sans mot de passe, le second facteur ; sans second facteur, une confirmation Google récente (voir lib/reauth.ts)
  const reauth: ReauthKind = methods.password ? { mode: "password" } : anyFactor ? { mode: "second-factor" } : { mode: "google", fresh: isIdpFresh(user.idpVerifiedAt), available: !!googleCfg };
  // activer la double authentification sans mot de passe exige une preuve récente (Google ou second facteur) : jamais « rien »
  const enrollReauth: ReauthKind = methods.password ? { mode: "password" } : { mode: "google", fresh: isIdpFresh(user.idpVerifiedAt) || isMfaFresh(user.mfaVerifiedAt), available: !!googleCfg };
  const addMode: AddMode = mfaMode;
  return { demo, totpOn, anyFactor, passkeyRows, recoveryLeft, cfg, passkeysAvailable, googleCfg, methods, identity, mfaMode, reauth, enrollReauth, addMode };
}
