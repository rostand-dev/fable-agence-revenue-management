"use client";
import { useEffect } from "react";

/** Passer à `false` pour ne plus enregistrer le service worker (retrait complet : docs/pwa.md). */
const ENABLED = true;

/** Enregistre le service worker (public/sw.js : page « hors ligne », aucun cache), sur l'application construite seulement. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    // NODE_ENV : posée par Next, jamais à la main (« production » après `next build`, « development » avec `next dev`)
    if (!ENABLED || process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    // updateViaCache « none » : la recherche d'une nouvelle version ignore le cache du navigateur. Un échec est sans effet sur l'application.
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  }, []);
  return null;
}
