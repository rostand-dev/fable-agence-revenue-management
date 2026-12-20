import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { SplashScreen } from "@/components/SplashScreen";
import { Toaster } from "@/components/Toaster";
import { APP_COLOR, APPLE_ICON, MANIFEST_PATH } from "@/lib/pwa/manifest";
import { SPLASH_BOOT_SCRIPT, SPLASH_IMAGES } from "@/lib/pwa/splash";
import "./od-layout.css";
import "./cockpit.css";
import "./app.css";

export const metadata: Metadata = {
  title: { default: "NuitSignal — votre agence de revenue management", template: "%s · NuitSignal" },
  description: "Une équipe d'agents IA surveille, explique et ajuste la stratégie de revenu de vos locations de courte durée. Vous gardez la décision.",
  icons: { icon: "/brand/icon.svg", apple: APPLE_ICON },
  applicationName: "NuitSignal",
  // iOS, application ajoutée à l'écran d'accueil : barre d'état noire, le contenu commence en dessous
  // startupImage : temps 1 de l'écran de démarrage sur iPhone et iPad (src/lib/pwa/splash.ts)
  appleWebApp: { capable: true, title: "NuitSignal", statusBarStyle: "black", startupImage: SPLASH_IMAGES.map(({ url, media }) => ({ url, media })) },
  // Next n'écrit que « mobile-web-app-capable » ; sans la balise d'Apple, iOS ignore les images de démarrage
  other: { "apple-mobile-web-app-capable": "yes" },
};
// viewportFit « cover » : sans lui, iOS annonce des zones de sécurité nulles (voir la fin de app.css)
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: APP_COLOR, viewportFit: "cover" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // nonce de la requête (posé par src/proxy.ts) : sans lui, la CSP refuse le script de l'écran de démarrage
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    // suppressHydrationWarning : SPLASH_BOOT_SCRIPT pose un attribut et une variable CSS sur <html> avant l'hydratation
    <html lang="fr" suppressHydrationWarning>
      {/* « use-credentials » : le navigateur envoie le mot de passe d'une Preview protégée en demandant le manifeste */}
      <head>
        <link rel="manifest" href={MANIFEST_PATH} crossOrigin="use-credentials" />
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: SPLASH_BOOT_SCRIPT }} />
      </head>
      {/* les notifications sont ici : elles survivent au passage d'un groupe d'écrans à l'autre */}
      <body><SplashScreen />{children}<Toaster /><ServiceWorkerRegister /></body>
    </html>
  );
}
