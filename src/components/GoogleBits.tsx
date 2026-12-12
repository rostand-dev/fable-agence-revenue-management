"use client";
import { usePathname } from "next/navigation";

/** Logo Google (couleurs officielles), décoratif : le libellé du bouton porte le sens. */
export function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false" style={{ flex: "none" }}>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.01 24.01 0 0 0 0 21.56l7.98-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * « Continuer avec Google » : connexion ou inscription (même parcours : le serveur décide). Lien simple vers /api/auth/google/start ;
 * la case « Rester connecté » de la page de connexion, si elle est cochée, est transmise au clic (honorée seulement après la connexion et, si elle est active, la double authentification).
 * `cancelDeletion` : la personne a confirmé que se connecter annule la suppression de son compte.
 */
export function GoogleSignInButton({ cancelDeletion = false, label = "Continuer avec Google" }: { cancelDeletion?: boolean; label?: string }) {
  const base = `/api/auth/google/start${cancelDeletion ? "?cancel_deletion=1" : ""}`;
  return (
    <div data-testid="google-login">
      <div className="auth-or" aria-hidden="true">ou</div>
      <a className="btn google-btn" href={base} style={{ width: "100%", minHeight: 48 }}
        onClick={(e) => {
          const remember = (document.getElementById("remember") as HTMLInputElement | null)?.checked;
          e.currentTarget.href = remember ? `${base}${base.includes("?") ? "&" : "?"}remember=1` : base;
        }}>
        <GoogleLogo />{label}
      </a>
    </div>
  );
}

/** Lien « Confirmer avec Google » : Google redemande la connexion, puis la personne revient ici. */
export function GoogleReauthLink({ next }: { next?: string }) {
  const path = usePathname();
  const target = next ?? `${path}#securite`;
  return <a className="btn" href={`/api/auth/google/start?mode=reauth&next=${encodeURIComponent(target)}`} style={{ minHeight: 44 }} data-testid="google-reauth"><GoogleLogo />Confirmer avec Google</a>;
}


/** « Continuer avec Google » depuis une invitation (US-010) : seule l'adresse invitée est acceptée par le serveur. Le jeton ne quitte la page que vers notre propre route de départ. */
export function GoogleInvitationButton({ token }: { token: string }) {
  return (
    <div data-testid="google-invitation">
      <div className="auth-or" aria-hidden="true">ou</div>
      <a className="btn google-btn" href={`/api/auth/google/start?mode=invitation&invitation=${encodeURIComponent(token)}`} style={{ width: "100%", minHeight: 48 }}><GoogleLogo />Continuer avec Google</a>
    </div>
  );
}
