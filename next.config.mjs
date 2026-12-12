/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  experimental: { serverActions: { bodySizeLimit: "1mb" } },
  // les anciens Réglages sont devenus les Paramètres (308) ; le navigateur conserve l'ancre, que la page d'accueil des Paramètres suit
  async redirects() {
    return [{ source: "/reglages", destination: "/parametres", permanent: true }];
  },
  // en-têtes ; pages de récupération de compte : le jeton est dans l'URL, donc ni cache, ni Referer, ni indexation
  async headers() {
    const secure = [
      { key: "Cache-Control", value: "no-store, max-age=0" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
    ];
    // en-têtes de toutes les pages et routes (audit SEC-002). La CSP appliquée ici ne porte que sur le cadrage, la base et les objets : les scripts en ligne de Next
    // (hydratation, amorçage de l'écran d'accueil) demanderaient un nonce par requête avant de pouvoir restreindre script-src sans tout casser.
    // HSTS sans includeSubDomains : le domaine de l'application partage son parent avec d'autres sites ; un navigateur ignore HSTS reçu en HTTP (développement).
    const globalHeaders = [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
      { key: "Strict-Transport-Security", value: "max-age=31536000" },
    ];
    return [
      { source: "/:path*", headers: globalHeaders },
      // service worker : jamais gardé par le navigateur ni par un intermédiaire, pour qu'une nouvelle version (ou son retrait) soit prise au prochain chargement
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
      // portraits de l'équipe : dossier versionné, donc gardés un an par le navigateur
      { source: "/avatars/v2/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/reinitialisation/:path*", headers: secure },
      { source: "/confirmation/:path*", headers: secure },
      { source: "/mot-de-passe-oublie", headers: secure },
    ];
  },
};
export default nextConfig;
