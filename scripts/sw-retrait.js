/*
 * Retrait du service worker de NuitSignal (procédure : docs/pwa.md). À copier à la place de public/sw.js : les navigateurs qui avaient
 * installé l'ancien le remplacent par celui-ci à leur prochaine ouverture d'une page ; il vide les caches puis se désinscrit.
 */
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) await caches.delete(key);
  await self.registration.unregister();
})()));
