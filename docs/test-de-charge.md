# Test de charge : portefeuille pilote puis 100 logements (US-124)

Ce document décrit le banc de charge du dépôt (`scripts/charge/`), la méthode, les seuils de réussite, les résultats bruts mesurés, les goulots trouvés, les corrections faites et la dette restante.
**Aucune charge n'est jamais envoyée à la production, au staging, à la Preview ni à une API externe** : application locale, base locale dédiée, faux serveurs PriceLabs et LLM du dépôt.

## Résumé

| Question | Réponse |
|---|---|
| Portefeuille pilote (1 propriétaire, 2 logements), 10 et 25 utilisateurs simultanés | Tous les seuils tenus (p95 global 50 à 59 ms). |
| 10 propriétaires × 10 logements, jusqu'à 50 utilisateurs simultanés | Tous les seuils tenus après correction (p95 global 86 ms à 50 utilisateurs). |
| 1 propriétaire × 100 logements (pire cas) | **Avant correction** : seuils seuils tenus à 10 et 25 utilisateurs (p95 global 640 ms à 25), non tenus à 50 (p95 global 3,7 s). **Après correction** : tenus à 10 et 25 ; à 50 utilisateurs un seul parcours dépasse (API v1 qualité, p95 542 ms pour 500 ms) et les pages sont à 0,8 à 1,4 s de p95. |
| 0 % d'erreurs 5xx | Tenu sur toutes les mesures (0 réponse 5xx, 0 erreur réseau). |
| Revue quotidienne de 100 logements dans la fenêtre | Tenue : 443 s (7 min 23) avec le quota PriceLabs respecté, pour une fenêtre de 15 min (un cycle du planificateur). |
| Quota PriceLabs de 60 appels par minute | **Le code ne le limitait pas** (77 appels par minute sur une clé, 25 logements sur 100 en échec 429). Corrigé : plafond de 50 appels par minute et par clé (`PRICELABS_MAX_CALLS_PER_MINUTE`), 51 appels au maximum dans une minute glissante, 0 échec. |

## Matériel et logiciels

Machine de test : 4 vCPU, 15 Go de mémoire, PostgreSQL 16 local (réglages par défaut : `shared_buffers` 128 Mo, `max_connections` 100), Node.js 22, Next.js 16 en **mode production** (`npm run build` puis `next start`, un seul processus Node), pool de connexions de l'application limité à 10. Le VPS de production a aussi 4 vCPU et 16 Go : les ordres de grandeur sont comparables, mais voir « Ce que ce test ne prouve pas ».
Le client de charge, les faux serveurs et PostgreSQL tournent sur la même machine que l'application : ils lui prennent du processeur (la machine n'a jamais dépassé 42 % d'usage global pendant les mesures, l'application seule saturant son cœur).

## Outil : client de charge maison (Node, sans dépendance)

Le choix : un script TypeScript (`scripts/charge/run.ts`) qui n'ajoute **aucune dépendance** (ni autocannon ni k6).
- k6 n'est pas installable par npm (binaire Go séparé) et n'est pas disponible sur la machine ; autocannon (npm) l'est, mais il joue des boucles fermées sans temps de réflexion sur une adresse à la fois.
- Le besoin est un **parcours d'utilisateurs réels** : connexion par le formulaire (action serveur Next.js, comme un navigateur sans JavaScript), cookie de session par utilisateur, mélange pondéré de pages et d'API, temps de réflexion de 3 à 8 s entre deux requêtes, sonde de santé externe en parallèle (2 par seconde), échantillonnage du CPU et de la mémoire de Node et de PostgreSQL (`/proc`), compteur d'appels PriceLabs. Avec autocannon, tout ce contexte aurait demandé le même code autour. Le script reste court (≈ 350 lignes) et ne coûte rien.
- Mode saturation (sans réflexion) : `--pause 0-0`.

## Profils de données (`npm run charge:seed`)

Base dédiée `nuitsignal_charge` (le nom **doit contenir « charge »** et l'hôte être local, sinon le script refuse ; elle est entièrement réinitialisée à chaque lancement). « Propriétaire » = espace (tenant) avec son compte de connexion, comme dans l'application.

| Profil | Propriétaires × logements | Réservations | Dossiers | Événements d'audit |
|---|---|---:|---:|---:|
| `pilote` | 1 × 2 | 267 | 5 | 241 |
| `cent` | 10 × 10 | 13 486 | 257 | 12 010 |
| `cent-mono` | 1 × 100 (pire cas de `/portefeuille` : toutes les réservations de l'espace) | 13 439 | 257 | 12 001 |

Chaque logement est non-démo, rattaché à une clé PriceLabs factice (une clé par propriétaire, partagée par ses logements, comme un compte PriceLabs réel) ; 2 ans de réservations (730 jours, modèles du moteur `buildDemo` + complément synthétique, avec leurs nuits), grille PriceLabs J+0 à J+90 et marché, majorations de canal, clé LLM factice, 120 événements d'audit par logement, dossiers d'opportunité produits par la vraie revue du moteur (`runDailyReview`). Profil libre : `--proprietaires N --logements M`. Les mêmes données sont reproduites à l'identique (générateur pseudo-aléatoire déterministe) ; seuls les identifiants changent.

## Commandes pour rejouer

```bash
export CHARGE_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/nuitsignal_charge   # base dédiée, nom contenant « charge »
npm run build                                   # le banc lance `next start` : un build est nécessaire
npm run charge:fumee                            # fumée : profil pilote, 8 utilisateurs, ≈ 35 s au total ; sortie ≠ 0 si un seuil n'est pas tenu
npm run charge:seed -- --profil cent-mono       # (re)crée les données ; profils pilote, cent, cent-mono
npm run charge:run -- --profil cent-mono --vus 10,25,50 --duree 60          # parcours utilisateurs (le seed est relancé sauf --sans-seed)
npm run charge:run -- --profil cent-mono --mode fond --quota 60             # revue quotidienne planifiée de 100 logements, quota PriceLabs simulé à 60/min/clé
npm run charge:run -- --profil cent-mono --mode fond --quota 60 --charge-pendant-fond 10   # idem avec 10 utilisateurs en même temps
```
Options : `--pause 3000-8000` (ms de réflexion ; `0-0` = saturation), `--sans-seed`, `--etiquette texte`. `CHARGE_APP_NODE_OPTIONS="--cpu-prof --cpu-prof-dir=/tmp/prof"` profile le processus de l'application (diagnostic). Ports du banc : application 3100, faux PriceLabs compté 4110 (amont 4112), faux LLM 4111 (variables `CHARGE_*`, voir `scripts/charge/config.ts`) : distincts de ceux des tests E2E. Résultats bruts : `charge-results/*.json` (ignoré par git). Le test n'est **pas** dans la CI (trop long).

Le mode fond démarre le **vrai planificateur** de l'application (premier passage 20 s après le démarrage) avec toutes les échéances dues : il lit PriceLabs (faux serveur derrière un relais qui horodate chaque appel et peut répondre 429 au-delà de N appels par minute et par clé) et lance la revue des agents (faux LLM). Les réponses de ces faux serveurs sont immédiates (1 ms) : voir les limites.

## Seuils de réussite et justification

| Mesure | Seuil | Justification |
|---|---|---|
| p95 des pages (inbox, tableau de bord, liste, fiche logement 90 jours et économie, dossier) | **< 1,5 s** | Au-delà d'une seconde et demie l'utilisateur perd le fil de son geste ; la page est rendue côté serveur, sans squelette de chargement progressif sur les écrans de synthèse. |
| p95 de `/api/health` et de l'API v1 simple (liste des logements, qualité) | **< 500 ms** | La sonde de santé (Docker, Traefik, Coolify) a un délai court : un conteneur lent est déclaré « unhealthy » et retiré. Une API de synthèse doit répondre bien avant la page qui l'appelle. |
| Réponses 5xx | **0 %** | Une erreur serveur sous charge normale est un défaut, pas une dégradation acceptable. Sont aussi comptés comme erreurs : toute redirection (session perdue), réponse vide, erreur réseau. |
| Revue quotidienne de 100 logements | **≤ 15 min** (un cycle du planificateur) ; limite réelle : 60 min (`MAX_RUN_MS` du battement `scheduler`) | Le planificateur passe toutes les 15 min et ne lance jamais deux passages en parallèle ; un passage plus court qu'un cycle ne retarde aucune échéance. Limite réelle : tant que le passage a commencé depuis moins de 60 min (`MAX_RUN_MS`, `src/lib/observability/jobs.ts`), le battement prouve que la tâche tourne ; au-delà il est tenu pour mort et, sans passage réussi depuis plus de 2 cadences (30 min), la tâche passe « en retard » (alerte d'exploitation). La cadence adaptative (`src/lib/engine/cadence.ts`) relit un logement au plus toutes les 3 h (PriceLabs seul, `PRICELABS_ONLY_MIN_HOURS`), 12 h (prix) et revoit au plus toutes les 6 h : ce sont les échéances qui glisseraient, bien après l'alerte. **Une clé saturée bloque les autres espaces** : le passage lit les logements l'un après l'autre ; un propriétaire dont la clé a épuisé son plafond met la lecture en tête de file (au plus 60 s, `maxWaitMs`, puis la lecture de ce logement échoue « File d'attente PriceLabs saturée » et le passage continue), pendant ce temps les logements des autres espaces derrière lui attendent. |
| Quota PriceLabs | **≤ 60 appels par minute et par clé** (fenêtre glissante), 0 réponse 429 | Limite documentée de PriceLabs. |
| Utilisateurs simultanés réalistes | 10, 25, 50 (avec 3 à 8 s de réflexion, soit 3,5 à 10 requêtes par seconde) | Une agence de 100 logements compte quelques utilisateurs ; 50 est une marge de sécurité. |

Les p95 par parcours reposent sur 20 à 130 requêtes par palier de 60 s : un dépassement de quelques dizaines de millisecondes sur un parcours rare (ex. API v1 qualité, 29 à 31 requêtes) est dans le bruit de mesure ; il est signalé tel quel, sans être arrondi.

## Résultats bruts : parcours utilisateurs

Durée de chaque palier : 60 s après arrivée étalée des utilisateurs (≈ 66 s mesurées). Chaque palier est précédé d'un préchauffage hors mesure. « Avant » = code de `origin/main` ; « après » = avec les corrections de ce lot.

### AVANT correction — 100 logements chez un seul propriétaire (cent-mono)

Données : 100 logements, 13439 réservations, 257 dossiers, 12001 événements d'audit. Fichier brut : `2026-12-10T20-35-17-cent-mono-parcours-avant.json`.

Connexion (scrypt) : 5 simultanées : p50 219 ms, p95 270 ms, max 271 ms, erreurs 0, `/api/health` pendant : p95 109 ms; 20 simultanées : p50 936 ms, p95 1063 ms, max 1065 ms, erreurs 0, `/api/health` pendant : p95 682 ms

**10 utilisateurs simultanés, 66 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 124 | 1.89 | 7 | 184 | 244 | 416 | 0 | 0 |
| API v1 liste logements | 11 | 0.17 | 12 | 487 | 487 | 487 | 0 | 0 |
| API v1 qualité | 7 | 0.11 | 14 | 17 | 17 | 17 | 0 | 0 |
| dossier d'opportunité | 12 | 0.18 | 32 | 501 | 501 | 501 | 0 | 0 |
| fiche logement (90 jours) | 15 | 0.23 | 45 | 510 | 510 | 510 | 0 | 0 |
| fiche logement (aperçu) | 8 | 0.12 | 45 | 299 | 299 | 299 | 0 | 0 |
| fiche logement (économie) | 6 | 0.09 | 35 | 149 | 149 | 149 | 0 | 0 |
| inbox (/) | 20 | 0.31 | 218 | 539 | 632 | 632 | 0 | 0 |
| logements (liste) | 1 | 0.02 | 346 | 346 | 346 | 346 | 0 | 0 |
| portefeuille | 25 | 0.38 | 314 | 593 | 704 | 704 | 0 | 0 |
| TOUTES | 229 | 3.49 | 16 | 413 | 593 | 704 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 26 % / 118.6 % d'un cœur, Node RSS max 517.4 Mo ; PostgreSQL CPU 3.1 % / 11 %, RSS max 895.6 Mo ; machine 8.4 % / 34.8 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 68 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 117 | 1.73 | 10 | 322 | 446 | 644 | 0 | 0 |
| API v1 liste logements | 28 | 0.41 | 14 | 317 | 363 | 363 | 0 | 0 |
| API v1 qualité | 17 | 0.25 | 17 | 297 | 297 | 297 | 0 | 0 |
| dossier d'opportunité | 36 | 0.53 | 53 | 362 | 610 | 610 | 0 | 0 |
| fiche logement (90 jours) | 44 | 0.65 | 53 | 550 | 813 | 813 | 0 | 0 |
| fiche logement (aperçu) | 23 | 0.34 | 37 | 968 | 994 | 994 | 0 | 0 |
| fiche logement (économie) | 19 | 0.28 | 43 | 620 | 620 | 620 | 0 | 0 |
| inbox (/) | 41 | 0.61 | 264 | 739 | 1156 | 1156 | 0 | 0 |
| logements (liste) | 14 | 0.21 | 327 | 1127 | 1127 | 1127 | 0 | 0 |
| portefeuille | 41 | 0.61 | 422 | 875 | 1092 | 1092 | 0 | 0 |
| TOUTES | 380 | 5.62 | 82 | 640 | 994 | 1156 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 50.8 % / 114.5 % d'un cœur, Node RSS max 548 Mo ; PostgreSQL CPU 6 % / 16 %, RSS max 933.1 Mo ; machine 15.7 % / 35.3 % ; connexions à la base max 11.

**50 utilisateurs simultanés, 68 s — ÉCHEC**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 78 | 1.14 | 202 | 1197 | 2591 | 2591 | 0 | 0 |
| API v1 liste logements | 50 | 0.73 | 510 | 1487 | 1672 | 1672 | 0 | 0 |
| API v1 qualité | 29 | 0.42 | 1252 | 3188 | 3303 | 3303 | 0 | 0 |
| dossier d'opportunité | 51 | 0.74 | 1469 | 3452 | 3935 | 3935 | 0 | 0 |
| fiche logement (90 jours) | 47 | 0.69 | 1839 | 5202 | 6356 | 6356 | 0 | 0 |
| fiche logement (aperçu) | 38 | 0.55 | 2065 | 5426 | 5476 | 5476 | 0 | 0 |
| fiche logement (économie) | 23 | 0.34 | 1211 | 4103 | 5962 | 5962 | 0 | 0 |
| inbox (/) | 58 | 0.85 | 2283 | 4254 | 4276 | 4276 | 0 | 0 |
| logements (liste) | 25 | 0.37 | 1772 | 2938 | 3030 | 3030 | 0 | 0 |
| portefeuille | 93 | 1.36 | 1912 | 3138 | 3745 | 3745 | 0 | 0 |
| TOUTES | 492 | 7.19 | 1223 | 3745 | 5426 | 6356 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 92.2 % / 140.6 % d'un cœur, Node RSS max 680.7 Mo ; PostgreSQL CPU 10.6 % / 27.9 %, RSS max 961.3 Mo ; machine 27.5 % / 41.8 % ; connexions à la base max 11.

Seuils non tenus : /api/health : p95 1197 ms ≥ 500 ms ; API v1 liste logements : p95 1487 ms ≥ 500 ms ; API v1 qualité : p95 3188 ms ≥ 500 ms ; dossier d'opportunité : p95 3452 ms ≥ 1500 ms ; fiche logement (90 jours) : p95 5202 ms ≥ 1500 ms ; fiche logement (aperçu) : p95 5426 ms ≥ 1500 ms ; fiche logement (économie) : p95 4103 ms ≥ 1500 ms ; inbox (/) : p95 4254 ms ≥ 1500 ms ; logements (liste) : p95 2938 ms ≥ 1500 ms ; portefeuille : p95 3138 ms ≥ 1500 ms

### APRÈS correction — 100 logements chez un seul propriétaire (cent-mono)

Données : 100 logements, 13439 réservations, 257 dossiers, 12001 événements d'audit. Fichier brut : `2026-12-10T21-05-26-cent-mono-parcours-apres.json`.

Connexion (scrypt) : 5 simultanées : p50 247 ms, p95 286 ms, max 286 ms, erreurs 0, `/api/health` pendant : p95 67 ms; 20 simultanées : p50 839 ms, p95 953 ms, max 988 ms, erreurs 0, `/api/health` pendant : p95 517 ms

**10 utilisateurs simultanés, 66 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 128 | 1.95 | 7 | 57 | 96 | 133 | 0 | 0 |
| API v1 liste logements | 14 | 0.21 | 12 | 19 | 19 | 19 | 0 | 0 |
| API v1 qualité | 8 | 0.12 | 15 | 123 | 123 | 123 | 0 | 0 |
| dossier d'opportunité | 10 | 0.15 | 34 | 45 | 45 | 45 | 0 | 0 |
| fiche logement (90 jours) | 12 | 0.18 | 41 | 57 | 57 | 57 | 0 | 0 |
| fiche logement (aperçu) | 15 | 0.23 | 38 | 97 | 97 | 97 | 0 | 0 |
| fiche logement (économie) | 10 | 0.15 | 35 | 189 | 189 | 189 | 0 | 0 |
| inbox (/) | 13 | 0.2 | 222 | 350 | 350 | 350 | 0 | 0 |
| logements (liste) | 4 | 0.06 | 80 | 87 | 87 | 87 | 0 | 0 |
| portefeuille | 24 | 0.37 | 94 | 140 | 216 | 216 | 0 | 0 |
| TOUTES | 238 | 3.62 | 14 | 204 | 265 | 350 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 15.5 % / 61.8 % d'un cœur, Node RSS max 461.6 Mo ; PostgreSQL CPU 2.8 % / 11.9 %, RSS max 905.8 Mo ; machine 5.4 % / 19.8 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 68 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 128 | 1.89 | 7 | 112 | 192 | 280 | 0 | 0 |
| API v1 liste logements | 33 | 0.49 | 12 | 181 | 279 | 279 | 0 | 0 |
| API v1 qualité | 12 | 0.18 | 13 | 23 | 23 | 23 | 0 | 0 |
| dossier d'opportunité | 30 | 0.44 | 38 | 210 | 323 | 323 | 0 | 0 |
| fiche logement (90 jours) | 26 | 0.38 | 39 | 241 | 287 | 287 | 0 | 0 |
| fiche logement (aperçu) | 34 | 0.5 | 34 | 183 | 189 | 189 | 0 | 0 |
| fiche logement (économie) | 12 | 0.18 | 33 | 271 | 271 | 271 | 0 | 0 |
| inbox (/) | 54 | 0.8 | 247 | 526 | 548 | 548 | 0 | 0 |
| logements (liste) | 19 | 0.28 | 91 | 429 | 429 | 429 | 0 | 0 |
| portefeuille | 50 | 0.74 | 98 | 294 | 387 | 387 | 0 | 0 |
| TOUTES | 398 | 5.89 | 42 | 294 | 504 | 548 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 38.4 % / 104.6 % d'un cœur, Node RSS max 604.1 Mo ; PostgreSQL CPU 6.5 % / 18.9 %, RSS max 937.1 Mo ; machine 12.7 % / 33.3 % ; connexions à la base max 11.

**50 utilisateurs simultanés, 67 s — ÉCHEC**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 116 | 1.72 | 14 | 334 | 478 | 736 | 0 | 0 |
| API v1 liste logements | 64 | 0.95 | 25 | 284 | 654 | 654 | 0 | 0 |
| API v1 qualité | 31 | 0.46 | 127 | 542 | 690 | 690 | 0 | 0 |
| dossier d'opportunité | 56 | 0.83 | 113 | 1109 | 1280 | 1280 | 0 | 0 |
| fiche logement (90 jours) | 66 | 0.98 | 232 | 1299 | 1831 | 1831 | 0 | 0 |
| fiche logement (aperçu) | 71 | 1.05 | 134 | 925 | 1663 | 1663 | 0 | 0 |
| fiche logement (économie) | 28 | 0.42 | 176 | 1038 | 1667 | 1667 | 0 | 0 |
| inbox (/) | 100 | 1.48 | 518 | 1423 | 1779 | 1919 | 0 | 0 |
| logements (liste) | 36 | 0.53 | 227 | 764 | 857 | 857 | 0 | 0 |
| portefeuille | 67 | 0.99 | 340 | 1058 | 1331 | 1331 | 0 | 0 |
| TOUTES | 635 | 9.43 | 167 | 1050 | 1622 | 1919 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 71.9 % / 138.6 % d'un cœur, Node RSS max 724.4 Mo ; PostgreSQL CPU 10.8 % / 25.9 %, RSS max 968.9 Mo ; machine 23 % / 41.1 % ; connexions à la base max 11.

Seuils non tenus : API v1 qualité : p95 542 ms ≥ 500 ms

### AVANT correction — 10 propriétaires × 10 logements (cent)

Données : 100 logements, 13486 réservations, 257 dossiers, 12010 événements d'audit. Fichier brut : `2026-12-10T20-31-35-cent-parcours-avant.json`.

Connexion (scrypt) : 5 simultanées : p50 222 ms, p95 241 ms, max 242 ms, erreurs 0, `/api/health` pendant : p95 152 ms; 20 simultanées : p50 886 ms, p95 911 ms, max 912 ms, erreurs 0, `/api/health` pendant : p95 400 ms

**10 utilisateurs simultanés, 68 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 133 | 1.97 | 6 | 19 | 55 | 58 | 0 | 0 |
| API v1 liste logements | 13 | 0.19 | 8 | 16 | 16 | 16 | 0 | 0 |
| API v1 qualité | 6 | 0.09 | 19 | 63 | 63 | 63 | 0 | 0 |
| dossier d'opportunité | 11 | 0.16 | 33 | 73 | 73 | 73 | 0 | 0 |
| fiche logement (90 jours) | 16 | 0.24 | 38 | 76 | 76 | 76 | 0 | 0 |
| fiche logement (aperçu) | 11 | 0.16 | 34 | 71 | 71 | 71 | 0 | 0 |
| fiche logement (économie) | 4 | 0.06 | 42 | 81 | 81 | 81 | 0 | 0 |
| inbox (/) | 22 | 0.33 | 49 | 60 | 87 | 87 | 0 | 0 |
| logements (liste) | 4 | 0.06 | 41 | 63 | 63 | 63 | 0 | 0 |
| portefeuille | 23 | 0.34 | 58 | 90 | 122 | 122 | 0 | 0 |
| TOUTES | 243 | 3.59 | 9 | 64 | 87 | 122 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 8.6 % / 26.9 % d'un cœur, Node RSS max 308.8 Mo ; PostgreSQL CPU 1.5 % / 5 %, RSS max 792.4 Mo ; machine 10.2 % / 57.1 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 65 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 128 | 1.96 | 6 | 46 | 63 | 71 | 0 | 0 |
| API v1 liste logements | 32 | 0.49 | 8 | 46 | 60 | 60 | 0 | 0 |
| API v1 qualité | 19 | 0.29 | 14 | 45 | 45 | 45 | 0 | 0 |
| dossier d'opportunité | 26 | 0.4 | 30 | 64 | 68 | 68 | 0 | 0 |
| fiche logement (90 jours) | 32 | 0.49 | 38 | 169 | 171 | 171 | 0 | 0 |
| fiche logement (aperçu) | 31 | 0.47 | 33 | 106 | 112 | 112 | 0 | 0 |
| fiche logement (économie) | 13 | 0.2 | 39 | 161 | 161 | 161 | 0 | 0 |
| inbox (/) | 39 | 0.6 | 54 | 101 | 160 | 160 | 0 | 0 |
| logements (liste) | 22 | 0.34 | 51 | 109 | 174 | 174 | 0 | 0 |
| portefeuille | 54 | 0.83 | 65 | 134 | 158 | 158 | 0 | 0 |
| TOUTES | 396 | 6.05 | 30 | 100 | 161 | 174 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 19.4 % / 60.9 % d'un cœur, Node RSS max 380.4 Mo ; PostgreSQL CPU 5.3 % / 42.9 %, RSS max 1050.7 Mo ; machine 33.6 % / 85.2 % ; connexions à la base max 11.

**50 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 132 | 1.96 | 5 | 41 | 52 | 58 | 0 | 0 |
| API v1 liste logements | 75 | 1.11 | 7 | 81 | 136 | 136 | 0 | 0 |
| API v1 qualité | 28 | 0.42 | 13 | 44 | 46 | 46 | 0 | 0 |
| dossier d'opportunité | 57 | 0.85 | 28 | 154 | 224 | 224 | 0 | 0 |
| fiche logement (90 jours) | 72 | 1.07 | 35 | 124 | 181 | 181 | 0 | 0 |
| fiche logement (aperçu) | 64 | 0.95 | 32 | 81 | 106 | 106 | 0 | 0 |
| fiche logement (économie) | 30 | 0.45 | 32 | 100 | 120 | 120 | 0 | 0 |
| inbox (/) | 102 | 1.51 | 50 | 133 | 192 | 197 | 0 | 0 |
| logements (liste) | 27 | 0.4 | 53 | 133 | 203 | 203 | 0 | 0 |
| portefeuille | 90 | 1.34 | 62 | 144 | 218 | 218 | 0 | 0 |
| TOUTES | 677 | 10.05 | 33 | 108 | 189 | 224 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 33.4 % / 86.7 % d'un cœur, Node RSS max 380.9 Mo ; PostgreSQL CPU 4.5 % / 10 %, RSS max 959.4 Mo ; machine 10.8 % / 26.9 % ; connexions à la base max 11.

### APRÈS correction — 10 propriétaires × 10 logements (cent)

Données : 100 logements, 13486 réservations, 257 dossiers, 12010 événements d'audit. Fichier brut : `2026-12-10T21-11-30-cent-parcours-apres.json`.

Connexion (scrypt) : 5 simultanées : p50 225 ms, p95 233 ms, max 235 ms, erreurs 0, `/api/health` pendant : p95 152 ms; 20 simultanées : p50 789 ms, p95 1045 ms, max 1047 ms, erreurs 0, `/api/health` pendant : p95 548 ms

**10 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 131 | 1.97 | 6 | 15 | 26 | 49 | 0 | 0 |
| API v1 liste logements | 15 | 0.23 | 8 | 70 | 70 | 70 | 0 | 0 |
| API v1 qualité | 7 | 0.11 | 15 | 18 | 18 | 18 | 0 | 0 |
| dossier d'opportunité | 10 | 0.15 | 33 | 50 | 50 | 50 | 0 | 0 |
| fiche logement (90 jours) | 15 | 0.23 | 37 | 44 | 44 | 44 | 0 | 0 |
| fiche logement (aperçu) | 14 | 0.21 | 31 | 50 | 50 | 50 | 0 | 0 |
| fiche logement (économie) | 8 | 0.12 | 29 | 45 | 45 | 45 | 0 | 0 |
| inbox (/) | 12 | 0.18 | 47 | 61 | 61 | 61 | 0 | 0 |
| logements (liste) | 8 | 0.12 | 32 | 46 | 46 | 46 | 0 | 0 |
| portefeuille | 25 | 0.38 | 30 | 43 | 57 | 57 | 0 | 0 |
| TOUTES | 245 | 3.68 | 11 | 47 | 61 | 70 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 7.5 % / 26.9 % d'un cœur, Node RSS max 286.1 Mo ; PostgreSQL CPU 1.4 % / 5 %, RSS max 838.3 Mo ; machine 2.9 % / 8.3 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 66 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 130 | 1.97 | 6 | 18 | 41 | 44 | 0 | 0 |
| API v1 liste logements | 32 | 0.48 | 8 | 18 | 42 | 42 | 0 | 0 |
| API v1 qualité | 15 | 0.23 | 14 | 49 | 49 | 49 | 0 | 0 |
| dossier d'opportunité | 25 | 0.38 | 30 | 65 | 81 | 81 | 0 | 0 |
| fiche logement (90 jours) | 19 | 0.29 | 38 | 88 | 88 | 88 | 0 | 0 |
| fiche logement (aperçu) | 40 | 0.61 | 34 | 54 | 64 | 64 | 0 | 0 |
| fiche logement (économie) | 11 | 0.17 | 32 | 67 | 67 | 67 | 0 | 0 |
| inbox (/) | 47 | 0.71 | 53 | 85 | 121 | 121 | 0 | 0 |
| logements (liste) | 23 | 0.35 | 28 | 85 | 93 | 93 | 0 | 0 |
| portefeuille | 55 | 0.83 | 30 | 48 | 93 | 93 | 0 | 0 |
| TOUTES | 397 | 6 | 26 | 66 | 91 | 121 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 18.2 % / 50.8 % d'un cœur, Node RSS max 362.9 Mo ; PostgreSQL CPU 2.7 % / 7 %, RSS max 927.9 Mo ; machine 6.3 % / 16 % ; connexions à la base max 11.

**50 utilisateurs simultanés, 68 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 134 | 1.96 | 6 | 31 | 45 | 62 | 0 | 0 |
| API v1 liste logements | 84 | 1.23 | 8 | 35 | 68 | 68 | 0 | 0 |
| API v1 qualité | 32 | 0.47 | 13 | 46 | 79 | 79 | 0 | 0 |
| dossier d'opportunité | 54 | 0.79 | 33 | 94 | 96 | 96 | 0 | 0 |
| fiche logement (90 jours) | 65 | 0.95 | 39 | 81 | 233 | 233 | 0 | 0 |
| fiche logement (aperçu) | 70 | 1.03 | 33 | 96 | 159 | 159 | 0 | 0 |
| fiche logement (économie) | 20 | 0.29 | 31 | 96 | 172 | 172 | 0 | 0 |
| inbox (/) | 96 | 1.41 | 52 | 118 | 214 | 214 | 0 | 0 |
| logements (liste) | 33 | 0.48 | 29 | 78 | 195 | 195 | 0 | 0 |
| portefeuille | 87 | 1.27 | 35 | 92 | 119 | 119 | 0 | 0 |
| TOUTES | 675 | 9.89 | 30 | 86 | 158 | 233 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 30.8 % / 116.7 % d'un cœur, Node RSS max 292.3 Mo ; PostgreSQL CPU 4.7 % / 14 %, RSS max 972.5 Mo ; machine 10.3 % / 33.2 % ; connexions à la base max 11.

### AVANT correction — pilote (1 propriétaire, 2 logements)

Données : 2 logements, 267 réservations, 5 dossiers, 241 événements d'audit. Fichier brut : `2026-12-10T20-29-11-pilote-parcours-avant.json`.

Connexion (scrypt) : 5 simultanées : p50 220 ms, p95 236 ms, max 236 ms, erreurs 0, `/api/health` pendant : p95 136 ms; 20 simultanées : p50 775 ms, p95 790 ms, max 826 ms, erreurs 0, `/api/health` pendant : p95 338 ms

**10 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 132 | 1.97 | 6 | 14 | 19 | 64 | 0 | 0 |
| API v1 liste logements | 12 | 0.18 | 8 | 9 | 9 | 9 | 0 | 0 |
| API v1 qualité | 7 | 0.1 | 13 | 17 | 17 | 17 | 0 | 0 |
| dossier d'opportunité | 13 | 0.19 | 30 | 57 | 57 | 57 | 0 | 0 |
| fiche logement (90 jours) | 12 | 0.18 | 39 | 44 | 44 | 44 | 0 | 0 |
| fiche logement (aperçu) | 10 | 0.15 | 30 | 48 | 48 | 48 | 0 | 0 |
| fiche logement (économie) | 8 | 0.12 | 37 | 48 | 48 | 48 | 0 | 0 |
| inbox (/) | 15 | 0.22 | 29 | 50 | 50 | 50 | 0 | 0 |
| logements (liste) | 7 | 0.1 | 25 | 31 | 31 | 31 | 0 | 0 |
| portefeuille | 20 | 0.3 | 29 | 34 | 38 | 38 | 0 | 0 |
| TOUTES | 236 | 3.52 | 8 | 41 | 55 | 64 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 6.5 % / 31.9 % d'un cœur, Node RSS max 272.2 Mo ; PostgreSQL CPU 1 % / 4 %, RSS max 629.3 Mo ; machine 3.9 % / 33.5 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 133 | 1.97 | 6 | 16 | 27 | 33 | 0 | 0 |
| API v1 liste logements | 33 | 0.49 | 7 | 17 | 20 | 20 | 0 | 0 |
| API v1 qualité | 16 | 0.24 | 13 | 35 | 35 | 35 | 0 | 0 |
| dossier d'opportunité | 32 | 0.47 | 26 | 50 | 63 | 63 | 0 | 0 |
| fiche logement (90 jours) | 32 | 0.47 | 34 | 73 | 75 | 75 | 0 | 0 |
| fiche logement (aperçu) | 34 | 0.5 | 29 | 55 | 69 | 69 | 0 | 0 |
| fiche logement (économie) | 17 | 0.25 | 31 | 108 | 108 | 108 | 0 | 0 |
| inbox (/) | 45 | 0.67 | 24 | 54 | 79 | 79 | 0 | 0 |
| logements (liste) | 12 | 0.18 | 24 | 36 | 36 | 36 | 0 | 0 |
| portefeuille | 51 | 0.76 | 28 | 54 | 65 | 65 | 0 | 0 |
| TOUTES | 405 | 6 | 22 | 47 | 72 | 108 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 14.4 % / 41.9 % d'un cœur, Node RSS max 329.3 Mo ; PostgreSQL CPU 1.9 % / 7 %, RSS max 634.7 Mo ; machine 5.1 % / 16 % ; connexions à la base max 11.

### APRÈS correction — pilote

Données : 2 logements, 267 réservations, 5 dossiers, 241 événements d'audit. Fichier brut : `2026-12-10T21-09-08-pilote-parcours-apres.json`.

Connexion (scrypt) : 5 simultanées : p50 235 ms, p95 291 ms, max 292 ms, erreurs 0, `/api/health` pendant : p95 65 ms; 20 simultanées : p50 796 ms, p95 1036 ms, max 1080 ms, erreurs 0, `/api/health` pendant : p95 296 ms

**10 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 132 | 1.97 | 6 | 15 | 32 | 50 | 0 | 0 |
| API v1 liste logements | 13 | 0.19 | 10 | 23 | 23 | 23 | 0 | 0 |
| API v1 qualité | 5 | 0.07 | 17 | 19 | 19 | 19 | 0 | 0 |
| dossier d'opportunité | 13 | 0.19 | 37 | 48 | 48 | 48 | 0 | 0 |
| fiche logement (90 jours) | 13 | 0.19 | 37 | 84 | 84 | 84 | 0 | 0 |
| fiche logement (aperçu) | 17 | 0.25 | 38 | 69 | 69 | 69 | 0 | 0 |
| fiche logement (économie) | 11 | 0.16 | 37 | 72 | 72 | 72 | 0 | 0 |
| inbox (/) | 16 | 0.24 | 29 | 54 | 54 | 54 | 0 | 0 |
| logements (liste) | 7 | 0.1 | 24 | 55 | 55 | 55 | 0 | 0 |
| portefeuille | 16 | 0.24 | 26 | 37 | 37 | 37 | 0 | 0 |
| TOUTES | 243 | 3.62 | 11 | 50 | 69 | 84 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 7.2 % / 18.9 % d'un cœur, Node RSS max 281.7 Mo ; PostgreSQL CPU 1.2 % / 6 %, RSS max 654.9 Mo ; machine 2.8 % / 7.7 % ; connexions à la base max 11.

**25 utilisateurs simultanés, 67 s — OK**

| Parcours | n | req/s | p50 ms | p95 ms | p99 ms | max ms | 5xx | autres erreurs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| /api/health | 132 | 1.97 | 6 | 17 | 42 | 67 | 0 | 0 |
| API v1 liste logements | 33 | 0.49 | 7 | 20 | 21 | 21 | 0 | 0 |
| API v1 qualité | 10 | 0.15 | 15 | 26 | 26 | 26 | 0 | 0 |
| dossier d'opportunité | 29 | 0.43 | 30 | 89 | 103 | 103 | 0 | 0 |
| fiche logement (90 jours) | 32 | 0.48 | 39 | 91 | 112 | 112 | 0 | 0 |
| fiche logement (aperçu) | 40 | 0.6 | 30 | 66 | 128 | 128 | 0 | 0 |
| fiche logement (économie) | 24 | 0.36 | 29 | 44 | 47 | 47 | 0 | 0 |
| inbox (/) | 48 | 0.71 | 26 | 34 | 89 | 89 | 0 | 0 |
| logements (liste) | 14 | 0.21 | 23 | 42 | 42 | 42 | 0 | 0 |
| portefeuille | 41 | 0.61 | 22 | 52 | 91 | 91 | 0 | 0 |
| TOUTES | 403 | 6 | 22 | 59 | 91 | 128 | 0 | 0 |

Ressources (moyenne / max) : Node CPU 15.5 % / 44.8 % d'un cœur, Node RSS max 346.3 Mo ; PostgreSQL CPU 2.2 % / 6 %, RSS max 668 Mo ; machine 5.3 % / 14.4 % ; connexions à la base max 11.



## Résultats bruts : revue quotidienne planifiée de 100 logements (fond)

100 logements chez un propriétaire (une clé PriceLabs partagée), toutes les échéances dues au démarrage, quota PriceLabs simulé à 60 appels par minute et par clé (réponse 429 au-delà).

| Mesure | Avant (sans plafond) | Après (plafond 50/min) | Après, avec 10 utilisateurs en même temps |
|---|---:|---:|---:|
| Durée du passage complet (lectures + revues) | 322,7 s | 442,3 s | 443,7 s |
| Appels PriceLabs (total) | 383 (dont 83 refus 429) | 400 (0 refus) | 400 (0 refus) |
| Appels par logement | 3,83 (listes 158, grilles 75, réservations 75, marché 75) | 4 (100 de chaque) | 4 |
| Débit maximal sur 60 s glissantes (une clé) | **77** (> 60) | **51** | 51 |
| Appels par minute civile | 71, 76, 77, 75, 77, 7 | 50 × 8 minutes | 50 × 8 minutes |
| Lectures réussies / en échec | **75 / 25** | 100 / 0 | 100 / 0 |
| Revues exécutées | 75 sur 100 (les 25 lectures en échec ne sont pas revues) | 100 | 100 |
| Revue d'un logement (p50 / p95 / max) | 89 / 149 / 190 ms | 75 / 118 / 187 ms | 78 / 197 / 463 ms |
| Exécutions d'agents tracées | 2 320 (25 en erreur) | 3 050 (0 en erreur) | 3 050 (0) |
| Node : CPU moyen / max (d'un cœur), RSS max | 3 % / 91 %, 164 Mo | 2,2 % / 85 %, 164 Mo | 18 % / 125 %, 557 Mo |
| PostgreSQL : CPU moyen / max, RSS max | 1,8 % / 49 %, 849 Mo | 1,6 % / 39 %, 878 Mo | 4 % / 30 %, 1 293 Mo |
| Pendant le fond : p95 des pages et API (10 utilisateurs) | n/a | n/a | tous parcours < 200 ms ; `/api/health` p95 35 ms ; 0 erreur |

Sans plafond, le planificateur (lecture séquentielle, sans pause) dépasse le quota dès la première minute ; PriceLabs répond 429, la lecture de 25 logements échoue après deux reprises (0,4 s puis 1,2 s) et ils ne sont pas revus avant leur prochaine échéance (délai croissant). Avec le plafond, le passage est plus long (443 s contre 323 s) mais complet, et tient dans la fenêtre de 15 min avec 4 appels par logement. **À surveiller** : un compte réel avec beaucoup d'historique lit plusieurs pages de réservations (100 lignes par page, jusqu'à 30 pages) : à 6 appels par logement, 100 logements demandent 12 minutes à 50 appels par minute ; au-delà de 7 appels par logement (> 7) le passage dépasse un cycle de 15 min (sans conséquence fonctionnelle tant qu'il reste sous 60 min, la limite du battement `scheduler` : un passage en cours empêche le suivant de démarrer mais n'abandonne rien).

## Goulots trouvés et analyse

1. **Chaque page de synthèse coûtait 250 à 350 ms de processeur Node** dans le pire cas (profil `cent-mono`, mesuré à 1 utilisateur : `/` 245 ms, `/portefeuille` 343 ms, `/logements` 347 ms, contre 30 à 37 ms pour une fiche logement ou un dossier et 4 à 10 ms pour l'API v1 et la santé). Un seul processus Node n'a qu'un cœur : à ≈ 3 pages de synthèse par seconde il sature, et toutes les autres requêtes (y compris `/api/health`) attendent derrière (p95 de `/api/health` 1,2 s à 50 utilisateurs). Profil CPU (`--cpu-prof`) : lecture des lignes par Drizzle (`mapResultRow`), `scryptSync` (connexions), rendu React, ramasse-miettes, et des milliers d'appels à `addDays`/`todayISO`.
2. **Cause** : `/portefeuille` et `/logements` chargeaient **toute** la table `reservations` de l'espace (13 400 lignes, toutes colonnes, 2 ans d'historique) pour n'afficher que l'occupation et le revenu net des **trois derniers mois**, puis développaient chaque réservation en nuits (`nightsOf`) deux fois (occupation et net) sur tout l'historique. `/logements` filtrait en plus la liste complète une fois par logement (100 × 13 400 comparaisons, trois fois). Ce n'est **pas** un problème de base : `EXPLAIN (ANALYZE, BUFFERS)` donne 3,4 ms pour toutes les réservations de l'espace (index `reservations_prop`), 1,4 ms pour les trois mois, 2,7 ms pour la liste des logements avec historique, 0,8 ms pour les 200 dossiers de la boîte, 0,16 ms pour les 50 derniers événements d'audit (index `audit_tenant`). Les index existants suffisent : **aucune migration n'est ajoutée** (le numéro 0049 reste libre pour la PR RGPD en cours qui apporte la 0048).
3. `todayISO()` construisait un `Intl.DateTimeFormat` à chaque appel (coûteux) ; appelé des milliers de fois par page.
4. **Boîte d'opportunités (`/`)** : la page rend les 200 dossiers (plafond de `listOpportunities`) sans pagination : 3,1 Mo de réponse (1,3 Mo de HTML + 1,8 Mo de charge utile RSC), 245 ms de CPU. Non corrigé (voir dette).
5. **Connexion** : `scryptSync` bloque la boucle d'événements (≈ 45 ms par connexion). 20 connexions simultanées : p50 ≈ 800 ms, et `/api/health` mesuré pendant ces connexions a un p95 de 340 à 550 ms. Non corrigé (voir dette).
6. **Quota PriceLabs non respecté** (section fond).

## Corrections faites (causes simples et sûres)

| Correction | Fichiers | Effet mesuré (100 logements chez un propriétaire) |
|---|---|---|
| Réservations limitées aux trois mois affichés (arrivée avant la fin de période, départ après le début) + ensemble des logements ayant un historique (`SELECT DISTINCT property_id`), colonnes utiles seulement ; regroupement par logement en une passe pour `/logements` | `src/lib/queries.ts` (`reservationsOverlapping`, `propertiesWithReservations`), `src/lib/portfolio-summary.ts` (paramètre `hasHistory`), `src/app/(app)/portefeuille/page.tsx`, `src/app/(app)/logements/page.tsx` | Résultats identiques (même sémantique « logement sans réservation = pas d'historique », testée). p95 global à 25 utilisateurs : 640 → 294 ms ; à 50 : 3 745 → 1 050 ms ; `/portefeuille` p95 à 50 : 3 138 → 1 058 ms ; `/logements` 2 938 → 764 ms ; `/api/health` 1 197 → 334 ms. |
| Formateur de date de Paris créé une seule fois | `src/lib/dates.ts` | Gain inclus ci-dessus. |
| Plafond d'appels PriceLabs par minute et par clé (fenêtre glissante en mémoire, file d'attente par clé, appels étalés et jamais refusés ; reprises comprises ; lecture et écriture partagent le même plafond) | `src/lib/integrations/pricelabs-throttle.ts`, `src/lib/integrations/pricelabs.ts` (`plRequest`) | 77 → 51 appels par minute glissante, 25 → 0 lectures en échec. |

**Variable d'environnement ajoutée** : `PRICELABS_MAX_CALLS_PER_MINUTE` (entier de 1 à 600 ; 0 = pas de plafond ; vide ou invalide = 50), décrite dans `.env.example` et `docker-compose.yml` (défaut `:-50`, jamais vide pour Coolify). Le plafond est par processus : avec plusieurs instances du serveur, abaisser la valeur en proportion.

Tests ajoutés : `src/lib/integrations/pricelabs-throttle.test.ts` (fenêtre glissante, ordre d'arrivée, clés indépendantes, réglage), `src/lib/portfolio-summary.test.ts` (même occupation et même net avec les seules réservations de la période + `hasHistory`, logement à l'historique ancien, logement en saisie), `src/lib/queries.db.test.ts` (bornes de période, isolation des espaces, logements avec historique), `src/lib/dates.test.ts` (jour civil de Paris), et E2E `e2e/tableau-de-bord.spec.ts` (« Liste des logements », aux trois largeurs 1280, 390 et 360 px, aucun défilement horizontal, aucune erreur console ; captures dans `docs/captures/test-de-charge/`).

## Dette restante et recommandations

| Dette | Constat | Recommandation |
|---|---|---|
| Boîte d'opportunités sans pagination | 200 dossiers rendus d'un coup : 3,1 Mo, 245 ms de CPU par affichage, p95 1,4 s à 50 utilisateurs (limite des seuils). | Paginer ou charger « les 25 suivants » (par filtre, par logement) ; ne passer aux composants clients que les champs affichés (les `candidates` complets pèsent ≈ 9 Ko par dossier). Demande un changement d'interface et ses E2E : hors périmètre de ce lot. |
| Un seul processus Node | 1 cœur utilisé sur 4 : à 50 utilisateurs l'application plafonne vers 9 requêtes par seconde (CPU Node 72 % en moyenne, pointes à 138 %) alors que la machine reste à 23 % d'usage. | Plusieurs instances derrière Traefik (ou le mode cluster de Node) ; le plafond PriceLabs est alors à abaisser par instance, et le planificateur est déjà sûr en multi-instance (réservation atomique des échéances). |
| `scryptSync` bloque la boucle d'événements | Une connexion ≈ 45 ms de CPU bloquant ; un pic de connexions simultanées retarde toutes les requêtes. | Passer à `crypto.scrypt` asynchrone dans `src/lib/auth.ts` (signature `verifyPassword` à rendre asynchrone, plusieurs appelants à adapter). |
| `runDailyReview` relit tous les logements du propriétaire pour chaque logement revu | Négligeable à 100 logements (revue d'un logement 75 à 190 ms), quadratique au-delà. | Filtrer par `propertyIds` dans la requête. |
| Pages `/api/v1/properties/<id>/quality` | p95 542 ms à 50 utilisateurs (seuil 500 ms) : coût de calcul du moteur de qualité sur le processus saturé. | Reprendre après la mise en place de plusieurs instances. |
| Passage de 100 logements > 7 appels PriceLabs chacun | Dépasserait un cycle de 15 min au plafond de 50/min (reste sous la limite de 60 min du battement ; au-delà, alerte « en retard »). La clé saturée d'un espace retarde aussi les espaces suivants (60 s au plus par lecture). | Surveiller `/Paramètres › Santé de la plateforme` (battement `scheduler`) ; relever le plafond à 55 si l'on n'a qu'une instance. |

## Ce que ce test ne prouve pas

- **Réseau réel** : tout est en boucle locale (127.0.0.1) ; aucune latence, perte de paquet ni débit limité entre le navigateur et le serveur. Les pages de 150 Ko à 3 Mo ont un coût de transfert réel absent ici.
- **Traefik / TLS / HTTP/2** : aucun proxy inverse, aucun chiffrement, aucune compression (les gains de la compression de la boîte d'opportunités, 3 Mo, ne sont pas mesurés).
- **Latence et quotas réels des API** : le faux PriceLabs répond en 1 ms (le vrai en plusieurs centaines de ms, le marché en secondes : un passage réel de 100 logements est plus long, de l'ordre de 100 × 4 appels × latence, en plus de l'étalement du plafond) ; le faux LLM répond instantanément (les vrais modèles prennent des secondes par dossier : la revue réelle est plus longue et plafonnée par le budget d'agents, `AGENT_MAX_CALLS_PER_REVIEW`). SuperHote n'est pas simulé : les logements du banc sont rattachés à PriceLabs seul (les lectures SuperHote, limite de 120 appels par minute, ne sont pas exercées).
- **Navigateur** : pas de JavaScript client, d'hydratation, ni de ressources statiques ; les mesures sont celles du serveur (HTML complet reçu).
- **Machine partagée** : client, faux serveurs, PostgreSQL et application se partagent 4 cœurs ; PostgreSQL local avec les réglages par défaut, caches chauds.
- **Données réelles** : 2 ans de réservations synthétiques (≈ 135 par logement) ; un historique plus long ou plus dense augmente le coût des écrans qui lisent tout l'historique (fiche logement, moteur de revue).
- **Charge longue** : paliers de 1 minute ; fuites de mémoire et dérive sur des heures ne sont pas mesurées (RSS Node stable entre 290 et 725 Mo selon le profil sur les paliers).
- **Charge d'écriture** : le banc ne rejoue que des lectures et des connexions (pas d'approbation, de relecture manuelle ni d'import de relevés).

## Plafond d'appels : file d'attente, priorités et interactions (US-124, relecture)

- L'état du plafond vit sur `globalThis` : l'instrumentation (planificateur) et les pages ou actions serveur partagent les mêmes voies. Une voie par clé API, nommée par un SHA-256 tronqué (la clé n'est jamais gardée en clair) ; les voies vides sont retirées.
- Attente bornée : 60 s pour une lecture de fond, 20 s pour une écriture ou sa relecture (les écritures passent avant les lectures en attente). Au-delà, `PriceLabsError` « File d'attente PriceLabs saturée… ». L'attente vient en plus du délai de réponse de PriceLabs (45 s en lecture, 60 s en écriture), elle n'est pas comptée dedans.
- Seuil « bloquée » de 8 min (US-094) : au pire 20 s d'attente + 60 s de réponse par appel d'écriture, reprises 429/5xx comprises et espacées de 5 s au plus : très en dessous de 8 min pour un appel ; la file n'allonge donc pas une écriture jusqu'à la fausse alerte.
- Budget de 90 s de la dérive (`WATCH_SLOW_BUDGET_MS`) : il borne le début des relectures, pas leur durée ; une relecture attend désormais au plus 20 s de plus dans la file. Aucune nouvelle relecture ne démarre après 90 s.
- Sur une réponse 429 avec `Retry-After`, la voie de la clé est ralentie jusqu'à ce délai (30 s au plus) : les appels suivants attendent, pas seulement la reprise de l'appel refusé.
