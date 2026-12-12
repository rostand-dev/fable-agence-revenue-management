/**
 * Flux OIDC « code + PKCE (S256) » avec Google, par `openid-client` v6.
 *
 * - Avant l'aller chez Google : `state`, `nonce` et `code_verifier` sont tirés au hasard et rangés dans UN cookie chiffré (AES-256-GCM, lib/secret.ts),
 *   httpOnly, 10 minutes, limité au chemin /api/auth/google. Rien n'est lu dans l'adresse de retour qui ne soit lié à ce cookie.
 * - Au retour : le cookie est lu et supprimé aussitôt (usage unique, y compris côté serveur : l'identifiant du cookie ne sert qu'une fois), puis le code est échangé.
 *   `openid-client` contrôle le `state`, l'émetteur (`iss`), l'audience (`aud`), le `nonce` et l'expiration (`exp`) ; la signature RS256 est vérifiée en plus avec les clés publiques du fournisseur (jose).
 * - `email_verified` doit être vrai : une adresse non confirmée chez Google ne sert ni à s'inscrire ni à se connecter.
 */
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import * as client from "openid-client";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { db, schema } from "@/db";
import { decryptSecret, encryptSecret } from "@/lib/secret";
import { safeNext } from "@/lib/remember-policy";
import { isLoopback, OIDC_STATE_MINUTES, type GoogleConfig, type OidcMode, type OidcState } from "./config";

const COOKIE = "ns_oidc";
const SCOPE = "openid email profile";

const configs = new Map<string, { at: number; config: client.Configuration }>();
/** Clés publiques par émetteur : un seul jeu distant par émetteur (jose le garde en cache et le renouvelle), au lieu d'un nouveau à chaque retour. */
const jwksSets = new Map<string, JWTVerifyGetKey>();
function jwksFor(issuer: string, jwksUri: string): JWTVerifyGetKey {
  const key = `${issuer}|${jwksUri}`;
  let set = jwksSets.get(key);
  if (!set) { set = createRemoteJWKSet(new URL(jwksUri)); jwksSets.set(key, set); }
  return set;
}
/** Métadonnées du fournisseur (découverte), gardées une heure en mémoire. */
async function providerConfig(cfg: GoogleConfig): Promise<client.Configuration> {
  const key = `${cfg.issuer}|${cfg.clientId}|${createHash("sha256").update(cfg.clientSecret).digest("hex").slice(0, 16)}`;
  const hit = configs.get(key);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.config;
  const issuer = new URL(cfg.issuer);
  // http n'est accepté que vers la machine locale (faux fournisseur de test) : config.ts refuse tout autre émetteur en clair
  const insecure = issuer.protocol === "http:" && isLoopback(issuer.hostname);
  const config = await client.discovery(issuer, cfg.clientId, cfg.clientSecret, undefined, insecure ? { execute: [client.allowInsecureRequests] } : undefined);
  configs.set(key, { at: Date.now(), config });
  return config;
}

const secureCookie = () => (process.env.APP_URL ?? "").startsWith("https");

export type StartOptions = { invitation?: string; mode: OidcMode; next?: string | null; remember?: boolean; userId?: string; loginHint?: string; cancelDeletion?: boolean };

/** Prépare l'aller chez Google : pose le cookie chiffré et renvoie l'adresse d'autorisation. */
export async function beginAuthorization(cfg: GoogleConfig, o: StartOptions): Promise<string> {
  const config = await providerConfig(cfg);
  const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
  const payload: OidcState = {
    id: randomBytes(16).toString("hex"), state, nonce, codeVerifier, mode: o.mode, next: safeNext(o.next), remember: !!o.remember,
    ...(o.userId ? { userId: o.userId } : {}), ...(o.invitation ? { invitation: o.invitation } : {}), ...(o.cancelDeletion ? { cancelDeletion: true } : {}), exp: Date.now() + OIDC_STATE_MINUTES * 60_000,
  };
  const params: Record<string, string> = {
    redirect_uri: cfg.redirectUri, scope: SCOPE, response_type: "code", state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier), code_challenge_method: "S256",
  };
  // « Confirmation Google » : Google ne documente pas prompt=login. On demande le sélecteur de compte (prompt=select_account) et max_age=0.
  // Limite assumée : Google n'envoie pas toujours `auth_time` ; sans lui, la fraîcheur ne se prouve pas par l'id_token, on accepte parce que la personne vient de passer par le sélecteur de compte
  // (le callback exige en plus que le `sub` soit celui du compte lié). Si `auth_time` est présent, il doit dater de moins de 5 minutes (callback).
  if (o.mode === "reauth") { params.prompt = "select_account"; params.max_age = "0"; }
  else if (o.mode === "link" || o.mode === "invitation") params.prompt = "select_account";
  if (o.loginHint) params.login_hint = o.loginHint;
  const url = client.buildAuthorizationUrl(config, params);
  (await cookies()).set(COOKIE, encryptSecret(JSON.stringify(payload)), { httpOnly: true, sameSite: "lax", secure: secureCookie(), path: "/api/auth/google", maxAge: OIDC_STATE_MINUTES * 60 });
  return url.toString();
}

/** Lit ET supprime le cookie. Retourne null s'il manque, est illisible, expiré ou déjà utilisé. */
export async function takeState(): Promise<OidcState | null> {
  const jar = await cookies();
  const raw = jar.get(COOKIE)?.value;
  jar.set(COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookie(), path: "/api/auth/google", maxAge: 0 });
  if (!raw) return null;
  let s: OidcState;
  try { s = JSON.parse(decryptSecret(raw)) as OidcState; } catch { return null; }
  if (!s || typeof s.id !== "string" || typeof s.state !== "string" || typeof s.nonce !== "string" || typeof s.codeVerifier !== "string" || !(s.exp > Date.now())) return null;
  // usage unique côté serveur : un cookie recopié ne passe pas une seconde fois
  // atomique : l'identifiant du cookie est la clé primaire de la ligne ; deux retours simultanés ne peuvent pas l'insérer tous les deux
  const rowId = "oidc_" + createHash("sha256").update(`oidc-state:${s.id}`).digest("hex").slice(0, 40);
  const claimed = await db.insert(schema.authAttempts).values({ id: rowId, kind: "oidc-state-used", keyHash: rowId }).onConflictDoNothing().returning({ id: schema.authAttempts.id });
  if (claimed.length !== 1) return null;
  return s;
}

/** Ce que l'application retient de l'id_token. */
export type GoogleClaims = { sub: string; email: string; emailVerified: boolean; name: string; authTime: number | null };

/** Échange le code contre les jetons et valide l'id_token. Lève une erreur au moindre doute (le message n'est jamais montré). */
export async function completeAuthorization(cfg: GoogleConfig, st: OidcState, returned: URLSearchParams): Promise<GoogleClaims> {
  const config = await providerConfig(cfg);
  // l'adresse de retour est reconstruite sur l'adresse publique (derrière le proxy, celle de la requête est interne)
  const current = new URL(cfg.redirectUri);
  current.search = returned.toString();
  const tokens = await client.authorizationCodeGrant(config, current, { pkceCodeVerifier: st.codeVerifier, expectedState: st.state, expectedNonce: st.nonce, idTokenExpected: true });
  const idToken = tokens.id_token;
  const claims = tokens.claims();
  if (!idToken || !claims) throw new Error("id_token absent");
  const meta = config.serverMetadata();
  // sans jwks_uri, la signature ne peut pas être vérifiée : on échoue plutôt que de sauter le contrôle
  if (!meta.jwks_uri) throw new Error("jwks_uri absent des métadonnées du fournisseur");
  await jwtVerify(idToken, jwksFor(meta.issuer, meta.jwks_uri), { issuer: meta.issuer, audience: cfg.clientId, algorithms: ["RS256"] });
  const sub = typeof claims.sub === "string" ? claims.sub : "", email = typeof claims.email === "string" ? claims.email : "";
  if (!sub || sub.length > 255 || !email) throw new Error("revendications incomplètes");
  // Google envoie un booléen ; certains fournisseurs envoient la chaîne « true »
  const ev: unknown = claims.email_verified;
  const emailVerified = ev === true || ev === "true";
  const name = typeof claims.name === "string" ? claims.name.trim() : "";
  return { sub, email: email.trim().toLowerCase(), emailVerified, name, authTime: typeof claims.auth_time === "number" ? claims.auth_time : null };
}
