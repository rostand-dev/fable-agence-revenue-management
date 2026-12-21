# Runbooks d'incident et d'intégration dégradée (US-122)

Blueprint §16.5 : circuit breaker et backoff par intégration, quotas, dead-letter queue, retries sur erreurs transitoires, réconciliation nocturne, **SLO 99,5 %**, **RPO 24 h**, **RTO 8 h**, **aucune action externe si l'état courant ne peut être relu**. Ce dossier dit quoi faire quand l'un de ces garde-fous se déclenche, ou qu'il ne suffit pas.

Ce qui est décrit existe dans le code ; ce qui manque est écrit en fin de chaque runbook, sous « Manques constatés », et récapitulé ci-dessous. Rien n'est promis qui ne soit pas là.

## Comment s'en servir

1. **Une alerte arrive** (e-mail d'exploitation, e-mail d'alerte d'exécution, pastille du menu, notification Coolify) : le lien « Procédure à suivre » de l'e-mail, de l'écran **Paramètres › Santé de la plateforme** (alertes d'exploitation) ou de l'écran **Alertes** (alertes d'exécution) ouvre directement le bon runbook sur GitHub. Le tableau « Alerte → runbook » plus bas dit la même chose, pour une lecture hors alerte.
2. **Pas d'alerte, mais quelque chose cloche** (un site qui ne répond pas, un propriétaire qui écrit) : partir de la colonne « Symptôme » du tableau « Situation → runbook ».
3. Dans chaque runbook, suivre l'ordre : **Symptômes et détection** (confirmer qu'on est bien dans cette situation) → **Diagnostic** (trouver la cause, sans rien modifier) → **Mitigation** (limiter les dégâts) → **Retour à la normale** (rétablir et vérifier) → **Communication** → **Post-mortem**.
4. **Noter l'heure** (T0 = heure de prise de connaissance) dès le premier geste, dans un journal d'incident tenu hors de l'application, au format de [modele-post-mortem.md](modele-post-mortem.md). C'est ce qui permet de mesurer le RTO réalisé, de calculer ce que l'incident a coûté au budget du SLO et, pour une violation de données, de tenir le délai de 72 h.
5. Les exemples de commandes qui filtrent les journaux avec `jq` supposent `jq` installé sur le VPS (`apt install jq`) ; sans lui, remplacer par `docker logs --since 30m "$APP" 2>&1 | grep '"level":"error"'` (même lecture, sans mise en forme). Les diagnostics ne modifient rien (commandes de lecture, requêtes `select`). Les actions qui modifient sont dans la section **Mitigation**, chacune dit ce qu'elle change et comment la défaire.

## Gravité

| Niveau | Quand | Délai de prise en charge visé | Exemples |
|---|---|---|---|
| **G1 : critique** | Le service est indisponible pour tous, ou des données sont perdues, ou un secret est compromis, ou un prix erroné peut être écrit chez PriceLabs. | Tout de suite ; service rétabli avant le **RTO de 8 h** | application qui ne répond plus, base perdue, fuite de secret, écriture PriceLabs en dérive |
| **G2 : majeure** | Une fonction ou une intégration est dégradée ; les données déjà lues restent consultables ; aucun risque de prix erroné. | Dans la journée | SuperHote ou PriceLabs en échec répété, tâche planifiée critique en retard, fournisseur de modèle en panne |
| **G3 : mineure** | Alerte « à surveiller » sans effet visible. | Jour ouvré suivant | file d'ingestion qui grossit, e-mails non partis, tâche non critique en retard |

Le budget du **SLO de 99,5 %** est de **3 h 36 d'indisponibilité par 30 jours** (50 minutes par 7 jours). Un incident G1 de plus de 3 h 36 le consomme entièrement ; l'écran Santé affiche la disponibilité mesurée sur 7 et 30 jours (voir `docs/observabilite.md`, §6).

## Qui fait quoi

NuitSignal est exploité par **une seule personne : la propriétaire de la plateforme**, qui est à la fois l'exploitante (adresse de `LLM_ADMIN_EMAILS`, seule à voir **Santé de la plateforme** et à recevoir les alertes d'exploitation), l'administratrice du serveur (Coolify sur le VPS) et la personne qui décide et qui prévient les propriétaires concernés (titulaires d'un espace NuitSignal). Il n'y a ni astreinte ni relève : ces runbooks sont écrits pour être suivis seule, depuis un téléphone au besoin.

| Qui | Rôle dans un incident |
|---|---|
| **L'exploitante (la propriétaire)** | Détecte, qualifie la gravité, diagnostique, applique la mitigation, décide de restaurer, prévient les propriétaires, écrit le post-mortem. |
| **Coolify / Docker** | Redémarre un conteneur qui s'arrête (`restart: unless-stopped`), signale l'état du conteneur par ses notifications, garde les journaux et lance les tâches planifiées de sauvegarde. |
| **L'application** | Détecte les anomalies (battements, file d'ingestion, intégrations, erreurs 5xx), ouvre les alertes d'exploitation et d'exécution, envoie les e-mails (Resend), applique ses propres garde-fous (backoff, coupe-circuit, drapeaux, échec fermé). |
| **Les fournisseurs** (PriceLabs, SuperHote, Resend, fournisseurs de modèles, hébergeur du VPS) | Rétablissent leur service ; leur support est contacté quand la cause est chez eux. |
| **Les propriétaires d'un espace** | Voient leurs écrans **Intégrations**, **Alertes** et la fiche de chaque logement ; traitent ce qui relève d'eux (ressaisir une clé API, rejouer une livraison, prendre une alerte en compte). |

## Situation → runbook

| Symptôme | Runbook | Gravité |
|---|---|---|
| Le site ne répond pas, erreur 502/503, conteneur qui redémarre sans cesse, rafale d'erreurs 5xx | [application-indisponible.md](application-indisponible.md) | G1 |
| `/api/health` répond 503, « base de données injoignable », disque plein | [base-de-donnees-indisponible.md](base-de-donnees-indisponible.md) | G1 |
| Base perdue, corrompue ou à remettre à un état antérieur | [restauration-sauvegarde.md](restauration-sauvegarde.md) (renvoie à `docs/sauvegardes.md`) | G1 |
| Changer la version majeure de PostgreSQL (16 vers 19), opération planifiée | [migration-postgres-19.md](../migration-postgres-19.md) | G2 prévue |
| SuperHote en panne, webhooks muets, réservations incohérentes, file d'ingestion qui grossit | [superhote-degrade.md](superhote-degrade.md) | G2 / G3 |
| PriceLabs : lectures en échec, quota (429), clé révoquée, PriceLabs impossible à relire | [pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md) | G2 |
| Écriture PriceLabs refusée, non confirmée, en dérive, retour arrière en échec, action bloquée | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) | G1 / G2 |
| Une tâche planifiée n'a pas passé depuis plus de 2 cadences | [tache-planifiee-en-retard.md](tache-planifiee-en-retard.md) | G2 / G3 |
| Secret exposé (`APP_SECRET`, clé API, `BACKUP_ENCRYPTION_KEY`, mot de passe Postgres, jeton de webhook) | [fuite-de-secret.md](fuite-de-secret.md) | G1 |
| Accès non autorisé à des données personnelles, ou doute | [violation-donnees-personnelles.md](violation-donnees-personnelles.md) (renvoie à [incident-violation-de-donnees.md](../rgpd/incident-violation-de-donnees.md)) | G1 |
| Les e-mails (alertes, mot de passe oublié, confirmation d'inscription) ne partent plus | [resend-en-panne.md](resend-en-panne.md) | G2 / G3 |
| Les agents passent en « repli déterministe » : fournisseur de modèle indisponible, clé refusée, budget atteint | [fournisseur-llm-en-panne.md](fournisseur-llm-en-panne.md) | G3 |

Après tout incident : [modele-post-mortem.md](modele-post-mortem.md).

## Alerte → runbook

Le lien est produit par `src/lib/observability/runbooks.ts` (une seule table pour l'écran, l'e-mail et le test) ; un test unitaire (`runbooks.test.ts`) échoue si une clé d'alerte n'a pas de runbook, ou si un runbook cité n'existe pas.

**Alertes d'exploitation** (`platform_alerts`, écran Santé, e-mail à l'exploitante) :

| Clé (`dedupe_key`) | Type | Gravité | Runbook |
|---|---|---|---|
| `job:scheduler`, `job:execution-watch` | `JOB_LATE` | critique | [tache-planifiee-en-retard.md](tache-planifiee-en-retard.md) |
| `job:execution-notify`, `job:execution-drift`, `job:llm-sync`, `job:ops-watch` | `JOB_LATE` | à surveiller | [tache-planifiee-en-retard.md](tache-planifiee-en-retard.md) |
| `ingestion-queue` | `INGESTION_QUEUE` | à surveiller | [superhote-degrade.md](superhote-degrade.md) |
| `integration:superhote` | `INTEGRATION_FAILING` | critique | [superhote-degrade.md](superhote-degrade.md) |
| `integration:pricelabs` | `INTEGRATION_FAILING` | critique | [pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md) |
| `http-5xx` | `HTTP_5XX` | critique | [application-indisponible.md](application-indisponible.md) |

**Alertes d'exécution** (`execution_alerts`, écran **Alertes**, e-mail aux rôles qui peuvent annuler une action) :

| Type | Gravité | Runbook |
|---|---|---|
| `WRITE_FAILED`, `PRECONDITION_FAILED` | à surveiller | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) |
| `WRITE_UNCONFIRMED`, `ROLLBACK_FAILED`, `DRIFT`, `STUCK`, `STUCK_WRITE` | critique | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) |
| `PROMO_MISMATCH` (écart signalé sur une procédure manuelle) | à surveiller | [pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md) |
| `UNREADABLE` (PriceLabs n'a pas pu être relu) | à surveiller | [pricelabs-lecture-degradee.md](pricelabs-lecture-degradee.md) |

La gravité d'une alerte `ROLLBACK_FAILED` est « critique » dans le catalogue (`ALERT_KINDS`) mais levée en « à surveiller » quand le retour arrière est seulement refusé (état qui a bougé, valeurs à remettre à la main) ; c'est la gravité affichée sur l'alerte qui fait foi.

## Premiers gestes, quelle que soit la situation (5 minutes)

1. **Le site répond-il ?** Depuis un autre réseau que celui du VPS :
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://<domaine>/api/health/live     # 200 : le processus répond (aucune base consultée)
   curl -s https://<domaine>/api/health                                           # {"status":"ok",…,"summary":{"level":"ok"}}
   ```
   `status` vaut `ok` ou `degraded` (503) ; `summary.level` vaut `ok`, `warning` ou `critical` ; c'est `summary` tout entier qui vaut `null` si le calcul du niveau a échoué.
2. **Que dit l'écran Santé ?** Ouvrir **Paramètres › Santé de la plateforme** (réservé à l'exploitante) : alertes ouvertes, état des 6 tâches planifiées, résumé (migrations, isolation, file d'ingestion, intégrations en échec, erreurs 5xx), disponibilité sur 7 et 30 jours.
3. **Que disent les journaux ?** Coolify → application → **Logs**, recherche `"level":"error"`. Voir la partie suivante pour le détail.
4. **Noter T0** dans le journal d'incident.

### Outils de ligne de commande

Les commandes des runbooks se lancent sur le VPS (SSH), pas dans l'application. Une fois connectée :

```sh
# Retrouver les conteneurs du service NuitSignal dans Coolify (leurs noms portent l'identifiant du service)
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
# Les deux noms utilisés par les runbooks (remplacer <uuid-du-service> par l'identifiant vu ci-dessus)
APP=$(docker ps -qf 'name=^app-<uuid-du-service>')
DB=$(docker ps -qf 'name=^db-<uuid-du-service>')
# Une requête SQL en lecture : l'utilisateur et la base sont ceux du docker-compose.yml (POSTGRES_USER=nuitsignal, POSTGRES_DB=nuitsignal)
docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -c "select 1"
```

- `docker ps -a` (avec `-a`) montre aussi un conteneur arrêté ; `docker logs --since 30m "$APP"` et `docker logs --since 30m "$APP" 2>&1 | jq -c 'select(.level=="error")'` lisent les journaux JSON (format et champs : `docs/observabilite.md`, §1).
- Le rôle `nuitsignal` du conteneur `db` est le super-utilisateur créé par l'image PostgreSQL : il contourne l'isolation par ligne (RLS) et voit donc **tous** les espaces. À utiliser en lecture seule, et pour les seuls besoins de l'incident (données personnelles : voir [violation-donnees-personnelles.md](violation-donnees-personnelles.md)).
- Dans Coolify, les actions utiles sont : **Logs**, **Terminal** (shell dans un conteneur), **Restart** (redémarre sans reconstruire), **Redeploy** (reconstruit l'image et redémarre), **Stop** / **Start**, **Environment Variables**, **Scheduled Tasks**, **Deployments** (retour à un déploiement précédent). Les libellés exacts varient un peu selon la version de Coolify.
- Une variable modifiée dans Coolify n'agit qu'après **Redeploy** (ou Restart) ; plusieurs réglages ne sont lus qu'au démarrage du serveur.

## Garde-fous existants, ce qu'ils couvrent

Les runbooks s'appuient sur ces mécanismes, dans cet ordre de l'extérieur vers l'intérieur :

| Garde-fou (blueprint §16.5) | Ce qui existe | Où |
|---|---|---|
| **Backoff par intégration** | Une lecture en échec est retentée au bout de 15 min, puis 30 min, 1 h… plafonné à **6 h** (`15 × 2^(échecs-1)`), logement par logement et fournisseur par fournisseur. Réussie, la série repart à zéro. | `backoffMinutes` (`src/lib/engine/cadence.ts`), `refreshCadence` (`src/lib/services/cadence.ts`) |
| **Circuit breaker par intégration (manuel)** | Le **coupe-circuit** (écran **Intégrations**, par fournisseur : PriceLabs) bloque l'écriture par API immédiatement ; les **drapeaux** US-013 (`write.api`, `sync.scheduled`, `review.scheduled`, par propriétaire, logement ou intégration) coupent l'écriture, les lectures planifiées ou la revue. Il n'existe **pas de disjoncteur automatique** : voir « Manques constatés ». | `src/lib/integrations/capabilities.ts`, `src/lib/flags/catalog.ts` |
| **Verrou d'environnement** | `PRICELABS_WRITE_ENABLED` : aucune écriture chez un vrai compte PriceLabs tant qu'elle ne vaut pas exactement `true`. | `docker-compose.yml`, `.env.example` |
| **Retries sur erreurs transitoires** | PriceLabs : 2 reprises sur 429, 502, 503, 504 et coupure réseau (attentes de 0,4 s puis 1,2 s, `Retry-After` respecté jusqu'à 5 s) ; les écritures posent des valeurs absolues, donc les rejouer est sans danger. SuperHote : une reprise sur 429 si `Retry-After` ≤ 20 s. Un délai dépassé n'est pas repris. | `plRequest` (`src/lib/integrations/pricelabs.ts`), `call` (`src/lib/integrations/superhote.ts`) |
| **Quotas** | Aucun limiteur de débit côté NuitSignal : la prudence vient de la cadence (au plus une lecture toutes les 1 à 6 h par logement), du plafond de **8 relectures de dérive par passage** (PriceLabs : 60 appels par minute ; SuperHote : 120 par minute) et de la lecture d'un seul logement à la fois par passage. Un 429 est une erreur lisible, retentée avec backoff. | `DRIFT_BATCH` (`src/lib/services/execution-alerts.ts`) |
| **Dead-letter queue** | Une livraison de webhook SuperHote qui échoue 3 fois (`MAX_ATTEMPTS`) reste `FAILED` (« abandonnée ») : visible, rejouable ou écartable dans **Intégrations › Erreurs d'ingestion**. L'alerte `ingestion-queue` s'ouvre à 20. | `src/lib/services/ingestion-errors.ts`, `/integrations/erreurs` |
| **Réconciliation** | Chaque lecture planifiée SuperHote (toutes les 1 à 6 h selon le rythme du logement) rapproche les réservations de NuitSignal de celles de SuperHote et rattrape un webhook perdu ; une lecture qui ne renvoie rien alors que le logement a des réservations est jugée « suspecte » et ignorée. **Ce n'est pas une tâche nocturne dédiée** : voir « Manques constatés ». | `reconcileReservations` (`src/lib/services/reservation-ingest.ts`) |
| **Échec fermé (aucune action externe si l'état ne peut être relu)** | Avant toute écriture, l'état chez PriceLabs est relu et comparé (préconditions US-091) ; lecture impossible, réponse illisible ou écart = **aucune écriture** (l'action reste approuvée) ; après l'écriture, relecture de confirmation ; retour arrière refusé si l'état a bougé. Une relecture planifiée impossible ouvre une alerte `UNREADABLE`, pas une action. | `src/lib/integrations/pricelabs-preconditions.ts`, `src/lib/services/pricelabs-write.ts`, `docs/epic-9-execution-pricelabs.md` |
| **Alertes** | Exploitation : 4 types, e-mail à l'exploitante. Exécution : 9 types, e-mail aux rôles décisionnaires. | `src/lib/observability/ops-rules.ts`, `src/lib/services/execution-alerts.ts` |
| **Sauvegardes** | Quotidiennes, chiffrées, test de restauration mensuel ; RPO 24 h, RTO 8 h. | `docs/sauvegardes.md`, `scripts/backup/` |

## Manques constatés (récapitulatif)

Les manques propres à une situation sont dans son runbook ; ceux qui touchent à plusieurs runbooks sont ici.

- **Pas de disjoncteur automatique** : un fournisseur qui échoue en continu est retenté à chaque échéance du backoff (jusqu'à toutes les 6 h) ; rien n'ouvre de lui-même le coupe-circuit ou un drapeau. Le coupe-circuit existant est manuel et ne couvre que l'écriture PriceLabs ; les lectures se coupent avec le drapeau `sync.scheduled` (par fournisseur).
- **Pas de limiteur de débit** vers PriceLabs ni SuperHote : seuls la cadence et le plafond de 8 relectures de dérive par passage retiennent le volume.
- **Pas de réconciliation nocturne dédiée** : la réconciliation SuperHote est faite à chaque lecture planifiée (1 à 6 h). PriceLabs recalcule sa grille la nuit et NuitSignal la relit plus souvent tant qu'elle n'est pas rafraîchie (`awaitingGrid`, toutes les 3 h).
- **Une seule voie d'alerte** (e-mail par Resend) et un seul destinataire : si Resend ou le VPS tombe, rien ne prévient l'exploitante depuis l'application. Il faut une **sonde extérieure** sur `/api/health/live` et les notifications de Coolify (`docs/observabilite.md`, limite connue) ; aucune sonde n'est déclarée dans le dépôt.
- **Pas d'alerte sur le disque, la mémoire, la fraîcheur de la dernière sauvegarde** : `LAST_SUCCESS` (`/backups/LAST_SUCCESS`) se lit à la main (`docs/sauvegardes.md`) et seul l'échec de la tâche planifiée Coolify prévient.
- **Pas de page de statut ni de bandeau d'incident** dans l'application : la communication aux propriétaires se fait par e-mail, à la main.
- **Pas d'alerte de sécurité** (échecs de connexion en rafale, export massif) : voir [incident-violation-de-donnees.md](../rgpd/incident-violation-de-donnees.md).
- **Pas de rotation applicative des secrets** : changer `APP_SECRET` rend illisibles les clés API enregistrées (à ressaisir une à une), il n'existe pas d'outil de rechiffrement ([fuite-de-secret.md](fuite-de-secret.md)).
