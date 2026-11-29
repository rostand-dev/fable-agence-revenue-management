# Épic 5 — Metrics & Economics

Blueprint §3 (principes 5 et 7), §7.2–7.3 (signaux, fenêtres), §8.2 (formules), §8.3 (Economic Floor), §8.4 (Discount Stack Simulator), §13.1 (`GET /v1/properties/{id}/performance`), §17.1 (tests déterministes), §20.1 (Gate A : réconciliation ±1 %). Ce document est le plan d'implémentation et la référence fonctionnelle de l'épic ; chaque US le complète.

**Point de départ (fin d'épic 4).** Le moteur calcule déjà des KPI mensuels (`monthlyKpis`), des fenêtres d'occupation (`windowStats`), des planchers (`floorGrid`) et une cascade de remises (`simulateStack`), mais : les KPI partent des réservations et comptent une commission inconnue comme nulle (net surévalué) ; il n'existe ni pickup ni pacing historique ; les planchers n'ont pas de dimension saison ; le simulateur chiffre sans expliquer chaque étape ni comparer au plancher ; aucun test ne vérifie la réconciliation des chiffres à ±1 % sur un échantillon de référence. L'épic 5 formalise ces cinq briques en modules purs et testés, branchés sur les nuits (`reservation_nights`) de l'épic 3 et sur les snapshots de l'épic 4.

## Ordre d'implémentation et dépendances

| Ordre | US | Pourquoi à cette place |
|---|---|---|
| 1 | **US-050** KPI canoniques | Socle : tout le reste lit des KPI par nuit, avec la règle « inconnu ≠ zéro ». |
| 2 | **US-051** Pickup et pacing | Réutilise les nuits et les fenêtres de l'US-050 ; ajoute la dimension « date de réservation ». |
| 3 | **US-052** Economic Floor canal × LOS × saison | Indépendant des KPI mais nécessaire au simulateur : l'US-053 compare le net simulé au plancher de la bonne saison. |
| 4 | **US-053** Discount Stack Simulator explicable | Consomme les planchers saisonniers (US-052) et les règles de cumul (US-003). |
| 5 | **US-054** Réconciliation ±1 % | Dernière : vérifie de bout en bout les quatre US précédentes sur un échantillon de référence et verrouille la non-régression. |

## US-050 — KPI canoniques

**Ce qui change**
- **Module pur `src/lib/metrics/kpi.ts`** : `computeKpi(période, nuits vendues, nuits bloquées)` calcule occupation, ADR, Net ADR, RevPAN (brut) et Net RevPAN selon le blueprint §8.2. Période toujours explicite : nuits du `from` inclus au `to` exclu (jamais plus de 800 jours).
- **Calcul par nuit**, en centimes entiers additionnés sans arrondi ; l'arrondi n'intervient qu'à la dernière division. La somme de n'importe quelle découpe de période (mois, fenêtres) égale exactement le total.
- **Inconnu ≠ zéro** (blueprint §3, principe 7). Une commission inconnue exclut la nuit du NET (elle reste dans le brut et l'occupation) et le statut du net le dit : `COMPLETE`, `PARTIAL`, `UNKNOWN` ou `NONE` (aucune nuit vendue : le net est alors un vrai zéro). Le Net ADR est calculé sur les nuits dont la commission est connue (sans biais). Le **Net RevPAN est `null` tant que le net n'est pas complet** : un chiffre partiel serait sous-évalué.
- **Nuits bloquées** par le propriétaire : non disponibles à la vente. Une nuit à la fois vendue et bloquée compte comme vendue. Une double réservation est signalée (`overlappingNights`) et jamais corrigée en silence.
- **`monthlyKpis` délègue au module** (formes de sortie inchangées pour les écrans). **Changement de fond** : une commission inconnue n'est plus comptée comme nulle (ce qui surévaluait le revenu net) ; la nuit sort du net et le mois est signalé `netIncomplete`. La fiche du logement affiche alors « net connu pour X % des nuits » et un Net RevPAN « inconnu » ; le bilan mensuel affiche un bandeau « Revenu net partiel ».
- **Service `getPerformance`** et **API `GET /api/v1/properties/{id}/performance`** (lecture seule, session obligatoire, isolée par locataire, `Cache-Control: no-store`). Sans paramètre : les 12 derniers mois civils complets, le détail mensuel et les cinq fenêtres à venir (D+0–7, D+8–14, D+15–30, D+31–60, D+61–90). `?months=N` (1 à 24) ou `?from=AAAA-MM-JJ&to=AAAA-MM-JJ` (période libre). Les nuits bloquées sont lues dans les réservations de blocage et dans le calendrier lu.
- Dictionnaire des montants mis à jour (`docs/dictionnaire-montants.md` régénéré) : `grossRevpanCents` ajouté, réserves sur le net corrigées.
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement nouvelle.

**Limites connues** : l'occupation à venir ne compare pas encore au marché (c'est le rôle des fenêtres de `windowStats`, US-051) ; un frais de paiement absent compte pour 0 sans signal (seule la commission décide si le net est connu, Airbnb n'ayant pas de frais de paiement) ; la taxe de séjour n'est pas retirée par ce module (le montant d'hébergement est pris tel que stocké, voir le dictionnaire).

**Tests** : unitaires (`kpi.test.ts` : cas calculé à la main, blocages, net partiel/inconnu/nul, double réservation, bornes, mois bissextile, répartition des centimes, 5 jeux aléatoires reproductibles qui vérifient l'additivité exacte et les bornes), base (`performance.db.test.ts` : 12 mois, période libre, blocages du calendrier, isolation locataire, bornes, validation des paramètres), E2E navigateur (API et fiche du logement, bureau, mobile 390 et 360 px, sans débordement).

## US-051 — Pickup et pacing par horizon

**Ce qui change**
- **Module pur `src/lib/metrics/pace.ts`** sur les cinq fenêtres canoniques (D+0–7, D+8–14, D+15–30, D+31–60, D+61–90).
- **Pickup 1, 3, 7 et 14 jours** : nuits de la fenêtre dont la réservation date des N derniers jours civils, aujourd'hui compris. Les **annulations** des mêmes jours sont données à part (`cancelled`), jamais retranchées en silence. Elles viennent de l'historique `reservation_changes` : une annulation compte tant que la réservation n'a pas été réactivée depuis.
- **Pacing** : occupation déjà réservée de la fenêtre, comparée à la même fenêtre 52 semaines plus tôt, au même délai avant le séjour (nuits réservées à la date de comparaison). Écart en points ; `AHEAD` / `ON_TRACK` / `BEHIND` au-delà de ±5 points. **Sans historique d'un an, le statut est `UNKNOWN`** avec sa raison (`NO_HISTORY`, `HISTORY_TOO_SHORT`, `NO_AVAILABILITY`) : jamais « dans la cible » par défaut.
- **API `GET /api/v1/properties/{id}/pace`** (lecture seule, session, isolée par locataire). **Fiche du logement** : deux colonnes ajoutées au tableau « Rythme de réservation » (Pickup 7 j, Face à l'an dernier).
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement.

**Choix de conception** : une annulation est datée de son enregistrement chez nous (lecture), pas de la date indiquée par la source ; elle reste comptée tant que la réservation n'est pas remise en vigueur, même si un évènement ultérieur la modifie ; le pacing exige que l'historique couvre aussi les nuits comparées (première nuit connue au moins aussi ancienne que la fenêtre de l'an dernier). Écarts de 5 points arrondis avant comparaison.

**Limites connues** : les blocages du calendrier lu n'existent qu'à partir d'aujourd'hui, la disponibilité de l'an dernier peut donc être surévaluée ; une réservation annulée n'a plus de nuits, donc le « même jour l'an dernier » est sous-évalué des annulations tardives ; les annulations ne sont connues que depuis la mise en route de l'ingestion SuperHote ; sur un logement dont l'historique a moins d'un an, le pacing reste inconnu (pickup disponible).

**Tests** : unitaires (`pace.test.ts` : bornes du pickup, annulations, avance/cible/retard, réservation faite après la date de comparaison, historique court, blocages, fenêtres jointives), base (`pace.db.test.ts` : pickup par fenêtre, pacing, annulations avec réactivation, isolation locataire), E2E (API et tableau, bureau, mobile 390 et 360 px).

## US-052 — Plancher économique par canal × durée × saison

**Ce qui change**
- **Saisons facultatives dans le modèle économique** (`economics.seasons`, JSON : aucune migration). Une saison = nom, dates `MM-JJ` récurrentes chaque année (bornes incluses, une saison peut courir de fin d'année à début d'année), et une couverture des charges fixes par nuit. Au plus 8 saisons, sans chevauchement (29 février compris), jamais sous le seuil de dérangement du logement. Hors saison, la valeur de base s'applique.
- **Plancher absolu constant, plancher stratégique saisonnier** : le seuil de dérangement ne varie jamais ; seule la couverture des charges fixes change par saison. Module pur `src/lib/engine/seasons.ts` : `parseSeasons`, `seasonOn`, `strategyContributionOn`, `strategyFloorOn(modèle, canal, nuits, date)`, `seasonalFloorGrid` (grille canal × 2/7/28 nuits, avec le plancher stratégique de chaque saison). Modèle incomplet : erreur explicite, jamais un plancher inventé.
- **Empreinte des planchers** (validation humaine, US-024) : sans saison, elle est identique à celle d'avant (les validations existantes restent valables). Avec des saisons, la grille saisonnière entre dans l'empreinte : ajouter, modifier ou retirer une saison rend la validation « à valider de nouveau ».
- **Saisie** : page `/logements/{id}/saisons` (formulaire responsive, virgule décimale acceptée) et **API** `PUT /api/v1/properties/{id}/economics/seasons` (`{ "seasons": [...] }`, liste vide = aucune saison, contrôle d'origine, session obligatoire). Chaque changement crée une **version du modèle économique** (US-022, détail par saison) et une entrée d'audit. Logement de démonstration : refusé.
- **Lecture** : `GET /api/v1/properties/{id}/economics/floors` (saisons, grille avec plancher stratégique par saison, `complete` et `missing` si le modèle est incomplet). L'onglet économie du logement et la page de validations affichent le plancher de chaque saison sous la grille.
- Le parcours « Coûts et seuils » **conserve** les saisons ; il refuse un nouveau seuil de dérangement qui passerait au-dessus d'une saison (message clair, rien n'est écrit).
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement.

**Limites connues** : une saison s'exprime en dates récurrentes (pas d'année) ; le plancher saisonnier est consommé par l'auditeur, la détection et le simulateur (US-053). Le dossier d'opportunité affiche encore le plancher de base dans son encadré de bornes.

**Tests** : unitaires (`seasons.test.ts` : dates, chevauchements dont nouvel an et 29 février, bornes, plancher calculé à la main, empreinte inchangée sans saison, versions), base (`seasons.db.test.ts` : version et audit, validation périmée puis rétablie, refus, cloisonnement, parcours des coûts), E2E (`e2e/seasons.spec.ts` : saisie, API, 401/403/400/404, bureau, mobile 390 et 360 px).

## US-053 — Discount Stack Simulator explicable

**Ce qui change**
- **Module pur `src/lib/engine/simulator.ts`** (`simulate`) au-dessus de `simulateStack` : ordre canonique prix publié → remise de durée → promotions du canal (appliquées l'une après l'autre sur le montant restant, jamais additionnées) → commission → frais de paiement → coûts.
- **Chaque étape est expliquée en une phrase** (d'où vient le montant, avec les chiffres). La cascade **se referme exactement sur la contribution** (`reconciles`, invariant testé sur 200 jeux reproductibles).
- **Verdict** `OK`, `WARN` (sous le plancher stratégique), `NEEDS_HUMAN` (règle de cumul inconnue d'après le registre US-003, ou registre des promotions non vérifié depuis plus de 7 jours) ou `REJECT` (sous le plancher absolu ou cumul au-delà du plafond de la stratégie). Un rejet l'emporte, puis la décision humaine. Une règle inconnue n'est jamais devinée.
- **Plancher de la saison du séjour** (US-052) : le plancher stratégique est celui de la saison des nuits simulées (le plus exigeant si le séjour en traverse plusieurs) ; le plancher absolu ne varie pas. Le même calcul est maintenant utilisé par l'auditeur (`STRATEGY_FLOOR`, avec la saison dans le message) et par la détection (PB de plancher et de cumul), au lieu de la valeur de base.
- **API `GET /api/v1/properties/{id}/simulate?channel=&nights=&price=&from=&los=&promo=TYPE:%`** (lecture seule, session, isolée par locataire, `no-store`) : `price` est le prix publié par nuit sur le canal, en centimes, majoration comprise. Erreurs lisibles : 400 si le modèle est incomplet, le canal non déclaré ou le plafond de cumul inconnu ; 404 hors espace.
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement.

**Limites connues** : la simulation est une API (pas encore d'écran dédié ; la cascade de la fiche logement reste inchangée) ; les promotions du registre du logement ne sont pas ajoutées automatiquement, l'appelant donne celles qu'il veut simuler (le registre ne sert qu'à juger sa fraîcheur) ; le dossier d'opportunité affiche le plancher de base dans son encadré.

**Tests** : unitaires (`simulator.test.ts` : cascade et remises calculées à la main, planchers par saison, cumul inconnu et documenté, registre périmé, invariant de fermeture, auditeur par saison), base (`simulator.db.test.ts` : lecture des paramètres, péremption du registre, refus, cloisonnement), E2E (`e2e/simulator.spec.ts`).

## US-054 — Réconciliation à ±1 % sur l'échantillon validé

**Ce qui change**
- **Module pur `src/lib/metrics/reconcile.ts`** : `reconcile(échantillon)` compare, réservation par réservation, la somme versée selon l'application (hébergement + ménage − commission − frais de paiement) à celle du relevé de la source. Comparaison en **centimes entiers** (|écart| × 100 ≤ 1 × montant de la source) : un écart d'exactement 1 % est conforme, 1,01 % est un écart. Statut `OK`, `GAP` (au moins une ligne au-delà du seuil (1 %), même si la moyenne est bonne), `UNKNOWN` (ligne dont la commission ou le relevé est absent : jamais un zéro, l'échantillon n'est pas attestable) ou `TOO_SMALL` (moins de lignes comparées que le seuil de la checklist US-024, `activation-gates.ts`).
- **Échantillon de référence synthétique** (`src/test/reference-sample.ts`) : 12 réservations Airbnb et Booking.com sur septembre et octobre 2026, tous les montants et résultats attendus **calculés à la main** (41 nuits, 410 000 d'hébergement, net 343 190, ADR 10 000, Net ADR 8 370, RevPAN 6 721, Net RevPAN 5 626), dont deux lignes où le relevé s'écarte de 0,33 % et 0,46 %.
- **Tests de non-régression de l'épic** : les KPI (US-050) sur l'échantillon, au centime et à ±1 % ; somme des mois = période ; somme des nuits = montant de chaque réservation ; indépendance à l'ordre ; vendre au plancher (absolu, stratégique, saisonnier ; 2 canaux × 3 durées) laisse la contribution visée à ±1 % (US-052/053) ; le net simulé égale le net de l'échantillon ; le même échantillon traverse la vraie base (service de performance, rejeu idempotent, cloisonnement par espace).
- Dictionnaire des montants : net de l'application et net du relevé documentés (`docs/dictionnaire-montants.md` régénéré).
- **Staging (Coolify)** : aucune migration, aucune variable d'environnement.

**Limites connues** : l'échantillon est synthétique ; il verrouille l'arithmétique, pas les données réelles. L'attestation se calcule désormais sur les relevés importés (suite 2/2 ci-dessous).

**Tests** : `reconcile.test.ts` (21 cas : échantillon, bornes 1,00 / 1,01 %, ligne en écart, inconnus, trop petit, net de source nul et écart non borné, paramètres invalides, séjour à cheval avec reliquat de centimes, cohérence planchers ↔ simulateur ↔ KPI) et `reconciliation.db.test.ts` (3 cas).

### Suite (1/2) : relevés réels des plateformes

**Base comparée** : la somme versée, **ménage compris, hors taxe de séjour**. Les relevés réels donnent un versement qui contient le ménage ; comparer un net hors ménage aurait créé de faux écarts.

- **Lecteurs de relevés** (`src/lib/statements/`) : export des transactions Airbnb et relevé de versements Booking.com, en français. Versements échelonnés et lignes multiples regroupés par réservation ; régularisations Airbnb incluses dans le versement **et signalées** ; « Versement de résolution » (dédommagement) exclu ; virements ignorés sans lire leur détail. Booking.com : texte encodé deux fois réparé, colonne de taxe de séjour sans en-tête acceptée seulement si la ligne se recompose au centime.
- **Rapprochement** (`statements/match.ts`) : par la référence de la plateforme (`external_id` SuperHote), à défaut par canal et dates exactes sans ambiguïté. Le repli par dates est refusé si la réservation porte une autre référence de la même plateforme. Introuvable, ambigu, illisible, dates divergentes, taxe de séjour inconnue (réservations non lues chez SuperHote) ou frais de paiement Booking.com inconnus = ligne « inconnue » (attestation impossible). Un fichier contenant une réservation sans référence est refusé. Hors échantillon, avec motif et somme du relevé : annulée des deux côtés (frais d'annulation compris : ce n'est pas un séjour), annulée sans versement et absente de NuitSignal, séjour non terminé, hors période, antérieure à l'historique connu.
- **Encaissement Booking.com par logement** (page Validations, `PUT /api/v1/properties/{id}/validations/booking-collection`) : Booking verse (somme versée comparée) ou le propriétaire encaisse (montant − commission, frais de paiement hors comparaison). Non déclaré = lignes Booking « inconnues ».
- **Base** (migration `0037`, idempotente) : `reservations.platform_ref`, `city_tax_cents`, `commission_estimated`, `payment_fee_estimated` ; `properties.booking_collection`. Aucune reprise manuelle : la prochaine lecture SuperHote remplit les repères des réservations existantes, sans les marquer modifiées.
- **Staging (Coolify)** : la migration s'applique au démarrage ; aucune variable d'environnement. Lancer ensuite une lecture SuperHote sur chaque logement.

**À vérifier sur données réelles** : que `external_id` égale le code Airbnb et le numéro Booking.com (sinon rapprochement par dates) ; le format d'un relevé Booking.com quand le propriétaire encaisse (aucun exemple vu) ; les lignes Booking.com sans colonne de taxe (la taxe est supposée incluse dans « Montant », d'après les taux de commission observés) ; les frais de paiement Booking.com quand `host_payout` inclut la taxe (SuperHote : ils sont alors estimés au taux déclaré).

**Tests** : `statements.test.ts`, `match.test.ts`, `statements-reconciliation.db.test.ts` (échantillon **synthétique** `src/test/statements-sample.ts` : le dépôt est public, aucun relevé réel n'y entre), E2E `quality-checklist.spec.ts`.

### Suite (2/2) : import des relevés, écarts, remboursements et attestation calculée

- **Écran** (page Validations, réservée à l'ordinateur sur téléphone comme avant ; « Afficher quand même » l'ouvre, sans débordement) : dépôt du CSV Airbnb ou Booking.com, contenu annoncé dès le choix du fichier, cases à cocher quand il couvre plusieurs annonces. Écarts réservation par réservation (écarts et lignes non comparables d'abord), lignes conformes et hors échantillon repliées avec motif et somme du relevé, lignes du fichier non retenues comptées par motif. Rien n'est ajouté au mode poche.
- **Le fichier n'est pas conservé.** Table `statement_imports` : un relevé par logement et par canal (référence, annonce, dates, statut, montants ; aucune donnée de voyageur ni bancaire). Un nouvel import remplace le précédent du même canal ; un relevé se retire.
- **Attestation calculée** : recalculée à chaque lecture sur les relevés importés et l'état actuel des réservations (`statements/compare.ts`). Conforme seulement si au moins 10 réservations sont comparées, toutes à ±1 %, sans ligne non comparable, **et si chaque plateforme (Airbnb, Booking.com) où le logement a au moins un séjour confirmé et terminé, quelle que soit sa date, a au moins une réservation dans l'échantillon** : retirer ou omettre un relevé, ou le remplacer par un fichier qui n'y met rien, ne rend pas conforme. Les réservations de NuitSignal qu'aucune ligne ne désigne sont listées pour information, sans effet sur l'état. La saisie manuelle et `POST /api/v1/properties/{id}/validations/reconciliation` sont **supprimées** ; une attestation manuelle antérieure reste lue tant qu'aucun relevé n'a été importé pour le logement. Un séjour non terminé le jour de l'import reste hors échantillon.
- **Remboursement au voyageur** (relevés **Airbnb** seulement : le lecteur Booking.com ne repère pas de régularisation) : quand le relevé porte une retenue que la somme calculée ne contient pas, la personne peut la confirmer. Le montant proposé (recalculé au moment de confirmer) est plafonné à la retenue, à l'écart restant et à l'hébergement + ménage. Si l'écart est inférieur à la retenue (source déjà partiellement ajustée, ou autre cause), l'écran le dit et exige de cocher « J'ai vérifié » ; c'est consigné au journal. Table `guest_refunds`, rattachée à (logement, identifiant SuperHote). La part déduite (`reservations.refund_cents`) est retirée de l'hébergement des nuits, donc du revenu brut et net ; ce qui dépasse l'hébergement porte sur le ménage, absent de ces indicateurs. Les montants lus chez la source ne sont pas modifiés. Si elle retire ensuite le remboursement elle-même (montant en baisse, commission ou frais en hausse), la part déduite diminue d'autant, pour ne pas le compter deux fois. Un remboursement se retire.
- **Droits et journal** : import, retrait, confirmation demandent `property.manage` et sont journalisés. Un logement de démonstration est refusé ; tout autre statut est accepté (un logement actif peut enregistrer un remboursement).
- **Base** (migration `0038`, idempotente, isolation par propriétaire) : `statement_imports`, `guest_refunds` (montant et valeurs de la source au moment de confirmer), `reservations.refund_cents`.
- **Staging (Coolify)** : la migration s'applique au démarrage ; aucune variable d'environnement.

**Limites connues** : un logement qui ne vend que hors Airbnb et Booking.com ne peut pas atteindre 10 réservations rapprochées, donc pas être activé ; un export trop court réduit ce qui est comparé (les réservations non désignées sont listées à partir de la première arrivée du relevé) et un relevé ancien continue d'attester ; la commission n'est pas recalculée par NuitSignal après un remboursement ; une baisse de montant ou une hausse de commission sans rapport, après une confirmation, réduit la part déduite (l'écart réapparaît alors) ; si la source enregistre le remboursement ailleurs que dans le montant, la commission ou les frais, il serait compté deux fois (le rapprochement passe en écart : retirer le remboursement).

**Tests (2/2)** : `compare.test.ts`, `statements.db.test.ts`, E2E `releves.spec.ts` (bureau, mobile 390 et 360 px, mode poche).
