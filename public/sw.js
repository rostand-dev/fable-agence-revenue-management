/*
 * Service worker de NuitSignal (voir docs/pwa.md). Une seule mission : quand le réseau manque à l'ouverture d'une page, dire « Vous êtes hors ligne ».
 * - Aucune mise en cache : ni page, ni réponse d'API, ni fichier. Une décision doit reposer sur des données fraîches.
 *   La page hors ligne est écrite ci-dessous : rien n'a besoin d'être gardé sur l'appareil.
 * - Seule l'ouverture d'une page (navigation en GET) est prise en charge, toujours par le réseau. Le reste (API, actions serveur, fichiers)
 *   part comme si ce fichier n'existait pas.
 * - Remplacement : une nouvelle version prend la main dès son installation. Retrait : copier scripts/sw-retrait.js à la place de ce fichier.
 */
const OFFLINE_PAGE = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#04050a">
<title>Vous êtes hors ligne · NuitSignal</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html { background: #04050a; color: #eef1fb; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; -webkit-text-size-adjust: 100%; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; align-items: center; justify-content: center; text-align: center;
    padding: calc(24px + env(safe-area-inset-top, 0px)) calc(24px + env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) calc(24px + env(safe-area-inset-left, 0px)); }
  main { max-width: 360px; }
  p.brand { margin: 0 0 20px; font-size: 14px; font-weight: 700; letter-spacing: .08em; color: #a78bfa; }
  h1 { margin: 0 0 10px; font-size: 22px; line-height: 1.3; }
  p { margin: 0 0 24px; font-size: 15px; line-height: 1.55; color: #b4bcd4; }
  a { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 28px; border-radius: 12px; background: #2563eb; color: #fff; font-size: 15px; font-weight: 600; text-decoration: none; }
  a:focus-visible { outline: 2px solid #93c5fd; outline-offset: 3px; }
</style>
</head>
<body>
<main>
  <p class="brand">NuitSignal</p>
  <h1>Vous êtes hors ligne</h1>
  <p>NuitSignal a besoin du réseau : une décision doit reposer sur des données à jour. Vérifiez votre connexion, puis réessayez. Si elle fonctionne, le service est momentanément injoignable.</p>
  <a href="">Réessayer</a>
</main>
</body>
</html>`;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  // rien n'est mis en cache par cette version : tout cache laissé sur cette adresse par une autre est supprimé
  for (const key of await caches.keys()) await caches.delete(key);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  // le réseau, toujours ; une réponse du serveur, même en erreur, est transmise telle quelle
  // Pas de préchargement de navigation (navigationPreload) : essayé dans Chrome, une réponse 401 préchargée s'affiche sans ouvrir
  // la fenêtre d'identifiants, et une Preview protégée par mot de passe devient inaccessible.
  event.respondWith(fetch(request).catch(() => new Response(OFFLINE_PAGE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })));
});
