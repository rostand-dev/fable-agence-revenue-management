import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { demoReadonly } from "@/lib/demo-mode";
import { loginAction } from "@/app/actions/auth";
import { getUser } from "@/lib/auth";
import { rememberDaysFromEnv } from "@/lib/remember-policy";
import { idleMinutesFromEnv } from "@/lib/session-policy";
import { passkeysEnabledFor, requestOrigin } from "@/lib/webauthn/config";
import { AuthFrame } from "../AuthFrame";
import { AuthForm } from "../AuthForm";

export const metadata = { title: "Connexion" };
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ expire?: string; reinit?: string; suppression?: string; verification?: string }> }) {
  if (demoReadonly()) redirect("/demo"); // démo publique : pas de compte à saisir
  if (await getUser()) redirect("/");
  const { expire, reinit, suppression, verification } = await searchParams;
  return <AuthFrame><AuthForm mode="login" action={loginAction} expired={expire === "1"} idleMinutes={idleMinutesFromEnv()} reset={reinit === "1"} deletion={suppression === "demandee"} mfaExpired={verification === "expiree"} passkeys={passkeysEnabledFor(requestOrigin(await headers()))} rememberDays={rememberDaysFromEnv()} /></AuthFrame>;
}
