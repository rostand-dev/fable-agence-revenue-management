import { redirect } from "next/navigation";
import { getPendingMfaUser, getUser } from "@/lib/auth";
import { MFA_PENDING_MINUTES } from "@/lib/mfa/policy";
import { rememberDaysFromEnv } from "@/lib/remember-policy";
import { AuthFrame } from "../../AuthFrame";
import { MfaLoginForm } from "../../MfaLoginForm";

export const metadata = { title: "Vérification en deux étapes", robots: { index: false } };
export const dynamic = "force-dynamic";
/** Second temps de la connexion. Sans session « en attente » (expirée, jamais ouverte) : retour à la connexion. */
export default async function Page({ searchParams }: { searchParams: Promise<{ memoriser?: string }> }) {
  if (await getUser()) redirect("/");
  if (!(await getPendingMfaUser())) redirect("/connexion?verification=expiree");
  const { memoriser } = await searchParams;
  return <AuthFrame><MfaLoginForm minutes={MFA_PENDING_MINUTES} rememberDays={rememberDaysFromEnv()} rememberChecked={memoriser === "1"} /></AuthFrame>;
}
