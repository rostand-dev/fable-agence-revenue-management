/**
 * Politique de sécurité du contenu (CSP) à nonce (audit SEC-002).
 *
 * Le proxy (src/proxy.ts) tire un nonce neuf à chaque requête et pose la politique : Next.js la lit dans l'en-tête de la REQUÊTE et marque de ce nonce
 * ses propres scripts (hydratation, amorçage) ; le layout racine marque de même le script de l'écran de démarrage. Un script injecté dans une page n'a pas
 * ce nonce : le navigateur refuse de l'exécuter (c'est la défense en profondeur contre une faille XSS).
 *
 * - script-src : 'self' + nonce + 'strict-dynamic' (les scripts chargés par un script de confiance le sont aussi). Jamais 'unsafe-inline' ; 'unsafe-eval' seulement en développement (React).
 * - style-src garde 'unsafe-inline' : l'interface pose des attributs style partout (React) ; le risque d'un style injecté est bien moindre que celui d'un script.
 * - connect-src 'self' : le navigateur ne parle qu'au serveur de l'application (les appels PriceLabs, SuperHote et aux modèles partent du serveur).
 * - pas de form-action : la redirection vers Google part d'un lien, mais une restriction pourrait bloquer d'autres redirections de formulaires sans gain réel ici.
 *
 * CSP_MODE : `enforce` (défaut, la politique est appliquée), `report-only` (le navigateur signale les violations dans sa console sans rien bloquer),
 * `off` (aucune CSP à nonce ; la CSP de base de next.config.mjs reste). Valeur absente, vide ou inconnue : `enforce`.
 */
export type CspMode = "enforce" | "report-only" | "off";

export function cspMode(env: string | undefined = process.env.CSP_MODE): CspMode {
  const v = (env ?? "").trim().toLowerCase();
  return v === "report-only" || v === "off" ? v : "enforce";
}

/** Nom de l'en-tête (requête et réponse) selon le mode ; null quand la CSP à nonce est coupée. */
export function cspHeaderName(mode: CspMode): "Content-Security-Policy" | "Content-Security-Policy-Report-Only" | null {
  return mode === "off" ? null : mode === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}

/** Nonce de 128 bits tiré à chaque requête, en base64. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function buildCsp(nonce: string, dev: boolean = process.env.NODE_ENV !== "production"): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; ");
}
