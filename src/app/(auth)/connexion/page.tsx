import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { demoReadonly } from "@/lib/demo-mode";
import { loginAction } from "@/app/actions/auth";
import { getUserForSecurity } from "@/lib/auth";
import { rememberDaysFromEnv } from "@/lib/remember-policy";
import { idleMinutesFromEnv } from "@/lib/session-policy";
import { frenchDayFromIso, googleEnabledFor, GOOGLE_MESSAGES } from "@/lib/oidc/config";
import { passkeysEnabledFor, requestOrigin } from "@/lib/webauthn/config";
import { AuthFrame } from "../AuthFrame";
import { AuthForm } from "../AuthForm";

export const metadata = { title: "Connexion" };
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ expire?: string; reinit?: string; suppression?: string; verification?: string; google?: string; date?: string }> }) {
  if (demoReadonly()) redirect("/demo"); // démo publique : pas de compte à saisir
  if (await getUserForSecurity()) redirect("/");
  const { expire, reinit, suppression, verification, google, date } = await searchParams;
  const origin = requestOrigin(await headers());
  // délai de grâce d'une suppression : le code « suppression » demande la confirmation. La date de l'adresse n'est affichée que si elle est une date ISO valide (AAAA-MM-JJ), reformatée ; jamais le texte brut.
  const googleDeletionDate = google === "suppression" ? frenchDayFromIso(date) : undefined;
  const googleNotice = google && Object.hasOwn(GOOGLE_MESSAGES, google) ? GOOGLE_MESSAGES[google] : null;
  return <AuthFrame><AuthForm mode="login" action={loginAction} expired={expire === "1"} idleMinutes={idleMinutesFromEnv()} reset={reinit === "1"} deletion={suppression === "demandee"} mfaExpired={verification === "expiree"} passkeys={passkeysEnabledFor(origin)} google={!!googleEnabledFor(origin)} googleNotice={googleNotice} googleDeletionDate={googleDeletionDate} rememberDays={rememberDaysFromEnv()} /></AuthFrame>;
}
