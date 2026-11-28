# Application installable (PWA)

NuitSignal s'ajoute à l'écran d'accueil d'un téléphone et s'ouvre en plein écran, sur le portefeuille. Il n'y a **pas** de mode hors ligne : une décision doit reposer sur des données à jour. Aucune migration, aucune variable d'environnement.

## Pièces

| Pièce | Fichier |
|---|---|
| Manifeste (`/manifest.webmanifest`) | `src/lib/pwa/manifest.ts`, route `src/app/manifest.webmanifest/route.ts` |
| Lien du manifeste, métadonnées iOS, `viewport-fit=cover` | `src/app/layout.tsx` |
| Icônes | `public/icons/`, générées par `npm run icons:pwa` depuis `public/brand/icon.svg` |
| Service worker | `public/sw.js`, enregistré par `src/components/ServiceWorkerRegister.tsx` (application construite seulement) |
| « Ajouter à l'écran d'accueil » (feuille « Plus ») | `src/components/InstallHelp.tsx`, `src/lib/pwa/install-help.ts` |
| Tests | `e2e/pwa.spec.ts`, `src/lib/pwa/*.test.ts` |

## Session

L'application s'ouvre sur le portefeuille. Si la session a expiré, un appareil « Rester connecté » y revient directement ; sinon la connexion mène aux Opportunités, comme sur le site. Sur iPhone, l'application ajoutée à l'écran d'accueil ne partage pas les cookies de Safari : une première connexion est à prévoir.

## Manifeste et Preview protégée

Le manifeste est servi par une route, et non par `app/manifest.ts` : Next ajouterait son propre lien, sans `crossorigin="use-credentials"`, avant le nôtre. Le navigateur lit le premier lien, et la Preview protégée par mot de passe répondrait 401. Aucun chemin n'est public pour autant : seul `/api/health` l'est (`src/lib/preview-auth.ts`).

## Service worker

- Il ne prend en charge que l'ouverture d'une page (navigation en GET), toujours par le réseau. Sans réseau (ou serveur injoignable), il répond par la page « Vous êtes hors ligne », écrite dans `sw.js`.
- Le préchargement de navigation reste coupé : avec lui, Chrome affiche la réponse 401 de la Preview protégée au lieu de demander les identifiants.
- Il ne met **rien** en cache. N'y ajoutez pas de cache de pages ni d'API.
- Les tests E2E le bloquent, sauf `e2e/pwa.spec.ts`.

### Remplacer

Modifier `public/sw.js` et déployer. Le navigateur recherche une nouvelle version à chaque ouverture d'une page (`updateViaCache: "none"`, en-tête `Cache-Control: no-store`) ; elle prend la main dès son installation (`skipWaiting`, `clients.claim`) et supprime tout cache laissé par une version précédente.

### Retirer

1. Copier `scripts/sw-retrait.js` à la place de `public/sw.js`.
2. Passer `ENABLED` à `false` dans `src/components/ServiceWorkerRegister.tsx`.
3. Dans la même PR, retirer les tests qui exigent la page hors ligne, sinon la CI échoue : le bloc « service worker (public/sw.js) » de `src/lib/pwa/service-worker.test.ts` et le bloc « Hors ligne » de `e2e/pwa.spec.ts`. Le test du retrait reste.
4. Déployer, et **continuer de servir `/sw.js`** : un appareil resté longtemps fermé doit pouvoir recevoir le retrait. Supprimer le fichier trop tôt laisserait l'ancien en place.
