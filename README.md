<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/nuitsignal.svg">
  <img src="docs/readme/nuitsignal-clair.svg" alt="NuitSignal" width="320">
</picture>

### Une agence de revenue management, sans la prestation.

Huit agents IA surveillent en continu le calendrier de vos locations Airbnb et Booking.com,<br>
expliquent ce qui se passe et instruisent chaque décision.<br>
**PriceLabs reste votre moteur de prix. Vous gardez la validation.**

[![CI](https://github.com/rostand-dev/fable-agence-revenue-management/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rostand-dev/fable-agence-revenue-management/actions/workflows/ci.yml)
[![Licence Apache 2.0](https://img.shields.io/badge/licence-Apache%202.0-2563EB)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL 19](https://img.shields.io/badge/PostgreSQL-19-4169E1?logo=postgresql&logoColor=white)
![Blueprint V1](https://img.shields.io/badge/Blueprint%20V1-64%2F64%20US-7C3AED)

[Site](https://nuitsignal.rosyops.io) · [Démo sans compte](https://demo.nuit-signal.rosyops.io/demo) · [Architecture interactive](https://rostand-dev.github.io/fable-agence-revenue-management/architecture/) · [Guide technique](docs/guide-technique.md)

</div>

<p align="center">
  <img src="landing/assets/shots/desktop-dossier.webp" alt="Dossier de décision sur ordinateur : le prix vendu Booking.com passe sous le plancher, cycle en huit étapes, raisonnement et preuves" width="72%">
  &nbsp;
  <img src="landing/assets/shots/mobile-accueil.webp" alt="Tableau de bord sur téléphone : huit situations à arbitrer, dont une sous veto" width="22%">
</p>

---

## Pourquoi NuitSignal

Les outils de pricing fixent un prix. Une agence de revenue management se demande **pourquoi** un logement sous-performe, choisit le bon levier, protège la rentabilité et mesure le résultat. NuitSignal fait ce travail pour les propriétaires de locations de courte durée qui ne veulent pas payer une prestation externe, et montre toutes ses preuves.

| | La question | Ce que fait NuitSignal |
|:-:|---|---|
| 01 | Que se passe-t-il ? | Compare le calendrier au marché sur cinq fenêtres, de J+0 à J+90, et en tire des signaux sourcés. |
| 02 | Pourquoi ? | Pose un **diagnostic causal** avant toute action : prix, trou de calendrier, canal en retrait, annonce, événement. |
| 03 | Quelle action vaut le plus ? | Compare prix, restriction, promotion **et l'inaction**, simulées en revenu net. |
| 04 | Respecte-t-elle ma rentabilité ? | Fait auditer chaque option contre des planchers économiques par canal et par durée de séjour. |
| 05 | A-t-elle vraiment payé ? | Mesure chaque action contre une référence figée avant l'effet, puis en rend compte. |

> **La règle centrale.** Une occupation faible ne déclenche **jamais** une baisse de prix automatique. L'agence diagnostique d'abord, et rien n'est écrit chez PriceLabs sans l'accord du propriétaire.

## L'agence

Chaque agent occupe un poste qu'on trouve dans une vraie agence de revenue management : une mission, des droits et des limites qu'il ne franchit jamais.

<table>
  <tr>
    <td width="64"><img src="public/avatars/v2/direction.webp" width="56" alt="Avatar de Lina"></td>
    <td><b>Lina</b> · Directrice du revenue management<br><sub>Pilote la revue, classe la file par valeur, urgence et risque, rédige les dossiers de décision.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/onboarding.webp" width="56" alt="Avatar d'Inès"></td>
    <td><b>Inès</b> · Chargée d'onboarding et des données<br><sub>Construit le dossier du logement (coûts, commissions, objectifs) et contrôle chaque jour la fraîcheur des sources.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/marche.webp" width="56" alt="Avatar de Noor"></td>
    <td><b>Noor</b> · Analyste marché<br><sub>Compare le calendrier au marché sur cinq fenêtres de J+0 à J+90 et qualifie chaque signal par sa source, sa fraîcheur et sa confiance.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/pricing.webp" width="56" alt="Avatar d'Elias"></td>
    <td><b>Elias</b> · Stratège tarifaire<br><sub>Règle la stratégie PriceLabs (prix de base, bornes, séjours minimum), une hypothèse à la fois.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/distribution.webp" width="56" alt="Avatar de Hugo"></td>
    <td><b>Hugo</b> · Responsable distribution et promotions<br><sub>Choisit le bon levier et tient le registre des promotions Airbnb et Booking.com, cumul des remises compris.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/annonce.webp" width="56" alt="Avatar de Maya"></td>
    <td><b>Maya</b> · Responsable qualité d'annonce<br><sub>Audite photos, description, équipements et avis quand ni le prix ni les restrictions n'expliquent un creux.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/audit.webp" width="56" alt="Avatar de Victor"></td>
    <td><b>Victor</b> · Auditeur des décisions<br><sub>Contrôle chaque option règle par règle, avec un <b>droit de veto</b> qui ne se contourne pas.</sub></td>
  </tr>
  <tr>
    <td width="64"><img src="public/avatars/v2/reporting.webp" width="56" alt="Avatar de Théo"></td>
    <td><b>Théo</b> · Chargé du reporting propriétaire<br><sub>Mesure ce que chaque action a vraiment produit et rend compte chaque mois en revenu net.</sub></td>
  </tr>
</table>

Seul Elias peut faire écrire dans PriceLabs, et seulement sur approbation. Hugo passe par une procédure guidée, les autres agents ont un accès en lecture seule. Postes, responsabilités, limites et workflows : [`src/lib/agents/registry.ts`](src/lib/agents/registry.ts).

## Comment ça marche

Au rythme de chaque logement, de toutes les 6 heures à tous les 2 jours selon sa dynamique et celle de son marché, l'équipe déroule la même chaîne, dans un ordre fixe, sans boucle entre agents. Le propriétaire n'intervient qu'à la fin, sur les seules exceptions.

```mermaid
flowchart LR
    A["Rapprocher<br/><sub>Inès</sub>"] --> B["Observer<br/><sub>Noor</sub>"]
    B --> C["Diagnostiquer<br/><sub>Lina</sub>"]
    C --> D["Proposer<br/><sub>Elias</sub>"]
    D --> E["Choisir le levier<br/><sub>Hugo</sub>"]
    E --> F{"Auditer<br/><sub>Victor</sub>"}
    F -- veto --> X["Option écartée,<br/>règle citée"]
    F -- approuvé --> G["Prioriser<br/><sub>Lina</sub>"]
    G --> H(["Décider<br/><sub>Vous</sub>"])
```

Chaque action suit un cycle en huit étapes, contrôlé par une machine à états : aucune étape ne peut être sautée, le retour arrière est prévu et tout est consigné dans un journal d'audit en ajout seul.

**Observer → Diagnostiquer → Proposer → Simuler → Valider → Exécuter → Vérifier → Mesurer**

## Fonctionnalités

<details open>
<summary><b>Pilotage et décision</b></summary>

- **Tableau de bord et file d'opportunités** classées par valeur, urgence et risque, avec les vetos mis en avant.
- **13 playbooks métier** : rythme faible ou en avance, trou de calendrier, canal en retrait, cumul de remises, passage sous le plancher, événement, dates rouvertes par une annulation, séjours longs en basse saison, donnée périmée, prix de base trop bas ou trop haut, prix minimum PriceLabs sous le plancher.
- **Dossier de décision** : preuves numérotées et sourcées, arbre de diagnostic, hypothèses alternatives, options comparées (dont l'inaction), cascade du prix publié à la contribution, verdict d'audit règle par règle.
- **Arbitrage** : approuver, rejeter, différer ou retenir l'inaction. Les changements structurants (prix de base) exigent un commentaire et sont plafonnés.
- **Alertes d'exécution** : écriture en échec ou non confirmée, retour arrière raté, écart constaté chez PriceLabs.
</details>

<details>
<summary><b>Portefeuille et onboarding</b></summary>

- **Multi-propriétaires** : un espace isolé par propriétaire, qui regroupe propriétaires, logements et annonces par canal.
- **Création guidée d'un logement** en six étapes plein écran, reprise possible à tout moment : le logement, SuperHote, PriceLabs, règles de vente, coûts et seuils, vérification.
- **Coûts et seuils** pas à pas avec Inès : commissions relevées sur les réservations, ménage, taxe de séjour, charges fixes, crédit ou loyer, objectif. Il en sort des **planchers par canal et par durée de séjour**. Une réponse absente reste *inconnue*, jamais zéro.
- **Modèle économique versionné**, **Strategy Builder** (brouillon, comparaison, publication, retour arrière), **saisons** et **mapping des identifiants** PriceLabs, SuperHote, Airbnb et Booking.com confirmé par une personne.
- **Observation puis activation** : un logement ne devient actif qu'après une période d'observation (14 jours par défaut), des planchers validés et une checklist de qualité sans point bloquant.
</details>

<details>
<summary><b>Intégrations</b></summary>

- **PriceLabs**, moteur de prix : grille J+0 à J+90, marché, réglages et réservations relayées. Écriture du prix minimum, du prix de base et des prix datés après approbation, avec relecture de confirmation, journal d'idempotence et reçu. Elle est **fermée par défaut** et simulée sur les logements de démonstration.
- **SuperHote**, source de vérité des réservations et des montants facturés : jeton API en lecture seule, **webhooks signés** (HMAC, idempotents), rapprochement avec PriceLabs.
- **Airbnb et Booking.com** : promotions par procédure guidée avec preuve, registre des promotions et règles de cumul. Aucun robot sur les extranets.
- **Resend** pour les e-mails transactionnels, **Google** pour la connexion OpenID Connect.
</details>

<details>
<summary><b>IA et modèles de langage</b></summary>

- **Facultatif et avec vos clés** : Anthropic, OpenAI, Mistral, Agnes AI ou 1min.AI, chiffrées et jamais réaffichées. Le serveur ne détient aucune clé de modèle.
- **Routeur « le moins cher adapté »** : pour chaque tâche, il choisit le modèle qualifié le moins coûteux parmi vos fournisseurs, sous un plafond mensuel en euros. Un choix manuel par agent prime toujours.
- **Conversation avec chaque agent**, sur son périmètre de données, sans identité de voyageur.
- **Sans aucune clé**, l'agence fonctionne en mode déterministe : synthèses et réponses sont composées par règles.
- **L'IA ne calcule jamais vos montants** : calculs, planchers et garde-fous sont déterministes.
</details>

<details>
<summary><b>Mesure et reporting</b></summary>

- **Mesure d'impact** contre une référence figée avant l'action. Le résultat est positif, neutre, négatif ou non concluant : corrélation n'est pas causalité.
- **Rapport mensuel certifié** : aucun chiffre hors des métriques certifiées, export CSV et PDF, historique.
</details>

<details>
<summary><b>Sécurité et comptes</b></summary>

- **Connexion** par e-mail et mot de passe (vérifié contre les fuites connues), **passkeys** (WebAuthn) ou **Google** (OIDC, code + PKCE), jamais de liaison automatique sur l'e-mail.
- **Double authentification** par application (TOTP) ou passkey, avec codes de secours, et **obligatoire par rôle** si on le souhaite.
- **Membres de l'espace** invités par e-mail, sept rôles, dernier propriétaire protégé, droits contrôlés côté serveur sur chaque écriture.
- **Inscription neutre** qui ne révèle pas les adresses déjà inscrites, « Rester connecté » à jetons rotatifs, limitation de débit, en-têtes de sécurité.
- **Isolation entre propriétaires** dans le code et, en option, par Row Level Security PostgreSQL. **Coupe-circuits** pour couper l'écriture, les lectures ou la revue automatique.
</details>

<details>
<summary><b>Conformité et exploitation</b></summary>

- **RGPD** : inventaire, registre des traitements, durées de conservation. L'identité des voyageurs est pseudonymisée 3 ans après le départ ; l'export des données et la suppression du compte sont en libre-service.
- **Observabilité** : journaux JSON avec identifiant de requête et données personnelles masquées, page « Santé de la plateforme », alertes.
- **Sauvegardes chiffrées** quotidiennes et restauration testée en CI (RPO 24 h, RTO 8 h), **runbooks d'incident** pour chaque situation.
- **Application installable** (PWA) avec un **mode poche** sur téléphone : la décision d'abord, le raisonnement à la demande.
- **Démo publique en lecture seule**, sans compte.
</details>

## Les garde-fous

| Garde-fou | Principe |
|---|---|
| **Plancher économique protégé** | Calculé à partir des charges réelles, par canal et par durée de séjour. Aucune action en dessous. |
| **Cumul des remises calculé** | Promotions, remise à la semaine, dernière minute et commission : le prix réellement vendu est simulé. Une règle de cumul inconnue n'est jamais devinée. |
| **Une hypothèse à la fois** | Variation bornée, nombre de nuits plafonné, période d'observation et plan de retour arrière. |
| **Veto indépendant** | L'auditeur ne dépend pas de la direction et son contrôle par règles n'utilise aucun modèle de langage. |
| **Une donnée absente reste inconnue** | Jamais un zéro, jamais une valeur supposée. Les estimations provisoires sont signalées dans les dossiers. |

## Aperçu

Captures réelles de l'application, sur le jeu de démonstration.

<table>
  <tr>
    <td width="50%"><img src="landing/assets/shots/desktop-opportunites.webp" alt="File des opportunités sur ordinateur"></td>
    <td width="50%"><img src="landing/assets/shots/desktop-logement.webp" alt="Fiche d'un logement sur ordinateur"></td>
  </tr>
  <tr>
    <td align="center"><sub>File des opportunités, classée par valeur, urgence et risque</sub></td>
    <td align="center"><sub>Fiche d'un logement</sub></td>
  </tr>
</table>

<p align="center">
  <img src="landing/assets/shots/mobile-opportunites.webp" alt="Opportunités sur téléphone" width="30%">
  &nbsp;
  <img src="landing/assets/shots/mobile-dossier.webp" alt="Dossier de décision en mode poche sur téléphone" width="30%">
  <br><sub>Sur téléphone, le mode poche montre la décision d'abord</sub>
</p>

## Architecture

Un **monolithe modulaire TypeScript** dans un seul conteneur applicatif, simple à exploiter par une seule personne sur un VPS : Next.js (App Router) et PostgreSQL, sans file de messages ni cache externe. La revue est planifiée dans le processus.

Le **schéma interactif** détaille les composants, les couches internes et les flux, avec un zoom qui révèle le détail : **[ouvrir le schéma](https://rostand-dev.github.io/fable-agence-revenue-management/architecture/)**.

[![Vue d'ensemble de l'architecture NuitSignal : composants et flux d'échange](docs/architecture/apercu.jpg)](https://rostand-dev.github.io/fable-agence-revenue-management/architecture/)

| Couche | Technologies |
|---|---|
| Interface | Next.js 16 (App Router, actions serveur), React 19, Design System NuitSignal, PWA |
| Domaine | TypeScript strict, Zod, moteur déterministe sans entrée-sortie |
| Données | PostgreSQL 19, Drizzle ORM, 54 migrations SQL rejouables, Row Level Security optionnelle |
| Sécurité | `openid-client`, `@simplewebauthn`, `jose`, AES-256-GCM pour les secrets au repos |
| Qualité | Vitest, Playwright, GitHub Actions, Dependabot |
| Déploiement | Docker Compose sur Coolify, previews par pull request |

```
src/lib/engine/        moteur déterministe : économie, métriques, détection, audit, machine à états
src/lib/agents/        registre des postes, périmètres de données, passerelle et routeur LLM
src/lib/services/      revue, rythme et planificateur, décisions, exécution, mesure, rapports
src/lib/integrations/  clients PriceLabs et SuperHote, traduction testée sur des réponses réelles
src/db/                schéma et accès PostgreSQL (migrations dans drizzle/)
src/app/               écrans, actions serveur et API REST
landing/               site vitrine statique (nginx), déployé à part
```

Décisions d'architecture : [ADR-011, authentification](docs/architecture/adr-011-authentification.md). Écarts assumés par rapport au blueprint : pas de NestJS, Redis ni BullMQ, et Drizzle à la place de Prisma, pour tenir dans un seul service.

## Qualité

Chaque pull request passe la CI avant d'être fusionnée dans `main` :

- **Typecheck et tests** : tests unitaires du moteur, cas dorés des agents, contrôle statique qu'aucun agent n'importe de module d'écriture.
- **Tests base de données** sur un PostgreSQL 19 jetable, avec des tentatives d'accès croisés entre propriétaires et chaque migration rejouée deux fois (idempotence).
- **Tests E2E Playwright** dans un vrai navigateur, sur bureau et sur mobile (390 et 360 px), en quatre morceaux parallèles : aucune page ne doit défiler horizontalement.
- **Build** et audit des dépendances. La **sauvegarde et restauration** (chaîne complète) et le **site vitrine** sont rejoués dès que leurs fichiers changent, et à chaque push sur `main`.
- **Test de fumée** sur la preview Coolify de chaque PR.

<p>
<img src="https://img.shields.io/badge/fichiers%20de%20tests-241-2563EB" alt="241 fichiers de tests unitaires et base de données">
<img src="https://img.shields.io/badge/sc%C3%A9narios%20E2E-82-7C3AED" alt="82 fichiers de scénarios E2E">
<img src="https://img.shields.io/badge/largeurs%20test%C3%A9es-bureau%20%C2%B7%20390%20%C2%B7%20360%20px-16A34A" alt="Largeurs testées : bureau, 390 et 360 px">
</p>

## Démarrage rapide

Prérequis : Node.js 22 ou plus récent et PostgreSQL 19 (en local, un ancien volume Docker `nuitsignal-db` en 16 n'est plus utilisé : le compose crée `nuitsignal-db-19`, base vide).

```bash
git clone https://github.com/rostand-dev/fable-agence-revenue-management.git
cd fable-agence-revenue-management
cp .env.example .env        # renseigner DATABASE_URL et APP_SECRET ; en local, SIGNUP_EMAIL_CONFIRMATION="false"
npm install
npm run dev                 # les migrations s'appliquent au démarrage
```

Ouvrez `http://localhost:3000` et créez un compte, puis installez les deux logements de démonstration dans **Paramètres › Démonstration** : la première revue s'exécute sur ce jeu de données. Aucune clé PriceLabs, SuperHote ou IA n'est nécessaire pour essayer. Avec la confirmation par e-mail activée et sans Resend, le lien de confirmation s'affiche dans le terminal.

| Commande | Rôle |
|---|---|
| `npm test` | Tests unitaires (moteur, planchers, cumul, cas dorés, machine à états) |
| `npm run test:db` | Tests sur PostgreSQL (isolation, migrations, services) |
| `npm run e2e` | Parcours de bout en bout dans Chrome, bureau et mobile |
| `npm run typecheck` | Vérification des types |
| `npm run fake:pricelabs` · `npm run fake:oidc` | Faux PriceLabs et faux fournisseur Google pour développer sans compte réel |

Le déploiement sur Coolify (Docker Compose), la démo publique, les sauvegardes et chaque variable d'environnement sont décrits dans le **[guide technique](docs/guide-technique.md)**.

## Documentation

| Sujet | Document |
|---|---|
| Fonctionnement détaillé, sécurité, variables, déploiement | [Guide technique et d'exploitation](docs/guide-technique.md) |
| Moteur, métriques et économie | [Épic 5](docs/epic-5-metrics-economics.md) · [Épic 6](docs/epic-6-decision-engine.md) · [Dictionnaire des montants](docs/dictionnaire-montants.md) |
| Agents et routeur LLM | [Épic 7](docs/epic-7-agents-ia.md) · [Routeur LLM](docs/routeur-llm.md) |
| Interface de décision | [Épic 8](docs/epic-8-interface-decision.md) |
| Intégrations | [Ingestion SuperHote](docs/epic-3-ingestion-superhote.md) · [Instantanés PriceLabs](docs/epic-4-pricelabs-snapshots.md) · [Exécution PriceLabs](docs/epic-9-execution-pricelabs.md) · [Capacités réelles](docs/capacites-integrations.md) |
| Promotions | [Promotion Manager](docs/epic-10-promotion-manager.md) · [Règles de cumul](docs/regles-de-cumul.md) |
| Mesure et reporting | [Épic 11](docs/epic-11-experiments-reporting.md) |
| Exploitation | [Runbooks d'incident](docs/runbooks/README.md) · [Sauvegardes](docs/sauvegardes.md) · [Observabilité](docs/observabilite.md) · [Test de charge](docs/test-de-charge.md) |
| RGPD | [Dossier RGPD](docs/rgpd/) |
| Design | [Design System NuitSignal](design-system/DESIGN.md) |

## Statut

Les **64 user stories du Blueprint produit et technique V1** sont implémentées. L'application est éprouvée en conditions réelles sur des logements pilotes branchés sur PriceLabs et SuperHote, avant une ouverture plus large.

## Licence

Distribué sous licence [Apache 2.0](LICENSE).
