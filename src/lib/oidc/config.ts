/**
 * Connexion Google (OIDC, US-010) : configuration lue dans l'environnement. Fonctions pures, sans accès base ni cookies.
 *
 * - OIDC_GOOGLE_ENABLED : « true » active le bouton « Continuer avec Google » (défaut false : masqué, routes refusées).
 * - OIDC_GOOGLE_CLIENT_ID / OIDC_GOOGLE_CLIENT_SECRET : identifiants du client OAuth créé dans la console Google Cloud (type « Application Web »).
 *   Coolify refuse les valeurs vides : la valeur « non-configure » (ou vide) équivaut à « absent » ; sans les deux, Google reste masqué même si ENABLED vaut true.
 * - OIDC_GOOGLE_ISSUER : émetteur (défaut https://accounts.google.com) ; ne se change qu'en test (faux fournisseur local, scripts/fake-oidc-server.ts).
 * - URI de redirection à déclarer chez Google : `<APP_URL>/api/auth/google/callback`, pour la production et le staging seulement (les previews n'ont pas d'adresse déclarée : Google y est indisponible).
 * - OIDC_GOOGLE_ORIGIN : facultative, réservée aux tests (CI) : adresse publique à la place d'APP_URL pour l'URI de redirection. Ne jamais la déclarer en production ni sur Coolify (valeur vide refusée).
 * Google n'est proposé que depuis l'adresse d'APP_URL : une autre adresse (preview, IP) verrait Google refuser l'URI de redirection.
 */
export const DEFAULT_GOOGLE_ISSUER = "https://accounts.google.com";
/** Valeur par défaut des identifiants dans docker-compose.yml (Coolify refuse le vide) : traitée comme « absent ». */
export const NOT_CONFIGURED = "non-configure";
export const GOOGLE_PROVIDER = "google";
export const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";
/** Durée de vie du cookie `state`/`nonce`/`code_verifier` : le temps d'aller chez Google et de revenir. */
export const OIDC_STATE_MINUTES = 10;
/** Une confirmation d'identité chez Google (connexion ou « Confirmer avec Google ») ouvre les actions sensibles pendant ce délai. */
export const IDP_FRESH_MINUTES = 5;
/** Limites par heure et par IP. */
export const OIDC_START_PER_HOUR_IP = 60;
export const OIDC_CALLBACK_PER_HOUR_IP = 60;

type Env = Record<string, string | undefined>;
const clean = (v: string | undefined): string => (v ?? "").trim();
const parseUrl = (raw: string | undefined): URL | null => { try { return clean(raw) ? new URL(clean(raw)) : null; } catch { return null; } };

export type GoogleConfig = { issuer: string; clientId: string; clientSecret: string; redirectUri: string; appOrigin: string };

const given = (v: string | undefined): string | null => { const t = clean(v); return t && t.toLowerCase() !== NOT_CONFIGURED ? t : null; };

/** Émetteur : OIDC_GOOGLE_ISSUER (URL valide https, ou http sur la machine locale pour le faux fournisseur de test), sinon Google. */
export function issuerFromEnv(env: Env = process.env): string {
  const u = parseUrl(env.OIDC_GOOGLE_ISSUER);
  if (!u || !/^https?:$/.test(u.protocol)) return DEFAULT_GOOGLE_ISSUER;
  if (u.protocol === "http:" && !isLoopback(u.hostname)) return DEFAULT_GOOGLE_ISSUER;
  return u.toString().replace(/\/+$/, "");
}
export const isLoopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host.endsWith(".localhost");

/** Configuration complète, ou null : Google désactivé, ou identifiants absents. */
export function googleConfig(env: Env = process.env): GoogleConfig | null {
  if (clean(env.OIDC_GOOGLE_ENABLED).toLowerCase() !== "true") return null;
  const clientId = given(env.OIDC_GOOGLE_CLIENT_ID), clientSecret = given(env.OIDC_GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  // OIDC_GOOGLE_ORIGIN (tests) n'est reconnue que sur une machine locale : sur une autre adresse, elle est ignorée et APP_URL s'applique
  const override = parseUrl(env.OIDC_GOOGLE_ORIGIN);
  const app = (override && isLoopback(override.hostname) ? override : null) ?? parseUrl(env.APP_URL) ?? new URL("http://localhost:3000");
  return { issuer: issuerFromEnv(env), clientId, clientSecret, redirectUri: `${app.origin}${GOOGLE_CALLBACK_PATH}`, appOrigin: app.origin };
}

/** Google est utilisable depuis cette origine : configuré ET même adresse qu'APP_URL (celle que Google connaît). */
export function googleEnabledFor(origin: string | null, env: Env = process.env): GoogleConfig | null {
  const cfg = googleConfig(env);
  if (!cfg || !origin) return null;
  return parseUrl(origin)?.origin === cfg.appOrigin ? cfg : null;
}

export const GOOGLE_OFF = "La connexion avec Google n'est pas disponible sur cette adresse. Utilisez l'adresse officielle de NuitSignal, ou connectez-vous avec votre mot de passe.";
/** Refus quand l'e-mail existe déjà : ne révèle rien de plus que « un compte existe », jamais s'il a un mot de passe, une passkey ou un autre lien. */
export const GOOGLE_EMAIL_TAKEN = "Un compte NuitSignal existe déjà avec cette adresse e-mail. Connectez-vous d'abord avec votre mot de passe, puis liez Google dans Paramètres › Compte & sécurité › Sécurité.";
export const GOOGLE_FAILED = "La connexion avec Google a échoué. Réessayez, ou connectez-vous avec votre mot de passe.";
export const GOOGLE_UNVERIFIED = "Google n'a pas confirmé cette adresse e-mail : elle doit être vérifiée chez Google avant de pouvoir créer un compte ou se connecter.";
export const GOOGLE_ALREADY_LINKED = "Ce compte Google est déjà lié à un autre compte NuitSignal.";

/** `mode` du flux : connexion (ou inscription), liaison depuis un compte connecté, confirmation d'identité (actions sensibles), acceptation d'une invitation à rejoindre un espace (US-010, PR 4). */
export type OidcMode = "login" | "link" | "reauth" | "invitation";
export const isOidcMode = (v: unknown): v is OidcMode => v === "login" || v === "link" || v === "reauth" || v === "invitation";

/** `invitation` : jeton d'invitation (mode « invitation » seulement), rangé dans le cookie chiffré ; jamais dans l'adresse d'aller ni de retour. */
export type OidcState = { invitation?: string; id: string; state: string; nonce: string; codeVerifier: string; mode: OidcMode; next: string; remember: boolean; userId?: string; cancelDeletion?: boolean; exp: number };

/** Jeton d'ouverture de session : mêmes règles d'e-mail que le reste de l'application (minuscules, espaces retirés). */
export const normalizeEmail = (e: string): string => e.trim().toLowerCase();

export const isIdpFresh = (verifiedAt: Date | null | undefined, now: number = Date.now()): boolean =>
  !!verifiedAt && now - verifiedAt.getTime() < IDP_FRESH_MINUTES * 60_000;

/** Jour au format ISO (AAAA-MM-JJ) à l'heure de Paris, pour l'adresse de retour. */
export const isoParisDay = (d: Date): string => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
/** Date lue dans une adresse : acceptée seulement au format ISO strict et existante, puis reformatée en français ; sinon undefined (jamais le texte brut). */
export function frenchDayFromIso(raw: string | undefined): string | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const d = new Date(`${raw}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return undefined;
  return d.toLocaleDateString("fr-FR", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
}

/** Messages affichés après le retour de Google (paramètre `google` de /connexion et de la page Sécurité). Clés inconnues : aucun message. */
export const GOOGLE_MESSAGES: Record<string, { tone: "error" | "ok"; text: string }> = {
  echec: { tone: "error", text: GOOGLE_FAILED },
  annule: { tone: "error", text: "La connexion avec Google a été annulée. Vous pouvez réessayer ou vous connecter avec votre mot de passe." },
  indisponible: { tone: "error", text: GOOGLE_OFF },
  "trop-de-tentatives": { tone: "error", text: "Trop de tentatives. Réessayez dans une heure." },
  "non-verifie": { tone: "error", text: GOOGLE_UNVERIFIED },
  "email-existant": { tone: "error", text: GOOGLE_EMAIL_TAKEN },
  "suppression-due": { tone: "error", text: "Compte en cours de suppression définitive" },
  "deja-lie": { tone: "error", text: GOOGLE_ALREADY_LINKED },
  "autre-google": { tone: "error", text: "Un autre compte Google est déjà lié : déliez-le d'abord." },
  "autre-compte": { tone: "error", text: "Ce n'est pas le compte Google lié à votre espace. Choisissez le compte lié, ou déliez-le puis liez le bon." },
  "autre-adresse": { tone: "error", text: "Ce compte Google n'a pas l'adresse e-mail de l'invitation. Choisissez le compte Google de l'adresse invitée, ou créez votre compte avec un mot de passe." },
  demo: { tone: "error", text: "Le compte de démonstration ne peut pas être lié à Google : il est partagé et ses données sont fictives." },
  lie: { tone: "ok", text: "Votre compte Google est lié. Vous pouvez désormais vous connecter avec « Continuer avec Google »." },
  confirme: { tone: "ok", text: "Identité confirmée avec Google. Vous pouvez poursuivre l'action sensible." },
};
