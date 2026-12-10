/**
 * Configuration commune du test de charge (US-124) : profils de données, environnement local, garde-fous.
 * Rien ici ne parle à la production, au staging, à la Preview ni à une API externe : base locale dédiée, faux serveurs PriceLabs et LLM du dépôt.
 */

/** Un profil de données : `tenants` espaces propriétaires (chacun avec son compte), `logements` logements par espace. */
export type Profil = { nom: string; tenants: number; logements: number; description: string };

export const PROFILS: Record<string, Profil> = {
  pilote: { nom: "pilote", tenants: 1, logements: 2, description: "Portefeuille pilote : 1 propriétaire, 2 logements." },
  cent: { nom: "cent", tenants: 10, logements: 10, description: "100 logements répartis : 10 propriétaires × 10 logements." },
  "cent-mono": { nom: "cent-mono", tenants: 1, logements: 100, description: "100 logements chez un seul propriétaire : pire cas de /portefeuille (toutes les réservations en mémoire)." },
};

/** Mot de passe commun des comptes synthétiques (aucune valeur réelle : la base est jetable et locale). */
export const CHARGE_PASSWORD = process.env.CHARGE_PASSWORD?.trim() || "charge-passw0rd-0123";
export const chargeEmail = (n: number) => `charge-${String(n).padStart(3, "0")}@charge.example.test`;

/** Ports du banc : l'application de charge, le faux PriceLabs (derrière le compteur d'appels) et le faux LLM. Distincts de ceux des tests E2E (3000, 4010, 4011). */
export const PORTS = { app: Number(process.env.CHARGE_APP_PORT) || 3100, pricelabs: Number(process.env.CHARGE_PL_PORT) || 4110, pricelabsAmont: Number(process.env.CHARGE_PL_UPSTREAM_PORT) || 4112, llm: Number(process.env.CHARGE_LLM_PORT) || 4111 };

/** Hôtes locaux acceptés (forme renvoyée par `new URL().hostname`). */
const HOTES_LOCAUX = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Adresse de la base de charge. Garde-fous : machine locale uniquement, et un nom de base qui contient « charge » (jamais la base de démo, de test ou de production) :
 * le seed fait `drop schema public cascade`.
 * Aucune chaîne de requête ni fragment n'est admis : `?host=`, `?hostaddr=`, `?dbname=` (et tout autre paramètre) sont lus par pg-connection-string
 * et écrasent l'hôte ou la base de l'URL, ce qui contournerait le contrôle. Un seul hôte (pas de liste séparée par des virgules).
 * Sans CHARGE_DATABASE_URL, la valeur par défaut est la base locale de développement `nuitsignal_charge`.
 */
export function chargeDatabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const url = (env.CHARGE_DATABASE_URL ?? "").trim() || "postgresql://postgres:postgres@localhost:5432/nuitsignal_charge";
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("CHARGE_DATABASE_URL illisible."); }
  if (!["postgresql:", "postgres:"].includes(u.protocol)) throw new Error("Refus : CHARGE_DATABASE_URL doit commencer par postgresql://.");
  if (u.search || u.hash || url.includes("?") || url.includes("#")) throw new Error("Refus : CHARGE_DATABASE_URL ne doit comporter aucun paramètre (« ?host=… » écraserait l'hôte contrôlé). Utilisez postgresql://utilisateur:motdepasse@localhost:5432/nuitsignal_charge.");
  if (!HOTES_LOCAUX.includes(u.hostname)) throw new Error(`Refus : la base de charge doit être locale (hôte « ${u.hostname} »).`);
  const base = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!/charge/i.test(base)) throw new Error(`Refus : le nom de la base de charge doit contenir « charge » (reçu « ${base} »). La base de démo ou de test n'est jamais utilisée.`);
  return url;
}

/** Variables d'environnement de l'application et des scripts du banc : base de charge, faux serveurs, aucune clé réelle, tâches de fond lisibles. */
export function chargeEnv(): Record<string, string> {
  return {
    DATABASE_URL: chargeDatabaseUrl(),
    // valeur factice propre au banc : chiffre les clés (fausses) PriceLabs et LLM de la base de charge
    APP_SECRET: process.env.APP_SECRET?.trim() || "charge-secret-0123456789abcdef",
    APP_URL: `http://127.0.0.1:${PORTS.app}`,
    // faux serveurs locaux : PriceLabs (derrière le compteur d'appels) et modèle de langage ; l'application les refuse s'ils ne sont pas locaux
    PRICELABS_API_BASE: `http://127.0.0.1:${PORTS.pricelabs}/v1`,
    ANTHROPIC_API_BASE: `http://127.0.0.1:${PORTS.llm}`,
    OPENAI_API_BASE: `http://127.0.0.1:${PORTS.llm}`,
    MISTRAL_API_BASE: `http://127.0.0.1:${PORTS.llm}/mistral`,
    AGNES_API_BASE: `http://127.0.0.1:${PORTS.llm}/agnes`,
    ONEMINAI_API_BASE: `http://127.0.0.1:${PORTS.llm}/1min`,
    // jamais d'appel Internet du registre de modèles
    LLM_SYNC_INTERVAL_HOURS: "0",
    SIGNUP_EMAIL_CONFIRMATION: "false",
    // pas de compte de démo dans la base de charge
    DEMO_ACCOUNT_ENABLED: "false",
    // la session ne doit pas expirer pendant un passage long
    SESSION_IDLE_MINUTES: process.env.SESSION_IDLE_MINUTES?.trim() || "120",
    NODE_ENV: "production",
    // rien ne sort de la machine : pas de clé Resend ni d'expéditeur (emailConfigured() lit les deux : vides = e-mails non envoyés, seulement journalisés)
    RESEND_API_KEY: "",
    EMAIL_FROM: "",
    EMAIL_REPLY_TO: "",
    // SuperHote : API vers une adresse locale inexistante (aucune connexion SuperHote n'est créée par le seed) ; pas d'adresse de webhook publique
    SUPERHOTE_API_BASE: `http://127.0.0.1:${PORTS.llm}/superhote-absent`,
    SUPERHOTE_WEBHOOK_BASE_URL: "",
    DEMO_URL: "",
    DEMO_SIGNUP_URL: "",
  };
}

/** Clé factice du faux serveur PriceLabs : `fake-nominal-<suffixe>` (suffixe unique par logement ou partagé, voir le seed). */
export const fakeKey = (suffix: string) => `fake-nominal-${suffix}`;
