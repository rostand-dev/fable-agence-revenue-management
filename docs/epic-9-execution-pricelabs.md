# Épic 9 — Exécution PriceLabs

Blueprint E9 (P1, « sous réserve d'accès ») : US-090 (adaptateur d'application et de vérification, idempotent), US-091 (contrôle des préconditions sur la configuration courante), US-092 (instantanés avant/après et reçu externe), US-093 (retour arrière et coupe-circuit), US-094 (alertes sur échec ou dérive). Ce document est le plan d'implémentation et la référence fonctionnelle de l'épic ; chaque US le complète.

**Point de départ (fin d'épic 8).** L'exécution d'une action `API_PRICELABS` n'existait qu'en simulation : sur un logement de démonstration, `execute()` modifiait la grille locale ; sur un logement réel, `pricelabs.write` était « DEMO_ONLY » et seule la procédure manuelle guidée était possible. Le coupe-circuit (US-002), les drapeaux (US-013), la machine à états (US-065) et le rôle « exécuter » (US-084) existaient déjà. L'épic 9 branche la **vraie** écriture sans toucher à ces garde-fous : elle s'y ajoute.

## Principes de l'épic

1. **Fermé par défaut.** Aucune écriture vers un vrai compte PriceLabs tant que la variable d'environnement `PRICELABS_WRITE_ENABLED=true` n'est pas posée sur l'environnement. Sur Staging, rien ne change tant qu'elle est absente.
2. **Une seule porte vers l'extérieur.** Toute écriture passe par `executionBlock` / `checkWrite` (capacité, coupe-circuit, drapeau `write.api`, logement ACTIVE) puis par le service d'écriture ; les agents n'importent aucun module d'écriture (contrôle statique US-075 étendu).
3. **Valeurs absolues, jamais de delta.** Chaque écriture pose une valeur cible (prix minimum, prix de base, prix daté) : la rejouer donne le même état. C'est ce qui rend l'idempotence sûre.
4. **Relire avant et après.** On lit l'état réel avant d'écrire (US-091), on relit après pour confirmer (vérification), et on conserve les deux relevés (US-092).
5. **Échouer fermé.** Tout doute (lecture impossible, réponse illisible, écart) refuse l'écriture ou laisse l'action « Exécutée, non vérifiée » avec une alerte ; jamais d'écriture « à l'aveugle » ni de correction improvisée.
6. **Aucune régression des décisions** : golden cases inchangés, E2E complet sur trois largeurs.

## Contrat de l'API d'écriture PriceLabs (documentation officielle consultée le 2026-11-23)

| Besoin | Appel | Corps | Notes |
|---|---|---|---|
| Prix minimum / de base / maximum | `POST /v1/listings` | `{ listings: [{ id, pms, min?, base?, max? }] }` (valeurs dans la devise de l'annonce, pas en centimes) | Réponse non documentée : on la tient pour « acceptée » (2xx) et on **relit** `GET /v1/listings` pour confirmer. |
| Prix daté | `POST /v1/listings/{id}/overrides` | `{ pms, overrides: [{ date, price: "122", price_type: "fixed", currency?, reason? }] }` | Tout ou rien : une seule date invalide fait échouer toute la requête (400, rien d'enregistré). |
| Lecture des prix datés | `GET /v1/listings/{id}/overrides?pms=…&start_date=…&end_date=…` | — | Réponse `{ overrides: [{ date, price, price_type, min_stay, … }] }`. |
| Suppression de prix datés | `DELETE /v1/listings/{id}/overrides` | `{ pms, overrides: [{ date }] }` | 204, corps vide. |
| Limites | — | — | 60 requêtes/min, 1 000/h par clé ; 429 en cas de dépassement ; délai client conseillé de 300 s. |

**Ce que le code ne fait volontairement pas** : le séjour minimum daté (`MIN_STAY_OVERRIDE`). La documentation ne dit pas ce qu'une dérogation sans prix fait au prix déjà posé sur la date (l'exemple officiel utilise `price: "0"`, sens non documenté) : écrire à l'aveugle pourrait publier un prix nul. Cette action reste donc en **procédure manuelle guidée** sur un logement réel (elle reste simulée sur la démonstration). À rouvrir quand PriceLabs aura confirmé la sémantique.

| Type d'action | Écriture par API (logement réel) | Appel |
|---|---|---|
| Prix minimum (`MIN_PRICE_CHANGE`) | oui | `POST /listings` (`min`) |
| Prix de base (`BASE_PRICE_CHANGE`, avec `basePriceCents`) | oui | `POST /listings` (`base`) |
| Prix daté (`PRICE_OVERRIDE`) | oui | `POST …/overrides` (fixe) |
| Exclusion de règle (`RULE_EXCLUSION`) | oui | `POST …/overrides` (fixe) |
| Séjour minimum daté (`MIN_STAY_OVERRIDE`) | non : procédure manuelle | — |

## Ordre d'implémentation et dépendances

| Ordre | US | Pourquoi à cette place |
|---|---|---|
| 1 | **US-090** Adaptateur apply/verify idempotent | Fondation : port d'écriture, journal d'idempotence, branchement dans `execute()` et `verify()`, ouverture contrôlée de la capacité. Tout le reste s'y appuie. |
| 2 | **US-091** Préconditions | S'insère dans l'application de l'US-090 : lire la configuration courante et refuser si elle a bougé depuis la simulation. Doit exister avant qu'on s'autorise à écrire réellement. |
| 3 | **US-092** Instantanés avant/après et reçu | Utilise les relectures de l'US-091 (avant) et de la vérification (après) ; fournit le « avant » dont le retour arrière a besoin. |
| 4 | **US-093** Retour arrière et coupe-circuit | Restaure l'« avant » de l'US-092 par l'API ; vérifie le coupe-circuit au moment de l'envoi. |
| 5 | **US-094** Alertes échec/dérive | Dernier : il observe les échecs, refus et écarts produits par les quatre précédentes et les affiche. |

**Garde-fous de non-régression** : `review-golden.test.ts` et `agents-golden.test.ts` inchangés ; suites unitaires et base de données complètes ; E2E complet sur trois largeurs (bureau, 390 et 360 px) ; contrôle statique « aucune écriture externe depuis les agents » étendu aux nouveaux modules ; rejeu double des migrations.

## Décisions prises pendant l'épic (à relire)

- **Variable `PRICELABS_WRITE_ENABLED`** (absente = écriture réelle fermée). Choix d'une variable d'environnement et non d'un réglage de l'application : c'est le geste de déploiement qui ouvre la porte, pas un clic dans l'interface, et Staging peut tester sans risque pour le compte PriceLabs réel.
- **Aucune écriture sur un logement en observation** (`SHADOW`) : règle existante, conservée.
- **Séjour minimum daté non écrit par API** : voir ci-dessus.
- **Clé API de lecture réutilisée pour l'écriture** : PriceLabs n'a qu'une clé par compte ; la clé de l'utilisateur sert aux deux. Si la clé n'a pas le droit d'écrire, PriceLabs répond 401/403 : l'action passe en échec avec un message clair et rien n'a été modifié.

## US-090 — Adaptateur d'écriture idempotent

**Ce qui change.** Une action approuvée sur un logement réel s'exécute par l'API PriceLabs, au lieu d'une écriture simulée, pour les quatre types du tableau ci-dessus. Le logement de démonstration reste simulé, pour tous les types.

- **Une seule porte** : `src/lib/services/pricelabs-write.ts` (préparer → envoyer → relire). Les agents et le moteur n'importent jamais le client d'écriture (test statique) ; le moteur n'importe que la liste pure `pricelabs-write-types.ts`.
- **Valeurs absolues** : on écrit « le prix minimum devient 95 € », jamais « +5 % ». Une variation en pourcentage est calculée sur le prix courant relu juste avant, arrondi à l'euro comme la simulation. Rejouer la même écriture donne le même état.
- **Journal d'idempotence** : table `external_writes` (migration `0025`, idempotente, isolée par propriétaire). La ligne est inscrite AVANT l'envoi, avec la clé unique `<action>:APPLY` : une seconde tentative sur la même action est refusée (« aucun second envoi »). États : `PENDING` → `SENT` → `CONFIRMED` ou `FAILED`.
- **Échouer fermé** : lecture impossible, annonce disparue, plan douteux (prix inconnu, plus de 31 dates, valeur non entière) = refus, action laissée APPROUVÉE, rien d'envoyé. Une écriture envoyée mais que la relecture ne retrouve pas est un **échec « non confirmée »**, jamais un succès supposé.
- **Coupe-circuit et verrou rappelés au moment de l'envoi**, après la lecture et après l'inscription au journal.
- **Reçu** : méthode, adresse, statut, date, empreinte de la requête (SHA-256 du contenu trié). Jamais la clé API, jamais de donnée de voyageur.
- **Vérification** (`verify()`) : relit chez PriceLabs et compare à ce qui a été écrit ; un écart ouvre l'événement d'audit `action.verification_failed`.
- **Verrou d'environnement `PRICELABS_WRITE_ENABLED`** : voir « Décisions ». Absent, la capacité s'affiche « Désactivée sur cet environnement » et rien ne part.
- **Retour arrière** : voir l'US-093 (il était refusé jusque-là pour ne jamais proposer un retour arrière simulé sur un prix réellement modifié).

**Tests ajoutés** : planification et conversions, contrat identique des adaptateurs mémoire et HTTP (contre le faux serveur, y compris 403, 500, 429 puis succès), absence de la clé dans les reçus, service sur base réelle (journal, idempotence, refus, relecture impossible, coupe-circuit, écart à la vérification, isolation), e2e « écriture désactivée » sur bureau, 390 et 360 px.

**Corrections issues de la relecture de code** : le journal reçoit le plan ET l'état d'avant (limites, prix datés bruts) AVANT l'envoi ; une réponse ambiguë (délai, coupure, 5xx) laisse le journal « envoyée » avec un message honnête (jamais « rien n'a été modifié ») ; un retour arrière est refusé dès que le journal montre une écriture partie, même sur une action « échouée » ; sur un logement réel, la grille locale n'est plus modifiée (elle se met à jour à la prochaine synchronisation) ; le plafond et le plancher de la stratégie s'appliquent aux prix calculés en %.

**Limites connues, assumées (suite dans les US suivantes)** :
- Une action restée « en exécution » après un arrêt brutal du serveur n'est pas réconciliée automatiquement : l'alerte et l'écran de reprise arrivent avec l'US-094 (le journal `external_writes` porte déjà l'état d'avant et le statut).
- Plus de 31 dates, ou prix courant inconnu pour un pourcentage : le refus tombe à l'exécution (action laissée APPROUVÉE) et non à la proposition.
- Le prix de base proposé se calcule sur la stratégie locale ; sa comparaison au prix de base distant est faite par l'US-091.

## US-091 — Préconditions avant écriture

Avant tout envoi, l'état réel chez PriceLabs est comparé à celui sur lequel la simulation a été faite (`src/lib/integrations/pricelabs-preconditions.ts`, fonction pure testée). Un refus laisse l'action **APPROUVÉE**, n'envoie rien, n'inscrit rien au journal d'écriture et ajoute l'événement d'audit `action.precondition_failed` (catégorie Exécution), avec la raison en clair.

| Contrôle | Règle |
|---|---|
| Synchronisation | Refus si `push_enabled` vaut faux chez PriceLabs (l'écriture n'aurait aucun effet). Valeur inconnue : pas de refus (assumé, PriceLabs ne la renvoie pas toujours). |
| Prix minimum | Doit valoir, chez PriceLabs, la valeur de départ figée dans l'action (`previousMinPriceCents`) ; à défaut, le minimum de la stratégie ; ni l'un ni l'autre = refus (« relancez la revue »). Déjà à la valeur cible = conforme (rejeu). |
| Prix de base | Écart ≤ 2 % avec le prix de base de départ figé dans l'action (`previousBasePriceCents`, à défaut la stratégie). |
| Contrôles croisés | minimum ≤ base ≤ maximum, uniquement pour les couples qui touchent un champ modifié : une incohérence préexistante sans rapport ne bloque pas. |
| Prix daté | Un prix daté différent déjà posé sur la date n'est pas écrasé. Le même prix est un rejeu inoffensif, sauf s'il porte un séjour minimum (que l'écriture effacerait) : refus. Prix fixe comparé aux minimum et maximum réels (choix prudent : la documentation PriceLabs ne dit pas si un prix fixe y est soumis). |
| Variation en % | La grille chez PriceLabs doit rester à ≤ 5 % (variation quotidienne maximale de la stratégie) des prix simulés, figés dans l'action par date (`simulatedPrices`) ; prix simulé ou réel inconnu = refus. |
| Rejeu | Une écriture déjà engagée pour l'action est détectée AVANT toute précondition (message « aucun second envoi »). |

Aucune migration, aucune variable d'environnement. Les dossiers créés avant cette US ne portent pas `simulatedPrices` : pour une variation en %, ils sont refusés avec « relancez la revue » (comportement voulu, échec fermé). Les tolérances (2 % et 5 %) sont des constantes du module, à ajuster ici si l'usage le demande.

## US-092 — Instantanés avant/après et reçu externe

Chaque écriture porte, dans sa ligne du journal `external_writes` (migration `0026`, idempotente : quatre colonnes ajoutées avec `IF NOT EXISTS`) :

- **l'état d'avant**, inscrit AVANT l'envoi, et **l'état d'après**, relu juste après (conservé aussi quand la relecture ne retrouve pas l'écriture : c'est la preuve de ce qui s'est passé) : limites, devise, synchronisation, prix de la grille et prix datés bruts sur les dates visées ;
- **une empreinte SHA-256** de chacun, recopiée dans l'exécution et dans l'événement d'audit `action.executed` ;
- **le reçu de l'appel** : méthode, adresse, statut HTTP, date d'envoi, empreinte de la requête.

La fiche dossier affiche ces éléments dans le panneau « Preuve d'écriture chez PriceLabs » (état de l'écriture, reçu, empreintes, tableau avant/après), lisible sans défilement horizontal sur bureau, 390 et 360 px. Aucune clé API ni donnée de voyageur n'y figure. Le rôle applicatif ne peut pas supprimer une ligne du journal ; il peut la mettre à jour (statut, reçu, état d'après). La protection contre une retouche est l'empreinte recopiée dans l'événement d'audit, append-only : comparer les empreintes de l'écran à celles de l'audit montre toute modification. L'empreinte porte sur le contenu de l'instantané, date de lecture exclue ; seuls les champs connus d'un prix daté sont conservés (liste blanche). Aucune nouvelle variable d'environnement.

## US-093 — Retour arrière réel et coupe-circuit

`rollback()` défait chez PriceLabs ce que `execute()` y a écrit, à partir de l'instantané d'avant du journal (US-092). Sans cela, annuler une action réelle aurait seulement changé un statut local.

- **Ce qui est remis** : prix minimum / de base → valeurs d'avant (`POST /listings`) ; prix daté posé là où il n'y en avait pas → supprimé (`DELETE …/overrides`, PriceLabs reprend son calcul) ; prix daté qui en remplaçait un → remis tel quel (`POST …/overrides`).
- **Refus si l'état a bougé** : si la valeur chez PriceLabs n'est ni celle écrite par NuitSignal ni celle d'avant, rien n'est écrasé ; le message dit qui a changé quoi et donne les **valeurs d'avant à remettre à la main**. Déjà conforme = rien à faire.
- **Coupe-circuit, drapeau « écriture automatique » et verrou d'environnement** sont contrôlés avant le retour arrière ET rappelés juste avant chaque envoi. Actifs : retour arrière automatique refusé, valeurs d'avant affichées, action inchangée.
- **Journal** : une ligne par appel (phase `ROLLBACK`, clé `<action>:ROLLBACK:<tentative>:<étape>`), écrite avant l'envoi, relue après. Un échec certain (4xx) autorise une nouvelle tentative ; un envoi ambigu ou non confirmé bloque tout nouveau retour arrière tant qu'on n'a pas vérifié dans PriceLabs.
- **Reprise sûre** (relecture) : aucune ligne antérieure ne bloque un nouvel essai ; le calcul repart toujours de l'état lu chez PriceLabs (ce qui est déjà conforme est sauté). Un plantage, un échec partiel ou un clic en double se rattrape donc en relançant. Deux envois simultanés restent écartés par la clé d'idempotence. Retour arrière déjà confirmé mais état local non mis à jour : finalisé sans nouvel envoi (`noop`).
- **Prix datés** : l'instantané d'avant garde tous les champs simples (texte, nombre, booléen, listes) hors noms évoquant une donnée personnelle ou un secret ; comparaison sur prix, type et séjour minimum, dates normalisées.
- **Limites connues** : un champ imbriqué d'un prix daté (objet) n'est pas conservé ; un seul champ d'avant inconnu refuse tout le retour arrière (valeurs à remettre à la main).
- **Action échouée dont l'écriture est partie** (reçu présent ou réponse incertaine) : même chemin. Sans rien de parti : retour arrière local simple.
- **Audit** : `action.rolled_back` (avec les identifiants d'écriture) ou `action.rollback_failed` (avec le motif).
- **Stratégie** : le prix minimum / de base de la stratégie revient à la valeur réellement remise chez PriceLabs (version `ACTION_ROLLBACK`) ; sur un logement réel, une valeur modifiée localement depuis l'action n'est pas écrasée.

Aucune migration, aucune variable d'environnement.

## US-094 — Alertes sur échec ou dérive

Plan (écrit avant l'implémentation).

**Besoin** (blueprint §2.3) : alerte dans les quinze minutes après un échec d'écriture, et détection d'un écart entre ce que NuitSignal a écrit et ce que PriceLabs contient. Aujourd'hui l'échec n'est visible que dans l'écran de l'action, et rien ne surveille une action restée « en exécution » ni un prix modifié ailleurs après coup.

**Ce qui est livré**
- **Table `execution_alerts`** (migration 0027, idempotente, isolation par propriétaire) : type, gravité, action / logement / écriture concernés, texte, clé de dédoublonnage (une seule alerte non résolue par clé), statut OUVERTE / PRISE EN COMPTE / RÉSOLUE, date d'envoi de l'e-mail.
- **Alerte immédiate** (donc dans les 15 minutes) aux points d'échec : écriture refusée (WRITE_FAILED), écriture envoyée sans confirmation (WRITE_UNCONFIRMED), retour arrière en échec (ROLLBACK_FAILED), précondition non remplie (PRECONDITION_FAILED), vérification en écart (DRIFT).
- **Surveillance planifiée** (tâche à part, toutes les 5 min par défaut, voir « Délais de notification » ci-dessous) : action restée en exécution > 8 min (STUCK), ligne de journal « en préparation » > 8 min, et **contrôle de dérive** : relecture chez PriceLabs des actions écrites (exécutées, vérifiées, en mesure) toutes les 6 h au plus, écart → alerte DRIFT, retour à la conformité → alerte résolue.
- **Résolution automatique** : retour arrière réussi, vérification conforme, relecture conforme, action sortie de l'exécution.
- **E-mail** aux rôles qui peuvent décider (propriétaire, administrateur, revenue manager) via Resend, seulement si `RESEND_API_KEY` et `EMAIL_FROM` sont renseignées ; sinon l'alerte reste visible dans l'application (voir « Relance et absence de Resend »). Aucun secret ni donnée de voyageur dans le message.
- **Écran « Alertes »** (responsive, menu + pastille du nombre d'alertes ouvertes) : à traiter / prises en compte / résolues, lien vers le dossier, bouton « Prendre en compte » et, pour une action bloquée, « Marquer comme interrompue » (l'action passe en échec, le retour arrière devient possible). Alertes de l'action rappelées sur sa fiche.
- **Audit** : `alert.raised`, `alert.acknowledged` (+ `action.failed` pour la reprise).

**Hors périmètre** : envoi vers Slack ou SMS ; reprise automatique d'une exécution bloquée (toujours décidée par une personne).

**Variables d'environnement** : `EXECUTION_WATCH_MINUTES` (voir ci-dessous) ; la description de `RESEND_API_KEY` / `EMAIL_FROM` mentionne les alertes.

### Délais de notification (exigence : 15 minutes au plus)

Constat avant correction : la surveillance était appelée en fin de `runDue` (planificateur des lectures et revues, `setInterval` de 15 min). Une action bloquée n'était donc alertée qu'à 15 min de seuil + jusqu'à 15 min de cadence = **30 min au pire** (écriture « en préparation » : 10 + 15 = 25 min), et plus encore si un passage long de lectures PriceLabs / revues précédait la surveillance, ou si un passage était encore en cours (verrou « occupé » : le passage suivant était sauté). Les alertes d'échec immédiat n'ont jamais eu ce problème.

Correction : la surveillance (`runExecutionWatchTick`, `src/lib/services/execution-alerts.ts`) est une **tâche indépendante** lancée par `src/instrumentation-node.ts` toutes les `executionWatchEveryMs()` (5 min par défaut), avec son propre verrou (voir « Verrous et budgets ») ; elle n'est plus derrière `runDue`, ni derrière les drapeaux `sync.scheduled` / `review.scheduled` (couper les lectures ou revues ne coupe pas les alertes). Seuils ramenés à 8 min. Une seule alerte non résolue par clé reste garantie par l'index unique : aucun e-mail en double, même avec plusieurs serveurs.

Pire cas entre l'événement et l'e-mail, Resend disponible (défaut : cadence 5 min) :

| Type d'alerte | Événement | Détection | Pire cas événement → e-mail |
|---|---|---|---|
| WRITE_FAILED, WRITE_UNCONFIRMED, ROLLBACK_FAILED, PRECONDITION_FAILED, PROMO_MISMATCH, DRIFT à la vérification | échec dans la requête | immédiate, dans la requête | 0 min (au plus le délai d'attente de Resend, 10 s) |
| STUCK (action restée en exécution) | dernier battement de cœur (`updatedAt`, voir ci-dessous) | seuil 8 min, puis prochain passage | 8 + 5 = **13 min** |
| STUCK_WRITE (ligne de journal « en préparation ») | dernière mise à jour de la ligne | seuil 8 min, puis prochain passage | 8 + 5 = **13 min** |
| DRIFT (relecture planifiée) | constat de l'écart par la relecture | dans le passage de la relecture | 0 min après le constat ; relecture au plus tard à son échéance (6 h après la précédente) + 5 min |
| UNREADABLE (relecture impossible) | échec de la relecture | dans le passage de la relecture | 0 min après le constat ; nouvel essai 1 h plus tard |
| Tout type, premier envoi refusé par Resend | refus | relance au passage suivant du passage lent | + 5 min (et 50 s minimum entre deux envois), soit 13 + 5 = 18 min pour STUCK ; relance limitée aux alertes de moins d'une heure |

Bornes : `EXECUTION_WATCH_MINUTES` accepte 1 à 7 ; au maximum, 8 + 7 = 15 min. Le test `execution-alerts.db.test.ts` (« délai de notification : 15 minutes au plus ») rejoue la surveillance à horloge simulée, à plusieurs phases de la grille de passages, et vérifie ces bornes.

### Verrous et budgets (détection rapide séparée de la dérive et des relances)

La détection ne doit jamais attendre un appel réseau. Le passage est donc découpé en trois tâches à **verrous distincts** (un verrou par serveur, `globalThis`) :

| Tâche | Contenu | Verrou | Réseau | Budget |
|---|---|---|---|---|
| Détection rapide (`runExecutionWatchTick` → `runFastWatch`) | étapes 1 à 3 : STUCK, STUCK_WRITE, fermeture automatique | `__nsWatchBusy` | aucun (base seule) | aucun besoin : quelques requêtes |
| Relances d'e-mail (`runExecutionSlowTick` → `retryPendingNotifications`) | alertes ouvertes jamais notifiées | `__nsWatchRetryBusy` | Resend (10 s par envoi, 50 alertes au plus) | 90 s (`WATCH_SLOW_BUDGET_MS`) |
| Dérive (`runExecutionSlowTick` → `runDriftWatch`) | relecture PriceLabs, 8 au plus par passage | `__nsWatchDriftBusy` | PriceLabs (45-60 s par relecture, reprises comprises) | 90 s |

Les deux dernières tâches tournent en parallèle, à la même cadence que la détection, mais sans s'attendre : un passage lent encore en cours ne fait sauter que le passage suivant de son propre verrou, jamais la détection STUCK / STUCK_WRITE. Le budget est contrôlé avant chaque relance ou relecture : aucune nouvelle n'est commencée au-delà de 90 s, le reste est repris au passage suivant (les relectures non commencées ne sont pas réservées). Pire cas d'un passage lent : 90 s + une relecture en cours, soit environ 2 min 30 s à 3 min ; il n'entre dans aucun délai du tableau ci-dessus. `runExecutionWatch` (les trois étapes en séquence) ne sert qu'aux tests et aux passages manuels.

### Battement de cœur d'une exécution

`updatedAt` d'une action n'était posé qu'au passage en « en exécution » ; une exécution légitime (écriture puis relecture, avec reprises) pourrait théoriquement approcher 8 min et être prise pour bloquée. `heartbeatExecution` (`decisions.ts`) rafraîchit `updatedAt` d'une action encore en exécution : avant l'envoi, juste après l'écriture (avant la relecture), après la relecture, puis avant la transaction finale. Elle ne lève jamais d'erreur.

- `interruptStuck` contrôle le seuil **dans la requête de mise à jour** : un battement arrivé entre la lecture de la page et le clic empêche le passage en échec (« vient de donner signe de vie »). Test : « battement de cœur ».
- **Pire cas restant** : un intervalle sans battement est borné par un seul appel PriceLabs avec ses reprises (3 essais de 45 s, attentes de 0,4 s et 1,2 s : environ 2 min 20 s), soit bien moins que le seuil de 8 min. Une alerte STUCK peut encore être levée à tort si le serveur est gelé plus de 8 min sans être arrêté (processus suspendu) ; elle se résout d'elle-même quand l'action sort de l'exécution, et une personne contrôle PriceLabs avant d'interrompre. Une alerte levée juste avant un battement n'est pas retirée avant la fin de l'exécution.

Limites assumées, à connaître :
- **Dérive** : NuitSignal ne voit une modification faite chez PriceLabs qu'en relisant (PriceLabs limite les appels à 60 par minute). Le délai « 15 minutes » court donc depuis le **constat** de l'écart ; entre la modification chez PriceLabs et le constat, il peut s'écouler jusqu'à 6 h (`DRIFT_EVERY_MS`, 8 relectures par passage). Raccourcir cette période est une décision de charge d'appels, pas de code d'alerte.
- **Serveur arrêté** : aucune surveillance ne tourne ; la première passe a lieu 10 s après le redémarrage, l'alerte part alors avec le retard de l'arrêt.
- **Resend en panne** : la garantie de 15 minutes vaut Resend disponible ; l'alerte est dans tous les cas visible dans l'application dès sa création.

### Relance et absence de Resend

- Colonnes `notify_attempts` et `notify_attempted_at` (migration `0044`, idempotente). Chaque envoi réserve d'abord une tentative en base (atomique : un seul serveur envoie), puis `notifiedAt` n'est posé que si Resend a accepté au moins un message.
- À chaque passage de la surveillance (`retryPendingNotifications`), une alerte **OUVERTE** dont `notifiedAt` est nul est renotifiée, au plus **5 envois** par alerte (`MAX_NOTIFY_ATTEMPTS`, premier compris), au moins 50 s entre deux envois (`NOTIFY_RETRY_AFTER_MS`, un peu moins que la cadence minimale d'1 min pour qu'un passage ne soit jamais sauté), **et seulement pour les alertes récentes** : créées, ou dont un envoi a été tenté (réouverture comprise), depuis moins d'une heure (`NOTIFY_RETRY_MAX_AGE_MS`). Au déploiement, ou quand Resend est configuré après coup, les vieilles alertes ouvertes ne partent donc pas en salve ; elles restent visibles dans l'application. Une alerte déjà notifiée, prise en compte ou résolue n'est jamais renvoyée ; une alerte rouverte par un nouveau motif repart de zéro. La prise en compte pose le plafond de tentatives : une alerte prise en compte puis remise « à traiter » (annulation) n'est jamais renotifiée. La clé d'idempotence Resend (`<alerte>:<destinataire>`) évite un doublon si un message est parti sans que la réponse soit revenue.
- **Resend non configuré** (`RESEND_API_KEY` ou `EMAIL_FROM` absent) : aucune tentative n'est faite ni comptée ; l'alerte est créée, reste OUVERTE, visible dans l'écran « Alertes » et la pastille du menu. Si Resend est configuré plus tard, seules les alertes de moins d'une heure encore ouvertes et jamais notifiées sont envoyées au passage suivant. Comportement vérifié par test (« Resend non configuré »).
- **Variable `EXECUTION_WATCH_MINUTES`** (facultative, 5 par défaut, entier de 1 à 7, valeur invalide = 5, lue au démarrage) : décrite dans `.env.example`, `docker-compose.yml` (`${EXECUTION_WATCH_MINUTES:-5}`, jamais vide pour Coolify), `docs/guide-technique.md` et le code (`executionWatchEveryMs`).

## Écriture témoin et validation sur un vrai compte

Les US-090 à 094 sont codées et testées contre un faux serveur, mais jamais validées sur un vrai compte PriceLabs. L'**écriture témoin** est la preuve, sans risque commercial, qu'elles fonctionnent de bout en bout avant de laisser le verrou ouvert pour de vrai. Elle se lance depuis la fiche du logement (onglet « PriceLabs », bloc « Écriture témoin », sous la connexion) et se résume, pour le compte, par l'indicateur **« Écriture vérifiée sur ce compte le … »** de la page Intégrations.

### Ce que fait le témoin

Un prix daté **égal au prix déjà envoyé à SuperHote** (`user_price`, dernier prix synchronisé) pour la date est posé sur une date lointaine et libre, relu, puis retiré. Ce qui part vers SuperHote ne change donc pas. (Si ce prix est inconnu, la date est écartée : il n'y a aucun repli sur le recommandé.) Quatre étapes, chacune horodatée à la seconde, avec son reçu et ses empreintes :

| Étape | Ce qui se passe |
|---|---|
| 1. Précondition | État réel relu chez PriceLabs (annonce, limites, grille de J+45 à J+89, prix datés) ; choix de la date ; mêmes préconditions que toute écriture (US-091). **Une lecture qui échoue arrête tout : aucun appel d'écriture.** |
| 2. Écriture | `POST /listings/{id}/overrides`, prix fixe égal au prix envoyé à SuperHote pour la date, motif « NuitSignal : écriture témoin… ». Journal d'abord (`external_writes`, clé d'idempotence `<témoin>:APPLY`), instantané d'avant et son empreinte, reçu (US-090, US-092). |
| 3. Relecture | Le prix daté relu est comparé à la valeur écrite (le prix envoyé à SuperHote), jamais au recommandé ; instantané d'après et empreinte. Un écart = écriture non confirmée, jamais vérifiée. |
| 4. Retour arrière | `DELETE /listings/{id}/overrides` par le chemin US-093 (la date n'avait aucun prix daté avant : il est supprimé, PriceLabs reprend son calcul), puis relecture : plus aucun prix daté. |

**Choix de la date** (`chooseWitnessDate`, pur et testé) : la première date de **J+45 à J+89** (constantes `WITNESS_FROM_DAYS` et `WITNESS_TO_DAYS`) qui est libre dans le calendrier local (ni réservée, ni bloquée, aucune nuit de réservation), présente dans la grille relue (une date réservée ou bloquée côté PriceLabs, `user_price` à −1, est écartée), avec un prix envoyé à SuperHote connu, positif et dans les bornes min/max de l'annonce, et **sans aucun prix daté** chez PriceLabs.

**Prix écrit = prix envoyé à SuperHote.** La grille PriceLabs est recalculée chaque jour et le dernier prix synchronisé vers SuperHote (`user_price`, `sentPrices`) est en retard sur le prix recommandé (`price`) : sur un vrai compte, presque aucune date n'a `price = user_price` (exemple relevé : 2027-03-04, recommandé 91, envoyé 97). Écrire le recommandé aurait donc *changé* ce qui part vers SuperHote, et exiger l'égalité bloquait tout. Le témoin écrit le **prix envoyé** de la date : en posant un prix daté égal à ce que PriceLabs envoie DÉJÀ à SuperHote, ce qui part vers SuperHote ne change pas. Ce prix doit être connu (non nul, ni −1, ni absent), positif et entre le minimum et le maximum de l'annonce ; **inconnu, la date est écartée** (motif « prix envoyé à SuperHote inconnu »), sans repli. Le prix recommandé ne sert qu'à l'information, il ne fait jamais rejeter une date. La relecture compare le prix daté relu à la valeur écrite (centimes arrondis : 97,57 devient 9757). Les motifs distinguent « date réservée ou bloquée côté PriceLabs » de « date absente de la grille ». Aucune date ne convient : témoin refusé, rien n'est écrit ; le détail regroupe les dates écartées par motif (`noWitnessDateMessage`, `WITNESS_REASONS_SHOWN`).

**Ce que l'API ne permet pas de prouver.** `user_price` n'est jamais le prix affiché aux voyageurs : SuperHote applique ses majorations par canal et fait foi. On ne peut donc pas démontrer, depuis l'API PriceLabs, que le prix affiché sur le canal reste identique pendant l'écriture. L'hypothèse est que PriceLabs repousse vers SuperHote la même valeur qu'avant. La fenêtre d'exposition est de quelques secondes, sur une date située à 45 jours ou plus, et le prix daté est retiré aussitôt.

**Suppression d'un prix daté : prise en charge.** Le contrat documenté (tableau ci-dessus : `DELETE /v1/listings/{id}/overrides`, 204) et le faux serveur la gèrent, et US-093 s'en sert déjà. Le retour arrière du témoin est donc une vraie suppression, pas un simple « même valeur laissée en place ». Pourquoi pas l'option « ne pas retirer » : un prix daté fixe, même égal au prix recommandé, **fige** la date (PriceLabs cesse de la recalculer tant qu'il existe). Si le retrait échoue malgré tout, le témoin passe en « Écrite mais non retirée », une alerte critique est levée, et l'écran propose « Retirer le prix daté maintenant » (même chemin, reprise sûre) ; on peut aussi le supprimer à la main dans PriceLabs (la date est indiquée).

### Garde-fous (les mêmes que les vraies écritures)

- **Verrou d'environnement** `PRICELABS_WRITE_ENABLED` fermé : « Écriture désactivée sur cet environnement », bouton inactif, aucun appel, aucune ligne de journal (le refus est tracé à l'audit : `witness.refused`).
- **Coupe-circuit** PriceLabs, **drapeau** `write.api` (US-013) et **droit d'exécuter** (`action.execute.api`) : contrôlés au lancement et rappelés juste avant CHAQUE envoi (écriture et retrait). Un refus de droit est consigné (« Accès »).
- **Jamais sur un logement de démonstration** ; le logement doit avoir une annonce rattachée et une clé lisible.
- **Confirmation explicite** : fenêtre de confirmation (case « J'ai compris » obligatoire, champ `confirm` exigé par le serveur) ; sans elle, rien n'est lu ni écrit.
- **Un seul témoin à la fois par logement** : index unique partiel de la base (`write_witnesses_running`) ; un témoin resté « en cours » plus de 8 minutes (serveur arrêté) est déclaré « interrompu » et ne bloque plus.
- **Priorité « write »** dans la file du plafond d'appels (US-124) : écriture, retrait **et toutes les lectures du témoin** (`priceLabsFor(clé, { priority: "write" })`, attente bornée à 20 s). Environ 14 appels au total, très en dessous de 60 par minute. `readRemoteState` prend un paramètre `priority` (défaut « read ») : « write » n'est passé que par l'envoi d'une écriture (`sendPriceLabsWrite`), le retour arrière, la préparation (`preparePriceLabsWrite`), la précondition du témoin et la vérification demandée depuis une action (`decisions.ts`). La surveillance de dérive (`execution-alerts.ts`, via `readBackPriceLabsWrite`) reste en « read » : elle ne passe jamais avant les lectures de fond d'un utilisateur qui attend.
- **Battement de cœur** : le témoin enregistre ses étapes au fil de l'eau (`saveSteps` met `updated_at` à jour) et l'envoi comme le retour arrière appellent le même battement avant chaque envoi et après chaque relecture : un témoin vivant n'est jamais déclaré « interrompu » (8 min).
- **Statut terminal jamais écrasé** : la clôture du témoin ne met la ligne à jour que si son statut est « en cours » ou « interrompu » (`settleWitnessRow`) ; un témoin déjà vérifié, en échec, refusé ou « écrit mais non retiré » garde son statut, sans second événement d'audit.
- **Ce qui part vers SuperHote ne change pas** : le prix daté est égal au prix envoyé à SuperHote (`user_price`, `RemoteState.sentPrices`). Inconnu (absent, null, −1) : la date est écartée.
- **Juste avant l'écriture** (après la relecture des verrous), les prix datés de la seule date choisie sont relus (`getOverrides`, priorité « write ») ; s'il en existe un, ou si la lecture échoue, l'écriture est refusée et rien n'est envoyé.
- **Retrait bloqué par le coupe-circuit, le drapeau ou le verrou** : le prix daté reste en place, le témoin passe « Écrite mais non retirée » et l'alerte dit quoi faire : « Rétablir l'écriture (lever le coupe-circuit / rouvrir le verrou) puis relancer le retrait, ou supprimer le prix daté directement dans PriceLabs. » Le bouton « Retirer le prix daté maintenant » refuse tant que le blocage dure, avec la raison du blocage.

### Ce qui est conservé

- Table `write_witnesses` (migration `0049_ecriture_temoin`, idempotente) : état, date et prix d'essai, annonce et indice de clé testés, déroulé en quatre étapes (reçus, empreintes, identifiants de journal). Isolation par propriétaire (RLS, comme `external_writes`), jamais de clé API.
- `external_writes` : `action_id` devient facultatif et une colonne `witness_id` s'ajoute (contrainte : l'un des deux est renseigné). Les lignes du témoin (`APPLY`, `ROLLBACK`) ont donc le même format que celles d'une action : reçu, instantanés, empreintes.
- Journal d'audit (append-only) : `witness.started`, puis `witness.verified`, `witness.failed` ou `witness.refused`, avec reçus et empreintes (comparables à ceux de l'écran).
- **Indicateur** : `AccountFacts.witness` (`src/lib/integrations/capabilities.ts`) alimente `ResolvedCapability.witness` de `pricelabs.write`. Seul compte un témoin **vérifié** (les quatre étapes) sur un logement réel **dont l'annonce et la clé sont toujours celles du témoin** : une clé remplacée ou une annonce changée fait perdre la preuve. Vérifier ne ferme ni n'ouvre rien : le verrou reste la seule porte.

### Procédure pour la propriétaire (première validation, par exemple sur Châtillon)

1. **Prérequis** : le logement réel (Châtillon) est rattaché à son annonce PriceLabs (onglet « PriceLabs », clé puis « Rattacher »), votre rôle permet d'exécuter une écriture (propriétaire, administrateur, responsable revenu), le coupe-circuit PriceLabs est levé (page Intégrations) et la fonction « écriture automatique » est active pour le logement.
2. **Ouvrir le verrou sur le staging** : dans Coolify, variables d'environnement du staging, ajouter `PRICELABS_WRITE_ENABLED` = `true` (jamais une valeur vide) et redéployer. La page Intégrations passe de « Désactivée sur cet environnement » à « Disponible » ; l'indicateur dit « Écriture jamais vérifiée sur ce compte ».
3. **Lancer le témoin** : fiche de Châtillon > onglet « PriceLabs » > « Écriture témoin » > « Lancer l'écriture témoin… ». Lire la fenêtre, cocher « J'ai compris », confirmer. Quelques secondes suffisent ; la page affiche la preuve.
4. **Lire la preuve** : les quatre étapes sont « réussie », avec leur heure, le reçu de chaque appel (`POST … → 200`, `DELETE … → 204`) et les empreintes avant / après. Recoupez : dans PriceLabs, la date d'essai ne porte plus de prix daté (l'historique de l'annonce peut montrer l'écriture, au motif « NuitSignal : écriture témoin ») ; dans Historique > Exécutions, « Écriture témoin vérifiée » porte les mêmes empreintes ; sur Intégrations, « Écriture vérifiée sur ce compte le … » apparaît.
5. **Si ce n'est pas « Vérifiée »** : lire le détail de l'étape en échec. « Refusée » = rien n'a été écrit (lecture impossible, date introuvable, annonce en pause…). « En échec » = PriceLabs a refusé ou la relecture ne retrouve pas l'écriture (le prix daté est tout de même retiré). « Écrite mais non retirée » = une alerte est levée : cliquer sur « Retirer le prix daté maintenant » ou le supprimer à la main dans PriceLabs. Ne pas ouvrir le verrou pour de bon tant que le témoin n'est pas vérifié.
6. **Décider** : *laisser ouvert* (garder `PRICELABS_WRITE_ENABLED=true` ; les actions approuvées s'écrivent alors réellement, le coupe-circuit reste le frein d'urgence immédiat) ou *refermer* (supprimer la variable ou la mettre à `false`, redéployer : l'écriture redevient « désactivée », les preuves restent consultables). Rien d'autre n'est à défaire : le témoin a déjà retiré ce qu'il a écrit.

### Tests

- Unitaires (`pricelabs-witness.test.ts`) : choix de la date, plan, verdict, garde-fous ; priorité de file (`pricelabs-adapters.test.ts`) ; indicateur de capacité (`capabilities.test.ts`).
- Base de données (`pricelabs-witness.db.test.ts`) : parcours complet, statut terminal jamais écrasé, prix daté apparu avant l'écriture, retrait bloqué (consigne dans l'alerte), journal et audit, idempotence, verrou fermé, coupe-circuit (y compris levé pendant la lecture), drapeau, démonstration, droits, confirmation, un seul à la fois (y compris deux lancements simultanés), échecs (lecture, 403, relecture, retrait), reprise du retrait, isolation entre propriétaires.
- E2E contre le faux serveur PriceLabs, **aux trois largeurs** : `e2e/temoin-ecriture.spec.ts` (verrou fermé, sur l'instance principale, comme en CI : « Écriture désactivée sur cet environnement », aucune écriture) et `e2e/temoin-ecriture-ouvert.spec.ts` (verrou ouvert). La CI ne pose pas `PRICELABS_WRITE_ENABLED` : `playwright.config.ts` lance une **seconde instance** de l'application (port `E2E_WRITE_OPEN_PORT`, 3001 par défaut ; même base, mais **son propre faux serveur PriceLabs**, port `E2E_WRITE_OPEN_FAKE_PORT`, 4012 par défaut : d'autres tests vérifient qu'aucune écriture n'est arrivée sur le faux serveur principal et une écriture témoin faite en parallèle les fausserait) avec `PRICELABS_WRITE_ENABLED=true`, après la première, et passe les adresses aux tests par `E2E_WRITE_OPEN_URL` et `E2E_WRITE_OPEN_FAKE_URL` ; sans elle (application distante), le fichier est ignoré.

### Limites connues

- La preuve vaut pour **l'annonce et la clé testées** et pour le comportement de l'API au moment du test ; elle ne garantit pas les écritures futures (limites de débit, changement de contrat).
- Un prix daté de NuitSignal, même égal au prix envoyé à SuperHote, fige la date tant qu'il existe : la fenêtre est de quelques secondes ; un arrêt brutal du serveur entre l'écriture et le retrait laisse le témoin « interrompu » (8 min plus tard) et demande le retrait manuel ou « Retirer le prix daté maintenant ».
- Le témoin n'éprouve ni l'écriture du prix minimum ou de base (`POST /listings`), ni le retour arrière de ces valeurs : ceux-ci passent par les vraies actions, à faible portée au début.

*(Les sections des autres US sont ajoutées au fil de l'épic.)*
