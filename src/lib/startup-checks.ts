/**
 * Contrôles de configuration au démarrage (audit sécurité SEC-004). Fonction pure : testée telle quelle ; `instrumentation-node.ts` l'appelle une fois.
 *
 * Bloquants (en production seulement) : APP_SECRET absent, de moins de 16 caractères ou égal à une valeur publique du dépôt (repli de docker-compose.yml, valeurs d'exemple).
 * Avec une telle valeur, les clés API enregistrées et les empreintes des codes de secours seraient calculables par n'importe qui. STARTUP_CHECKS=warn les rétrograde en
 * avertissements (échappatoire à utiliser le temps de régulariser, jamais durablement).
 * Avertissements : APP_SECRET de moins de 32 caractères, APP_URL absente ou en http (le cookie de session n'est alors pas « Secure »), mot de passe de base de données public.
 */
export type StartupProblem = { level: "error" | "warning"; message: string };

/** Valeurs d'APP_SECRET qui figurent dans le dépôt (docker-compose.yml, .env.example, documentation) : publiques, donc jamais acceptables en production. */
export const PUBLIC_SECRETS = ["secret_local_a_remplacer_0123456789", "nuitsignal-dev", "changeme", "change-me", "secret", "password"];
const PUBLIC_DB_PASSWORDS = ["nuitsignal_local", "password", "postgres"];

export function startupProblems(env: Record<string, string | undefined> = process.env): StartupProblem[] {
  if (env.NODE_ENV !== "production") return [];
  const out: StartupProblem[] = [];
  const secret = (env.APP_SECRET ?? "").trim();
  if (!secret) out.push({ level: "error", message: "APP_SECRET est absent : les clés API ne peuvent pas être chiffrées. Définissez-le (Coolify le génère : SERVICE_PASSWORD_64_APPSECRET)." });
  else if (secret.length < 16) out.push({ level: "error", message: "APP_SECRET fait moins de 16 caractères : trop court pour chiffrer les clés API." });
  else if (PUBLIC_SECRETS.includes(secret)) out.push({ level: "error", message: "APP_SECRET a la valeur publique du dépôt (repli de docker-compose.yml) : n'importe qui peut déchiffrer les clés API enregistrées. Générez une valeur secrète." });
  else if (secret.length < 32) out.push({ level: "warning", message: "APP_SECRET fait moins de 32 caractères : préférez une valeur aléatoire de 32 caractères ou plus." });
  const url = (env.APP_URL ?? "").trim();
  if (!url) out.push({ level: "warning", message: "APP_URL est absente : les liens des e-mails et les cookies sécurisés en dépendent." });
  else if (!url.startsWith("https://")) out.push({ level: "warning", message: "APP_URL n'est pas en https : le cookie de session n'est pas marqué Secure et HSTS est ignoré." });
  try {
    const pw = decodeURIComponent(new URL(env.DATABASE_URL ?? "").password);
    if (PUBLIC_DB_PASSWORDS.includes(pw)) out.push({ level: "warning", message: "Le mot de passe de la base de données est une valeur publique (docker-compose.yml, exemples) : changez-le." });
  } catch { /* DATABASE_URL absente ou illisible : traité ailleurs */ }
  return out;
}

/** Erreurs bloquantes, sauf STARTUP_CHECKS=warn (alors tout est un avertissement). */
export function blockingProblems(problems: StartupProblem[], env: Record<string, string | undefined> = process.env): StartupProblem[] {
  return (env.STARTUP_CHECKS ?? "").trim().toLowerCase() === "warn" ? [] : problems.filter((p) => p.level === "error");
}
