# Épic 8 — Interface de décision

Blueprint E8 : US-080 (tableau de bord portefeuille), US-081 (espace logement à 90 jours), US-082 (boîte d'opportunités classée par priorité), US-083 (revue d'action : cascade, plancher, audit), US-084 (approbation et rejet selon les rôles), US-085 (chronologie et journal d'audit). Ce document est le plan d'implémentation et la référence fonctionnelle de l'épic ; chaque US le complète.

**Point de départ (fin d'épic 7).** Le cockpit sait déjà classer les dossiers (`/`), instruire un dossier (`/dossier/[code]`), suivre une action de l'approbation à la mesure, afficher l'historique et le journal d'audit (`/historique`) et présenter un logement en onglets (`/logements/[id]`). L'épic 8 ne reconstruit pas ces écrans : il comble l'écart entre eux et les critères du blueprint (§15) et ajoute ce qui manquait (droits par rôle, tableau de bord, filtres, chronologie unifiée).

## Principes de l'épic

1. **Le serveur décide, l'écran suit.** Un droit est vérifié par le service (et donc par l'API) ; l'écran ne propose que ce que le serveur accepterait.
2. **Aucun chiffre sans source.** Un indicateur inconnu garde son qualificatif (« inconnu », « non chiffrable »), jamais un zéro.
3. **Aucune régression des décisions** : les golden cases (`review-golden.test.ts`) et la suite E2E complète sur trois largeurs (bureau, 390 et 360 px) restent verts à chaque étape.
4. **Mobile d'abord** : chaque écran est vérifié sans débordement horizontal à 390 et 360 px.

## Ordre d'implémentation et dépendances

| Ordre | US | Pourquoi à cette place |
|---|---|---|
| 1 | **US-084** Approbation/rejet selon les rôles | Fondation : les boutons de la boîte d'opportunités (US-082) et de la revue d'action (US-083) dépendent des droits. Les introduire d'abord évite de retoucher ces écrans. |
| 2 | **US-083** Revue d'action | Écran de décision, appelé depuis la boîte et le tableau de bord. Il fixe les composants de présentation (cascade, plancher, règles d'audit). |
| 3 | **US-082** Boîte d'opportunités | Filtres et cartes ; ses filtres (« à approuver », « urgent »…) sont les cibles des liens du tableau de bord. |
| 4 | **US-085** Chronologie et journal d'audit | Le journal sert de chronologie aux fiches action et logement (US-081). |
| 5 | **US-081** Espace logement à 90 jours | Réutilise la chronologie (onglet Historique) et les liens vers dossiers et snapshots. |
| 6 | **US-080** Tableau de bord portefeuille | Dernier : il agrège et relie tout le reste (opportunités, actions en attente, santé des intégrations, KPI). |

**Garde-fous de non-régression** : `review-golden.test.ts` inchangé, suites unitaires et base de données complètes, E2E complet sur trois largeurs, couverture d'audit (`coverage.test.ts`).

## Décisions prises pendant l'épic (à relire)

- **Rôles** : ceux du blueprint (§16.1) — administrateur, revenue manager, analyste, opérateur OTA, propriétaire du bien (lecture), auditeur — plus **« propriétaire du compte » (`OWNER`)**, rôle historique de tous les comptes existants, qui garde **tous** les droits : aucun compte existant ne perd quoi que ce soit.
- **Rôle inconnu = lecture seule** : une valeur absente de la liste en base ne donne jamais de droit.
- **Pas d'écran de gestion des rôles dans cet épic** : le rôle est une colonne de `users`. Sur Staging, un rôle se change en base (voir US-084). Une gestion d'équipe (invitations) est une US à part.
- **Périmètre des droits** : le circuit de décision et la lecture du journal. Les réglages (clés, coûts, intégrations) ne sont pas encore soumis aux rôles. *Depuis : la suppression d'un logement exige le droit `property.delete` (propriétaire du compte et administrateur seulement) ; elle n'apparaît pas dans la matrice ci-dessous, qui décrit l'épic 8. Depuis aussi : toutes les autres écritures exigent `property.manage` (logements) ou `workspace.manage` (réglages de l'espace, dont la réinstallation de la démonstration) ; voir [le guide technique](guide-technique.md) et `src/lib/rights-catalog.ts`.*

## US-084 — Approbation et rejet selon les rôles

**Ce qui change**
- **Matrice des droits `src/lib/rbac.ts`** (module pur, testé) : six droits — décider (approuver, rejeter, différer, rouvrir), exécuter par écriture PriceLabs ou tâche interne, appliquer une procédure manuelle, vérifier, revenir en arrière, lire le journal d'audit.

  | Rôle | Décider | Exécuter API/interne | Procédure manuelle | Vérifier | Retour arrière | Journal |
  |---|:-:|:-:|:-:|:-:|:-:|:-:|
  | Propriétaire du compte, Administrateur, Revenue manager | oui | oui | oui | oui | oui | oui |
  | Opérateur OTA | non | non | oui | oui | non | non |
  | Analyste, Propriétaire du bien | non | non | non | non | non | non |
  | Auditeur | non | non | non | non | non | oui |

  (Le journal est lisible par le propriétaire du compte, l'administrateur, le revenue manager et l'auditeur.)
- **Application côté serveur** : `approve`, `reject`, `defer`, `reopen`, `execute`, `verify`, `rollback` (`services/decisions.ts`) refusent avant tout changement d'état (`ForbiddenError`). L'API REST et les actions serveur passent par ces mêmes services.
- **Refus tracé** : un refus écrit un événement `access.denied` (famille « Accès » du journal) avec le rôle et le droit demandé, jamais le contenu de la demande (commentaire).
- **Écrans** : boîte d'opportunités, fiche dossier et historique n'offrent que ce que le rôle permet ; à la place, un bandeau « Lecture seule » nomme le rôle et dit à qui revient la décision. Paramètres › Compte & sécurité affiche « Vos droits ».
- **API REST** (blueprint §13.1) : `POST /api/v1/opportunities/{id}/approve` (`{ candidate, comment }`) et `POST /api/v1/opportunities/{id}/reject` (`{ comment }`). Codes : 200, 400 saisie invalide, 401, 403 droits insuffisants ou origine étrangère, 404, 409 dossier plus ouvert. Mêmes règles que l'écran : option rejetée par l'auditeur impossible, commentaire exigé pour une option à risque élevé ou critique, à valider, ou exécutable d'un playbook à validation du propriétaire (voir epic 6). `GET /api/audit-events` répond 403 aux rôles sans droit de lecture.
- **Erreurs typées** : `DecisionError` porte un `kind` (`CONFLICT`, `VALIDATION`, `NOT_FOUND`, `FORBIDDEN`) ; les messages affichés ne changent pas.
- **Staging (Coolify)** : **aucune migration, aucune variable d'environnement.** Tous les comptes existants ont déjà le rôle `OWNER` (valeur par défaut de la colonne `users.role`) et gardent tous leurs droits. Pour tester un autre rôle : `update users set role = 'ANALYST' where email = '…';` (valeurs : `TENANT_ADMIN`, `REVENUE_MANAGER`, `ANALYST`, `OTA_OPERATOR`, `OWNER_VIEWER`, `AUDITOR`), puis se reconnecter est inutile : le rôle est relu à chaque requête.

**Limites connues** : pas d'écran de gestion des rôles ni d'invitation d'utilisateurs ; « Relancer la revue » restait ouvert à tous les rôles (il exige désormais le droit de décider) ; les réglages n'étaient pas soumis aux rôles (corrigé depuis, voir « Périmètre des droits »).

**Tests** : unitaires (`rbac.test.ts` : matrice, rôle inconnu, messages), base de données (`rbac.db.test.ts` : refus par rôle sans changement d'état, refus consigné sans fuite du commentaire, opérateur OTA manuel seulement, revenue manager et propriétaire du compte inchangés, API 401/400/403/404/409/200, origine étrangère, journal 403), E2E navigateur (`e2e/droits-roles.spec.ts`, bureau/390/360 : analyste en lecture seule sur la boîte, le dossier, l'historique et Réglages, refus 403 de l'API, auditeur lecteur du journal, revenue manager inchangé), non-régression (suites complètes, golden inchangé).

**Après relecture** : la revue manuelle et la réinstallation de la démonstration exigent aussi le droit de décider (la seconde supprime des dossiers) ; le droit est contrôlé avant la validation du corps de requête (403 quel que soit le corps) ; l'identifiant écrit dans un refus est tronqué à 64 caractères. L'opérateur OTA peut vérifier toute action exécutée (relecture indépendante, RACI §2.2).

## US-083 — Action Review : cascade, planchers, promotions empilées, audit

**Point de départ** : la fiche dossier avait déjà la cascade chiffrée en tableau (actuel / proposé / écart), les bornes, les règles d'audit par option, les jauges de confiance et de risque, le plan de retour arrière, le commentaire obligatoire pour une option à risque élevé ou à valider, et les boutons Approuver / Rejeter. Manquaient la cascade en barres (« waterfall »), la position du prix face aux planchers, la lecture des promotions empilées et la trace d'audit du dossier.

**Ce qui change**
- **Cascade du revenu net en barres** (`components/Waterfall.tsx`, géométrie pure et testée dans `engine/waterfall.ts`) : une ligne par étape, du prix publié à la contribution, pour la situation actuelle et pour l'option. Le montant est toujours écrit en toutes lettres ; la barre est décorative (le sens ne dépend pas de la couleur). Une cascade qui ne se referme pas sur la contribution est signalée.
- **Jauge des planchers** : prix vendu par nuit, actuel et proposé, sur un même axe avec le plancher absolu et le plancher stratégique, et une phrase (« sous le plancher absolu », « entre les deux », « au-dessus »).
- **Promotions empilées** : ordre d'application, montant retiré à chaque étape, remise cumulée face au plafond de la stratégie.
- **Traçabilité** : événements du journal d'audit du dossier et de son action, du plus ancien au plus récent, avec lien vers le journal complet ; réservée aux rôles qui lisent le journal (US-084).
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement.

**Tests** : unitaires (`waterfall.test.ts` : géométrie, fermeture, contribution négative, jauge), E2E navigateur (`e2e/revue-action.spec.ts`, bureau/390/360 : cascade, planchers, promotions, barres dans leur piste, traçabilité, sans débordement), non-régression (suites complètes, golden inchangé).

## US-082 — Boîte d'opportunités classée par priorité

**Plan.** La boîte classe déjà par veto puis priorité. Il manque la capacité de s'y retrouver quand le portefeuille grossit, et les cibles de filtres que le tableau de bord (US-080) reliera.

- Logique pure `src/lib/inbox.ts` (testée) : filtres combinables par URL (`f` statut, `p` logement, `pb` playbook, `u` urgence), tri (`s` : priorité, impact, séjour le plus proche).
- Le **rang de priorité** reste celui du classement complet des situations ouvertes : filtrer ne renumérote jamais (« #3 » reste « #3 »).
- Urgence : séjour en cours ou commençant dans les 14 jours, jamais un séjour terminé (`urgent`) ; veto (`veto`) ; validation renforcée = verdict NEEDS_HUMAN, comme le badge de la carte (`renforcee`). Tri par impact : les non chiffrables en dernier ; tri par séjour : les séjours terminés en dernier. La synthèse en tête de page reste globale, hors filtres.
- Écran : filtres en liste déroulante accessibles (mobile), compteur de résultats, bouton « Réinitialiser », état vide qui distingue « aucun résultat avec ces filtres » de « rien à arbitrer ».
- Aucune migration, aucune variable d'environnement. Les paramètres d'URL inconnus sont ignorés (jamais d'erreur).
- Tests : unitaires (filtres, tri, rang stable, paramètres invalides), E2E 3 viewports (filtrer, réinitialiser, pas de débordement horizontal).

## US-085 — Chronologie et journal d'audit

**Plan.** Le journal en ajout seul, ses familles, la pagination par curseur, la trace du dossier (US-083) et le droit `audit.read` (US-084) existent. Reste à rendre le journal exploitable quand il grossit.

- `listAuditEvents` gagne la période (`from`/`to`, jours UTC inclusifs, jour invalide ignoré) et l'auteur (`actorKind` : personne `user:`, agent `agent:`, système = le reste), combinables avec la famille et l'objet.
- API `GET /api/audit-events` : `from`, `to`, `actor` validés (400 explicite), toujours réservée à `audit.read`, toujours bornée au propriétaire de la session.
- Page Historique : formulaire GET (dates + auteur) conservant la famille et la pagination ; dates inversées remises dans l'ordre ; état vide qui n'affirme pas qu'« il ne s'est rien passé ».
- Aucune migration (le journal reste intact, index existants suffisants), aucune variable d'environnement.
- Tests : unitaires (jours valides), base de données (bornes de période, auteurs, étanchéité entre propriétaires), E2E 3 viewports (filtres, vide, réinitialisation, API).

## US-081 — Espace logement à 90 jours

**Plan.** La fiche logement a déjà ses onglets (vue d'ensemble, calendrier 90 jours, stratégie, économie, canaux, données). Il manque la lecture synthétique de l'horizon D+90 et la chronologie du logement.

- `src/lib/engine/horizon.ts` (pur, testé) : synthèse de l'horizon (nuits réservées / bloquées / libres, taux d'occupation des nuits vendables, nuits touchées par un dossier ouvert, dont veto, nuits libres au prix inconnu — jamais comptées comme nulles). Affichée en tête de l'onglet « 90 jours ».
- Onglet **Historique** : chronologie du logement = journal d'audit du logement, de ses dossiers et de ses actions (`propertyAuditTrail`, 50 derniers, plus récent d'abord) ; réservé à `audit.read` comme le journal, message de rôle sinon. Liens vers les dossiers.
- Aucune migration, aucune variable d'environnement. Isolation du propriétaire par la requête et le test.
- Tests : unitaires (synthèse), base de données (chronologie : mélange logement/dossier/action, autre logement exclu, autre propriétaire exclu), E2E 3 viewports (synthèse visible, onglet Historique, rôle sans droit, aucun débordement).

Après relecture (US-081) : « nuits libres au prix inconnu » se calcule sur le prix réellement affiché (canal choisi compris) ; la synthèse et les codes de dossiers ne sont calculés que pour l'onglet qui les affiche ; dette notée : le triple OR de `propertyAuditTrail` pourrait devenir trois sélections `UNION ALL` bornées si le journal devient très volumineux.

## US-080 — Tableau de bord portefeuille

**Plan.** Dernière brique : une page `/portefeuille` qui agrège et relie tout le reste, sans rien recalculer qui existe déjà ailleurs.

- `src/lib/portfolio-summary.ts` (pur, testé) : totaux des dossiers ouverts (veto, séjours urgents, validation renforcée, garde-fous) en réutilisant les critères de la boîte d'opportunités (`src/lib/inbox.ts`), actions en attente (à exécuter, à vérifier, en échec), lignes par logement triées (veto, urgence, volume, nom). Un dossier d'un logement inconnu n'entre jamais dans les totaux.
- Les chiffres « À décider » et ceux des lignes par logement sont des liens vers la liste qui les détaille : `/?u=veto`, `/?u=urgent`, `/?u=renforcee`, `/?p=<logement>`, fiche logement, dossier de l'action.
- Occupation des 3 derniers mois complets, calculée logement par logement puis sommée (jamais sur les réservations mélangées) ; logements en saisie et sans historique exclus ; « inconnue » sans historique, jamais 0 %. Revenu net et Net RevPAN du portefeuille (ajout) : sur la même période et les mêmes logements que l'occupation (les trois derniers mois complets, période écrite en toutes lettres sur chaque tuile et en pied de section). `portfolioNet` (`portfolio-summary.ts`) appelle `computeKpi` de `metrics/kpi.ts` logement par logement sur toute la période, puis additionne les centimes et les nuits disponibles : Net RevPAN = revenu net total ÷ nuits disponibles totales, jamais une moyenne de moyennes. Net partiel (commission inconnue sur certaines nuits vendues) : revenu net affiché « · partiel », Net RevPAN « — » (comme `Kpi.netRevpanCents`, null tant que le net n'est pas complet) ; commission inconnue partout, aucune nuit vendue ou aucun historique : « — » avec l'explication, jamais 0 €. Colonne « Revenu net · 3 mois » par logement dans le classement (version complète seulement). Mode poche inchangé : il garde l'état, les compteurs et la tendance par logement, un montant n'aidant pas à décider vite. Termes du glossaire : « Revenu net » et « RevPAR / RevPAN » (alias « Net RevPAN »), liés par `Term` comme dans le bilan.
- Santé des intégrations SuperHote et PriceLabs (état, coupe-circuit, dernière synchronisation, erreurs d'ingestion).
- Navigation : entrée « Tableau de bord » dans « Poste de travail », hors barre basse mobile (accessible par « Plus ») pour ne pas surcharger l'écran de 360 px. La boîte d'opportunités reste la page d'accueil.
- Lecture seule : aucune mutation, donc aucune entrée d'audit ; accessible à tous les rôles.
- Aucune migration, aucune variable d'environnement.
- Tests : unitaires (agrégation), E2E 3 viewports (sections, cohérence avec la boîte, liens, navigation, débordement ; revenu net : période affichée, cohérence tuile / colonne, logement sans historique « — »). `tableau-de-bord` n'est plus dans SANS_360 (`e2e/couverture.ts`).

Après relecture (US-080) : occupation recalculée par logement (bug de dénominateur corrigé, test à deux logements), « inconnue » sans historique ; tuiles en lien stylées comme les autres ; listes plafonnées signalées (« et N autres », bandeau au-delà de 200 dossiers). Dette notée : les réservations du propriétaire sont chargées en mémoire (même motif que la page Logements) — à borner par fenêtre de dates si le portefeuille grossit.
