import Link from "next/link";
import { redirect } from "next/navigation";
import { logoutAction } from "@/app/actions/auth";
import { Submit } from "@/components/forms";
import { Icon, Logo } from "@/components/Icon";
import { MfaPanel } from "@/components/MfaPanel";
import { PasskeyPanel } from "@/components/PasskeyPanel";
import { requireUser } from "@/lib/auth";
import { mfaRequiredRoles } from "@/lib/members/policy";
import { ROLE_LABEL } from "@/lib/rbac";
import { securityContext } from "@/lib/security-context";

export const metadata = { title: "Activez la double authentification", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Politique MFA_REQUIRED_ROLES (US-010) : la personne dont le rôle exige un second facteur et qui n'en a aucun arrive ici après sa connexion
 * (lib/auth.ts : `requireUser` renvoie tout le reste vers cette page). Elle ne peut rien faire d'autre qu'activer une application d'authentification
 * ou une passkey, ou se déconnecter. Une fois un second facteur actif, elle continue.
 */
export default async function Page() {
  const user = await requireUser({ security: true });
  const ctx = await securityContext(user);
  const required = user.mfaGate || (mfaRequiredRoles().includes(user.role) && !ctx.demo);
  // aucune obligation (ou compte de démonstration) : rien à faire ici
  if (!required) redirect("/");
  const done = ctx.anyFactor;
  return (
    <main className="gate" data-testid="mfa-obligatoire">
      <header className="gate-head"><Logo width={170} /></header>
      <div className="gate-body">
        <h1>Activez la double authentification pour continuer</h1>
        <p className="muted">Le rôle « {ROLE_LABEL[user.role]} » de votre espace exige un second facteur : une application d'authentification (code à 6 chiffres) ou une passkey. Tant qu'il n'est pas actif, aucun autre écran n'est accessible.</p>
        {done && (
          <div className="banner banner-sain" role="status" data-testid="mfa-obligatoire-ok"><Icon name="check" /><div><p className="banner-title">Double authentification activée</p><p className="banner-body">Conservez vos codes de secours, puis continuez.</p></div></div>
        )}
        <h2>Application d'authentification</h2>
        <MfaPanel enabled={ctx.totpOn} recoveryLeft={ctx.recoveryLeft} demo={ctx.demo} passkeys={ctx.passkeysAvailable && ctx.passkeyRows.length > 0} protectedByPasskey={ctx.passkeyRows.length > 0} reauth={ctx.reauth} enrollReauth={ctx.enrollReauth} />
        <h2>Passkey</h2>
        <PasskeyPanel items={ctx.passkeyRows.map((p) => ({ id: p.id, name: p.name, created: p.createdAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", year: "numeric" }), lastUsed: null, synced: p.deviceType === "multiDevice" }))} available={ctx.passkeysAvailable} rpHost={ctx.cfg.rpId} demo={ctx.demo} addMode={ctx.addMode} hasTotp={ctx.totpOn} reauth={ctx.reauth} />
        <div className="gate-foot">
          {done && <Link className="btn btn-primary" href="/" data-testid="mfa-obligatoire-continuer" style={{ minHeight: 48 }}>Continuer vers NuitSignal</Link>}
          <form action={logoutAction}><Submit className="btn" icon="logout" pendingLabel="Déconnexion…">Se déconnecter</Submit></form>
        </div>
      </div>
    </main>
  );
}
