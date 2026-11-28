/**
 * Manifeste de l'application installable (PWA), servi par la route `/manifest.webmanifest`.
 * Il n'est pas écrit en `app/manifest.ts` : Next ajouterait alors son propre lien, sans `crossorigin="use-credentials"`, et une Preview
 * protégée par mot de passe refuserait le fichier. Le seul lien est posé par la mise en page racine (src/app/layout.tsx).
 */
import type { MetadataRoute } from "next";

/** Couleur de fond de l'application : barre du système (theme_color) et écran de lancement (background_color). */
export const APP_COLOR = "#04050a";
/** Écran d'ouverture de l'application installée. */
export const START_URL = "/portefeuille";
export const MANIFEST_PATH = "/manifest.webmanifest";
export const APPLE_ICON = "/icons/apple-touch-icon.png";

export const WEB_MANIFEST: MetadataRoute.Manifest = {
  // identité stable : changer l'écran d'ouverture ne crée pas une seconde application
  id: "/",
  name: "NuitSignal",
  short_name: "NuitSignal",
  description: "Votre agence de revenue management : voir ce qui est à décider, puis décider.",
  lang: "fr",
  start_url: START_URL,
  scope: "/",
  display: "standalone",
  theme_color: APP_COLOR,
  background_color: APP_COLOR,
  // fichiers générés depuis public/brand/icon.svg par `npm run icons:pwa`
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};
