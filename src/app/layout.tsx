import type { Metadata, Viewport } from "next";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { APP_COLOR, APPLE_ICON, MANIFEST_PATH } from "@/lib/pwa/manifest";
import "./od-layout.css";
import "./cockpit.css";
import "./app.css";

export const metadata: Metadata = {
  title: { default: "NuitSignal — votre agence de revenue management", template: "%s · NuitSignal" },
  description: "Une équipe d'agents IA surveille, explique et ajuste la stratégie de revenu de vos locations de courte durée. Vous gardez la décision.",
  icons: { icon: "/brand/icon.svg", apple: APPLE_ICON },
  applicationName: "NuitSignal",
  // iOS, application ajoutée à l'écran d'accueil : barre d'état noire, le contenu commence en dessous
  appleWebApp: { capable: true, title: "NuitSignal", statusBarStyle: "black" },
};
// viewportFit « cover » : sans lui, iOS annonce des zones de sécurité nulles (voir la fin de app.css)
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: APP_COLOR, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      {/* « use-credentials » : le navigateur envoie le mot de passe d'une Preview protégée en demandant le manifeste */}
      <head><link rel="manifest" href={MANIFEST_PATH} crossOrigin="use-credentials" /></head>
      <body>{children}<ServiceWorkerRegister /></body>
    </html>
  );
}
