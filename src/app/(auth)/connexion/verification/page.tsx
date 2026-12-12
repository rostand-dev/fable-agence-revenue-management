import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getPendingMfaUser, getUserForSecurity } from "@/lib/auth";
import { MFA_PENDING_MINUTES } from "@/lib/mfa/policy";
import { hasTotp, passkeyCount } from "@/lib/mfa/service";
import { passkeysEnabledFor, requestOrigin } from "@/lib/webauthn/config";
import { rememberDaysFromEnv } from "@/lib/remember-policy";
import { AuthFrame } from "../../AuthFrame";
import { MfaLoginForm } from "../../MfaLoginForm";

export const metadata = { title: "Vérification en deux étapes", robots: { index: false } };
export const dynamic = "force-dynamic";
/** Second temps de la connexion. Sans session « en attente » (expirée, jamais ouverte) : retour à la connexion. */
export default async function Page({ searchParams }: { searchParams: Promise<{ memoriser?: string }> }) {
  if (await getUserForSecurity()) redirect("/");
  const pending = await getPendingMfaUser();
  if (!pending) redirect("/connexion?verification=expiree");
  const { memoriser } = await searchParams;
  const [totp, passkeys] = [await hasTotp(pending.id), (await passkeyCount(pending.id)) > 0];
  // passkeys du compte : proposées seulement depuis une origine déclarée ; ailleurs (preview), le code de l'application ou un code de secours restent possibles
  const passkeysUsable = passkeys && passkeysEnabledFor(requestOrigin(await headers()));
  return <AuthFrame><MfaLoginForm minutes={MFA_PENDING_MINUTES} rememberDays={rememberDaysFromEnv()} rememberChecked={memoriser === "1"} totp={totp} passkeys={passkeysUsable} passkeysUnavailable={passkeys && !passkeysUsable} /></AuthFrame>;
}
