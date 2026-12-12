import { randomBytes, scryptSync } from "node:crypto";
import type { Page, TestInfo } from "@playwright/test";
import { encryptSecret } from "../../src/lib/secret";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "../../src/lib/mfa/recovery";
import { generateSecret, stepAt, totpAt } from "../../src/lib/mfa/totp";
import { sql } from "./tenant";

export const PASSWORD = "e2e-mfa-passw0rd-long";

/**
 * Prochain code TOTP utilisable : un code ne sert qu'une fois et le serveur refuse tout pas antérieur ou égal au dernier accepté.
 * `suivi.dernier` mémorise ce pas. Le code du pas `dernier + 1` est accepté dès que l'horloge est à un pas de lui (fenêtre ±1) :
 * on attend ce moment au besoin (30 s au plus), sans jamais toucher à l'horloge du serveur.
 */
export type Suivi = { secret: string; dernier: number };
export async function prochainCode(suivi: Suivi): Promise<string> {
  const cible = suivi.dernier + 1;
  while (stepAt() + 1 < cible) await new Promise((r) => setTimeout(r, 500));
  suivi.dernier = cible;
  return totpAt(suivi.secret, cible * 30_000);
}
/** Code du pas courant (activation : première utilisation du secret). */
export function codeCourant(suivi: Suivi): string {
  suivi.dernier = stepAt();
  return totpAt(suivi.secret);
}

export type Espace = { tenant: string; userId: string; email: string; secret: string; codes: string[]; suivi: Suivi; drop: () => Promise<void> };

/** Un espace propre au test, avec ou sans MFA déjà active (secret chiffré comme le fait l'application, 10 codes de secours). Personne n'est connecté. */
export async function creerEspace(info: TestInfo, o: { mfa: boolean }): Promise<Espace> {
  if (!process.env.APP_SECRET) throw new Error("APP_SECRET doit être posée dans l'environnement du test (même valeur que l'application) pour créer un facteur MFA.");
  const tag = `${info.project.name}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const tenant = `tn_e2e_mfa_${tag}`, userId = `usr_e2e_mfa_${tag}`, email = `e2e-mfa-${tag}@example.test`;
  const salt = randomBytes(16);
  await sql("insert into tenants (id, name) values ($1, $2)", [tenant, "Test MFA"]);
  await sql("insert into users (id, tenant_id, email, name, password_hash, role) values ($1, $2, $3, $4, $5, 'OWNER')", [userId, tenant, email, "Test MFA", `scrypt$${salt.toString("hex")}$${scryptSync(PASSWORD, salt, 64).toString("hex")}`]);
  const secret = generateSecret(), codes = generateRecoveryCodes();
  if (o.mfa) {
    await sql("insert into user_mfa_factors (id, user_id, secret_enc, confirmed_at) values ($1, $2, $3, now())", [`mfa_e2e_${tag}`.slice(0, 60), userId, encryptSecret(secret)]);
    for (const [i, c] of codes.entries()) await sql("insert into mfa_recovery_codes (id, user_id, code_hash) values ($1, $2, $3)", [`rcv_e2e_${i}_${tag}`.slice(0, 60), userId, hashRecoveryCode(normalizeRecoveryCode(c)!)]);
  }
  const drop = async () => {
    await sql("delete from tenants where id = $1", [tenant]); // l'utilisateur, ses sessions, son facteur et ses codes suivent (cascade)
  };
  return { tenant, userId, email, secret, codes, suivi: { secret, dernier: stepAt() - 1 }, drop };
}

/** Saisit l'adresse et le mot de passe, sans rien attendre ensuite. */
export async function saisirIdentifiants(page: Page, email: string, remember = false) {
  await page.goto("/connexion");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  if (remember) await page.getByLabel("Rester connecté sur cet appareil").check();
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
}
