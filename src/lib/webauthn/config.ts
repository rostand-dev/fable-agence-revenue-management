/**
 * Passkeys (WebAuthn) : configuration lue dans l'environnement. Fonctions pures, sans accès base ni cookies.
 *
 * - WEBAUTHN_RP_ID : domaine de la « partie de confiance ». Une passkey créée pour un RP ID ne sert que sur ce domaine et ses sous-domaines :
 *   en production, `nuitsignal.rosyops.io` (couvre `connect.` et `staging.`). Défaut : le nom d'hôte d'APP_URL. Jamais vide. Ne se change pas après coup (les passkeys existantes cesseraient de marcher).
 * - WEBAUTHN_ORIGINS : origines complètes (schéma + hôte + port) autorisées à utiliser les passkeys, séparées par des virgules. Défaut : l'origine d'APP_URL.
 * - WEBAUTHN_RP_NAME : nom affiché par le navigateur ou le gestionnaire de mots de passe (défaut « NuitSignal »).
 * Quand l'origine de la requête n'est pas dans WEBAUTHN_ORIGINS (preview, autre domaine), les passkeys sont désactivées proprement : boutons masqués, message explicatif.
 */
export const DEFAULT_RP_NAME = "NuitSignal";
/** Nombre maximal de passkeys par compte. */
export const MAX_PASSKEYS = 10;
/** Durée de vie d'un défi WebAuthn (usage unique). */
export const CHALLENGE_MINUTES = 5;
/** Une passkey vérifiée il y a moins que ça sert de preuve aux actions qui exigent le second facteur à chaque fois. */
export const PASSKEY_PROOF_MINUTES = 2;
/** Limites par heure et par IP : génération des défis, puis vérifications de connexion sans mot de passe. */
export const PASSKEY_OPTIONS_PER_HOUR_IP = 120;
export const PASSKEY_LOGIN_PER_HOUR_IP = 60;
export const PASSKEY_NAME_MAX = 60;
export const PASSKEYS_OFF = "Les passkeys ne sont pas disponibles sur cette adresse. Utilisez l'adresse officielle de NuitSignal, ou connectez-vous avec votre mot de passe.";

export type WebAuthnConfig = { rpId: string; rpName: string; origins: string[] };
type Env = Record<string, string | undefined>;

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const parseUrl = (raw: string | undefined): URL | null => { try { return raw?.trim() ? new URL(raw.trim()) : null; } catch { return null; } };
const appUrlOf = (env: Env): URL => parseUrl(env.APP_URL) ?? new URL("http://localhost:3000");

/** Un RP ID valide est un nom de domaine (pas une adresse IP, pas de port ni de chemin). */
export const isValidRpId = (v: string): boolean => DOMAIN.test(v) && !IPV4.test(v);

export function rpNameFromEnv(env: Env = process.env): string {
  const v = (env.WEBAUTHN_RP_NAME ?? "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return v || DEFAULT_RP_NAME;
}

/** WEBAUTHN_RP_ID, ou le nom d'hôte d'APP_URL. Une valeur invalide (adresse IP, port, schéma) revient au défaut : jamais vide. */
export function rpIdFromEnv(env: Env = process.env): string {
  const own = (env.WEBAUTHN_RP_ID ?? "").trim().toLowerCase();
  if (own && isValidRpId(own)) return own;
  return appUrlOf(env).hostname.toLowerCase();
}

/** WEBAUTHN_ORIGINS (liste séparée par des virgules, normalisée, sans doublon), ou l'origine d'APP_URL. */
export function originsFromEnv(env: Env = process.env): string[] {
  const list = (env.WEBAUTHN_ORIGINS ?? "").split(",").map((x) => parseUrl(x)).filter((u): u is URL => !!u && /^https?:$/.test(u.protocol)).map((u) => u.origin);
  const unique = [...new Set(list)];
  return unique.length ? unique : [appUrlOf(env).origin];
}

export const webauthnConfig = (env: Env = process.env): WebAuthnConfig => ({ rpId: rpIdFromEnv(env), rpName: rpNameFromEnv(env), origins: originsFromEnv(env) });

/** L'origine appartient au domaine de la partie de confiance (même hôte ou sous-domaine) et le navigateur la tient pour sûre (https, ou localhost). */
export function originFitsRp(origin: string, rpId: string): boolean {
  const u = parseUrl(origin);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (!(host === rpId || host.endsWith(`.${rpId}`))) return false;
  return u.protocol === "https:" || host === "localhost" || host.endsWith(".localhost");
}

/** Les passkeys sont utilisables depuis cette origine : listée dans WEBAUTHN_ORIGINS ET cohérente avec le RP ID. */
export function passkeysEnabledFor(origin: string | null, cfg: WebAuthnConfig = webauthnConfig()): boolean {
  if (!origin) return false;
  const u = parseUrl(origin);
  if (!u) return false;
  return cfg.origins.includes(u.origin) && originFitsRp(u.origin, cfg.rpId);
}

/** Origine de la requête, telle que la voit le navigateur (derrière le proxy : en-têtes `x-forwarded-*`). Sert à l'affichage ; la vérification WebAuthn contrôle l'origine signée par l'authentificateur. */
export function requestOrigin(h: Pick<Headers, "get">, env: Env = process.env): string | null {
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  const host = first(h.get("x-forwarded-host")) ?? first(h.get("host"));
  if (!host) return null;
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  const local = hostname === "localhost" || hostname.endsWith(".localhost") || IPV4.test(hostname);
  const proto = first(h.get("x-forwarded-proto")) ?? (local ? "http" : appUrlOf(env).protocol.replace(":", ""));
  return parseUrl(`${proto}://${host}`)?.origin ?? null;
}

/** Nom donné à une passkey : espaces réduits, 60 caractères au plus ; vide = nom par défaut. */
export function cleanPasskeyName(raw: string | null | undefined, fallback: string): string {
  const v = (raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, PASSKEY_NAME_MAX).trim();
  return v || fallback;
}

/**
 * Retirer une passkey est refusé quand elle est le dernier moyen de connexion sans mot de passe d'un compte qui n'a pas (ou plus) de mot de passe.
 * `hasPassword` : le compte a un autre moyen de se connecter que cette passkey : mot de passe utilisable, ou compte Google lié (US-010).
 */
export function canRemovePasskey(o: { hasPassword: boolean; passkeys: number }): { ok: true } | { ok: false; reason: string } {
  if (o.passkeys <= 1 && !o.hasPassword) return { ok: false, reason: "Cette passkey est votre dernier moyen de connexion : définissez d'abord un mot de passe, liez un compte Google ou ajoutez un autre moyen de connexion." };
  return { ok: true };
}
