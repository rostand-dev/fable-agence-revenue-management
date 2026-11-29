import { SPLASH_SYMBOL_WIDTH } from "@/lib/pwa/splash";

/**
 * Temps 2 de l'écran de démarrage (src/lib/pwa/splash.ts). Rendu par le serveur pour être là dès le premier affichage ; le script d'en-tête
 * décide de l'afficher, la feuille de style le retire (« .splash » dans app.css), même si les scripts de l'application ne se chargent pas.
 * Décoratif : ignoré par les lecteurs d'écran, la page reste dessous.
 */
export function SplashScreen() {
  return (
    <div className="splash" aria-hidden="true">
      <div className="splash-sky" />
      {/* mêmes tracés que public/brand/icon.svg (images du temps 1) */}
      <svg className="splash-symbol" width={SPLASH_SYMBOL_WIDTH} height={(SPLASH_SYMBOL_WIDTH * 64) / 72} viewBox="0 0 72 64">
        <defs>
          <linearGradient id="splash-blue" x1="7" y1="4" x2="28" y2="59" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#60A5FA" /><stop offset="1" stopColor="#2563EB" /></linearGradient>
          <linearGradient id="splash-violet" x1="64" y1="2" x2="27" y2="60" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#C4B5FD" /><stop offset=".55" stopColor="#A78BFA" /><stop offset="1" stopColor="#7C3AED" /></linearGradient>
        </defs>
        <path fill="url(#splash-blue)" d="M7 9C7 5 11 4 15 7L28 17C20 27 19 39 27 49V59C15 58 7 52 7 43Z" />
        <path fill="url(#splash-violet)" d="M49 2C60 5 64 14 64 23V56C64 59 62 60 59 58L39 43C30 36 27 27 30 19L49 36Z" />
      </svg>
      <div className="splash-name">NuitSignal</div>
      <div className="splash-tagline">Votre agence de revenue management</div>
    </div>
  );
}
