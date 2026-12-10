/**
 * Comptes dont les données ne s'exportent ni ne se suppriment depuis l'écran (US-123) : la démo publique en lecture seule (DEMO_READONLY) et le compte de démonstration
 * des environnements de test (DEMO_ACCOUNT_EMAIL, quand DEMO_ACCOUNT_ENABLED est actif) — une suppression y casserait l'environnement pour tout le monde.
 * Module pur : l'environnement est passé en paramètre.
 */
import { demoReadonly } from "../demo-mode";

export const DEMO_ACCOUNT_REFUSAL = "Le compte de démonstration ne peut ni être exporté ni être supprimé : il est partagé et ses données sont fictives.";
const TRUE = /^\s*(true|1|on|yes|oui)\s*$/i;

export function isProtectedDemoAccount(email: string, env: Record<string, string | undefined> = process.env): boolean {
  if (demoReadonly(env.DEMO_READONLY)) return true;
  return TRUE.test(env.DEMO_ACCOUNT_ENABLED ?? "") && !!env.DEMO_ACCOUNT_EMAIL && env.DEMO_ACCOUNT_EMAIL.trim().toLowerCase() === email.trim().toLowerCase();
}
