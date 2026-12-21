# Sauvegardes et restauration testée (US-121)

> Base en **PostgreSQL 19** depuis la migration ; la procédure de changement de version majeure est dans [`runbooks/migration-postgres-19.md`](runbooks/migration-postgres-19.md). Un dump se restaure dans la même version majeure ou une plus récente, jamais dans une plus ancienne.

Blueprint §16.5 : sauvegardes chiffrées et test de restauration. Objectifs : **RPO 24 h** (on peut perdre au plus un jour de données) et **RTO 8 h** (service rétabli en 8 h au plus après un sinistre).

Tout est dans `scripts/backup/` (shell POSIX, aucun paquet à installer dans le dépôt) :

| Script | Rôle |
|---|---|
| `backup.sh` | `pg_dump` (format custom, compressé) chiffré par `gpg` (AES-256, intégrité authentifiée), somme SHA-256, manifeste, rotation. |
| `restore.sh` | Vérifie la somme, déchiffre, restaure dans une base cible, puis contrôles d'intégrité. |
| `verify-latest.sh` | Test mensuel : restaure la dernière sauvegarde dans une base jetable, contrôle, supprime. |
| `compare-databases.sh` | Compare deux bases table par table (comptages et empreintes). |
| `test-chaine.sh`, `seed-test-data.ts` | Test automatisé de toute la chaîne (CI, job « Sauvegarde et restauration »). |

## Ce qui est sauvegardé, et ce qui ne l'est pas

- **La base PostgreSQL entière** (`nuitsignal`) : données, schéma, déclencheurs, politiques RLS, table des migrations Drizzle.
- **Pas les secrets de l'application.** Deux valeurs doivent être conservées *à part*, dans un gestionnaire de mots de passe, hors du VPS :
  - `BACKUP_ENCRYPTION_KEY` : sans elle, aucune sauvegarde n'est lisible. Aucun moyen de la retrouver.
  - `APP_SECRET` (`SERVICE_PASSWORD_64_APPSECRET`) : elle chiffre les clés API enregistrées (PriceLabs, SuperHote, modèles). Une base restaurée avec une autre `APP_SECRET` est complète mais ses clés API sont illisibles (à ressaisir).
  - Le mot de passe PostgreSQL (`SERVICE_PASSWORD_POSTGRES`) se régénère : une base restaurée prend le mot de passe de la base cible.
- Le dépôt est public : aucune de ces valeurs n'y figure. Dans le dépôt, seules les variables (noms, descriptions, défauts sûrs) sont déclarées.

## Fonctionnement

- Fichiers produits dans `BACKUP_DIR` (volume `nuitsignal-backups`) :
  `nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc` (la sauvegarde chiffrée), `.sha256` (somme du fichier chiffré), `.manifest` (algorithme de chiffrement et paramètres, niveau de migrations, comptages par table, empreinte de structure : déclencheurs, politiques RLS, contraintes, index, fonctions). Pas de secret dans le manifeste ; il ne sert qu'aux contrôles.
- **Un seul instantané** : `backup.sh` garde une session PostgreSQL ouverte (`pg_export_snapshot`) ; le manifeste et `pg_dump --snapshot` lisent la base dans exactement le même état, même si l'application écrit pendant la sauvegarde. Les comptages du manifeste sont donc exacts, et `--strict-counts` (test mensuel) ne produit pas de faux échec.
- **Chiffrement : GnuPG symétrique** (`gpg --symmetric --cipher-algo AES256`), clé dérivée de `BACKUP_ENCRYPTION_KEY` par S2K itéré salé (SHA-512, 65 011 712 itérations), paquet à **intégrité protégée** (MDC). Pourquoi pas `openssl enc` (AES-CBC) : il n'authentifie rien, or `pg_restore` s'exécute en superutilisateur ; un fichier falsifié accompagné d'un `.sha256` recalculé pourrait injecter du SQL. Avec gpg, tout octet modifié fait échouer le déchiffrement (« encrypted message has been manipulated »). La clé passe par un descripteur de fichier (`--passphrase-fd 3`, alimenté par le shell) : jamais dans la ligne de commande (`ps`), sur le disque ni dans les journaux. Le dossier personnel gpg est un dossier temporaire jetable (aucun trousseau, agent arrêté à la sortie). Le flux `pg_dump -> gpg -> fichier` ne laisse aucune copie en clair. L'algorithme et ses paramètres sont écrits dans le manifeste (`meta|cipher|…`) et **relus à la restauration** : un manifeste ou un fichier qui ne correspond pas (par exemple une ancienne sauvegarde openssl, jamais mise en production et non relue) est refusé avant tout déchiffrement.
- **Installer gpg.** `gpg` (GnuPG 2.1 ou plus) est présent sur un VPS Debian/Ubuntu ; l'image `postgres:19-alpine` ne l'embarque pas. Les scripts exécutent alors `apk add --no-cache gnupg` (en root, réseau nécessaire ; une erreur d'installation s'affiche telle quelle et arrête le script). Ce paquet est réinstallé à chaque recréation du conteneur. Pour ne pas dépendre du réseau au moment de la sauvegarde, construire une **image dérivée** :

  ```dockerfile
  FROM postgres:19-alpine
  RUN apk add --no-cache gnupg
  ```

  puis, dans `docker-compose.yml`, remplacer `image: postgres:19-alpine@sha256:…` du service `db` par `build: ./docker/db-gnupg` (dossier contenant ce Dockerfile). Rien n'est à changer dans les scripts.
- **Refus de sauvegarder en clair** : sans `BACKUP_ENCRYPTION_KEY` (ou si elle fait moins de 32 caractères), `backup.sh` s'arrête en erreur avant toute écriture.
- Contrôle immédiat après chaque sauvegarde : déchiffrement du fichier entier (donc authentifié) et relecture du **sommaire** du dump. Les données des tables ne sont pas relues ici : elles ne sont validées que par une vraie restauration (test mensuel, `verify-latest.sh`). Code de sortie non nul au moindre échec (la tâche planifiée apparaît alors en échec).
- **Signaux et dossiers temporaires** : le dossier de travail `.tmp.*` est supprimé à la sortie, y compris sur `INT`, `TERM` et `HUP` (le nettoyage a lieu quand l'étape en cours se termine). Seul `SIGKILL` peut en laisser un ; la rotation supprime les `.tmp.*` de plus de 24 h.
- **Rotation** : `BACKUP_KEEP_DAILY` quotidiennes (7 par défaut) = **une sauvegarde par jour** (`AAAAMMJJ`, la plus récente du jour) pour les 7 derniers jours où il en existe une ; plusieurs sauvegardes le même jour (essai manuel) ne comptent que pour une. Plus, pour les `BACKUP_KEEP_MONTHLY` derniers mois (12 par défaut), la plus ancienne de chaque mois. Elle ne supprime que des fichiers `nuitsignal-*.dump.enc` (et leurs `.sha256`, `.manifest`), et seulement après une sauvegarde réussie, **sans jamais supprimer celle qui vient d'être créée**.
- Limite : l'intégrité est authentifiée par gpg (MDC), mais **gpg n'écrit pas moins le texte clair avant d'avoir vérifié la marque d'intégrité (placée à la fin du flux)**. `restore.sh` déchiffre donc d'abord le fichier entier vers `/dev/null` (échec = refus avant toute écriture en base), puis contrôle aussi le statut du déchiffrement pendant la vraie restauration ; si celui-ci échoue (fichier remplacé entre les deux lectures), la base cible est vidée et le script s'arrête. La somme SHA-256 reste utile (corruption, troncature, message clair) mais n'est pas une protection contre la falsification : celle-ci repose sur la clé. Une personne qui connaît `BACKUP_ENCRYPTION_KEY` peut fabriquer une sauvegarde valide : la garder hors du VPS. Stocker aussi les sauvegardes dans un espace à accès restreint (ci-dessous). Un attaquant qui pourrait remplacer le fichier exactement entre le contrôle et la restauration est couvert par le vidage automatique, pas par une impossibilité technique.

## Planifier la sauvegarde quotidienne

`docker-compose.yml` monte déjà les scripts (`./scripts/backup` en lecture seule sur `/backup`) et le volume `nuitsignal-backups` (sur `/backups`) dans le service `db`, et lui transmet les variables `BACKUP_*`. Coolify génère `BACKUP_ENCRYPTION_KEY` (variable `SERVICE_PASSWORD_64_BACKUPKEY`) au premier déploiement : **la copier tout de suite** (Environment Variables du service, bouton d'affichage du secret) dans le gestionnaire de mots de passe.

### Option A : Scheduled Tasks de Coolify (recommandée)

Dans le service, onglet **Scheduled Tasks** → ajouter :

| Champ | Valeur |
|---|---|
| Name | `Sauvegarde quotidienne` |
| Command | `sh /backup/backup.sh` |
| Frequency | `0 3 * * *` (3 h du matin ; l'heure du serveur de Coolify s'applique) |
| Container | `db` |
| Timeout | à régler (voir ci-dessous) |

**Délai d'exécution (Timeout) de la tâche.** Coolify arrête la commande au bout de ce délai (valeur par défaut courte, de l'ordre de quelques minutes selon la version : à vérifier dans l'interface). Le régler à bien plus que la durée mesurée de la sauvegarde sur la base réelle (ordre de grandeur : 3 600 s pour la sauvegarde, 7 200 s pour le test de restauration) : une sauvegarde interrompue par le délai ne publie rien (le fichier chiffré n'est déplacé qu'à la fin) mais n'est pas faite. Si le processus est tué sans pouvoir se nettoyer (`SIGKILL`), il laisse un dossier `.tmp.*` dans `/backups` que la rotation de la sauvegarde suivante supprime au bout de 24 h. Un délai trop court se voit aussi à `LAST_SUCCESS` qui ne bouge plus.

Ajouter la tâche mensuelle de contrôle : `Test de restauration`, commande `sh /backup/verify-latest.sh`, fréquence `0 5 1 * *` (le 1er de chaque mois à 5 h), conteneur `db`. Les exécutions et leur journal sont visibles dans la tâche ; activer les notifications Coolify pour être prévenue d'un échec.

### Option B : cron sur le VPS

```cron
# /etc/cron.d/nuitsignal-sauvegarde : tous les jours à 3 h
0 3 * * * root docker exec $(docker ps -qf name=db-<uuid-du-service>) sh /backup/backup.sh >> /var/log/nuitsignal-sauvegarde.log 2>&1
```

(`docker ps | grep postgres` donne le nom du conteneur ; il porte l'identifiant du service Coolify.)

Si le montage `./scripts/backup` n'est pas disponible dans votre déploiement Coolify : copier les scripts dans le conteneur (`docker cp scripts/backup <conteneur>:/backup`) ou les exécuter depuis le VPS avec un client PostgreSQL de la même version majeure que le serveur (19) et `PGHOST` pointant vers la base.

### Première exécution : vérifier

```sh
# Dans le terminal du conteneur db (Coolify : Terminal) ou via docker exec
sh /backup/backup.sh            # doit se terminer par « Terminé. Sauvegardes présentes : 1. »
ls -l /backups                  # .dump.enc, .sha256, .manifest, LAST_SUCCESS
cat /backups/LAST_SUCCESS       # date de la dernière réussite (surveillance du RPO)
sh /backup/verify-latest.sh     # restaure dans une base jetable et contrôle : à lancer une fois tout de suite
```

## Stocker hors du VPS

Une sauvegarde sur le même disque que la base ne protège pas d'un VPS perdu. Les fichiers sont chiffrés : ils peuvent aller chez un hébergeur de stockage sans confier de données lisibles. Une option simple, sans rien imposer : **rclone** vers un stockage compatible S3 (Scaleway, OVH, Backblaze B2, Wasabi, etc.). Les identifiants du stockage se configurent **sur le VPS** (`rclone config`, fichier `/root/.config/rclone/rclone.conf`), jamais dans le dépôt.

```cron
# /etc/cron.d/nuitsignal-copie-externe : tous les jours à 4 h, après la sauvegarde de 3 h
0 4 * * * root docker run --rm -v /root/.config/rclone:/config/rclone:ro -v <volume>:/backups:ro rclone/rclone copy /backups stockage:nuitsignal-sauvegardes --include "nuitsignal-*" >> /var/log/nuitsignal-copie.log 2>&1
```

- `<volume>` : nom complet du volume, `docker volume ls | grep nuitsignal-backups` (Coolify le préfixe par l'identifiant du service).
- `copy` (et non `sync`) : une suppression locale par la rotation n'efface pas la copie distante. Régler la durée de rétention côté stockage (règle de cycle de vie du bucket, par exemple 13 mois).
- Alternative sans rien installer : `scp`/`rsync` du dossier du volume vers une autre machine, ou le stockage S3 intégré de Coolify pour les sauvegardes de ressources.
- Conserver la clé `BACKUP_ENCRYPTION_KEY` ailleurs que dans ce stockage (gestionnaire de mots de passe).

## Restaurer, pas à pas (RTO 8 h)

À chronométrer à chaque exercice (colonne « Durée » : noter l'heure de chaque étape). Durées indicatives pour une base de quelques centaines de Mo.

| # | Étape | Durée visée |
|---|---|---|
| 1 | Décider de restaurer ; noter l'heure de début (T0) et celle de la dernière sauvegarde utilisable (perte = écart avec l'incident). | 15 min |
| 2 | Réunir : la clé `BACKUP_ENCRYPTION_KEY` et `APP_SECRET` (gestionnaire de mots de passe), le fichier `.dump.enc` **et ses `.sha256` / `.manifest`** (volume du VPS ou stockage externe). | 30 min |
| 3 | Si le VPS est perdu : nouveau VPS, Coolify, redéployer ce dépôt (Docker Compose) ; **remettre `APP_SECRET` et `BACKUP_ENCRYPTION_KEY` aux valeurs d'origine** dans Environment Variables. Si le VPS est intact, passer à 4. | 1 h 30 |
| 4 | **Arrêter le service `app`** (Coolify : Stop sur `app`, `db` reste démarré) : il ne doit pas écrire pendant la restauration, ni créer ses tables dans une base vide. | 5 min |
| 5 | Copier la sauvegarde dans `/backups` du conteneur `db` (si elle vient du stockage externe) : `rclone copy stockage:nuitsignal-sauvegardes /chemin-du-volume --include "nuitsignal-AAAAMMJJ*"`, ou `docker cp`. | 15 min |
| 6 | Restaurer dans une **base neuve**, sans toucher à la base en service : `sh /backup/restore.sh --target-db nuitsignal_restauree /backups/nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc`. Le script vérifie la somme, déchiffre, restaure en une transaction, puis contrôle (migrations, comptages, structure, journal d'audit en ajout seul, RLS, requêtes métier). Il se termine par « Restauration vérifiée ». **Tout échec s'arrête là : ne rien mettre en service.** | 10 à 60 min |
| 7 | Mettre en service : soit pointer `DATABASE_URL` du service `app` vers la base restaurée (Environment Variables, ou renommer les bases : `ALTER DATABASE nuitsignal RENAME TO nuitsignal_ancienne; ALTER DATABASE nuitsignal_restauree RENAME TO nuitsignal;` base `app` arrêtée et sans connexion active), soit, si la base `nuitsignal` est vide (nouveau VPS, `app` jamais démarré), restaurer directement avec `--target-db nuitsignal`. Pour écraser une base non vide : `--force` (vide les schémas `public` et `drizzle`, à ne faire qu'en connaissance de cause). La base en service (`nuitsignal` dans le conteneur `db`) est refusée même avec `--force` : il faut ajouter `--i-know-this-is-production`, ou passer par une base neuve puis la renommer (ci-dessus). | 15 min |
| 8 | Démarrer `app` : les migrations manquantes (sauvegarde plus ancienne que le code) s'appliquent au démarrage. Contrôler `https://<domaine>/api/health` (`"status":"ok"`) et ouvrir quelques écrans (logements, réservations, journal d'audit). Remettre les tâches planifiées. | 30 min |
| 9 | Consigner : heure de fin (durée totale = RTO réalisé), perte réelle (RPO réalisé), incidents. Si RTO > 8 h ou RPO > 24 h : revoir la procédure. | 15 min |

Options de `restore.sh` : `--target-db NOM` (obligatoire), `--force` (écrase une base non vide ; sans lui, refus ; **si la restauration échoue ensuite, la base a été vidée** : le message le dit, l'ancien contenu n'existe plus), `--i-know-this-is-production` (obligatoire **en plus** pour viser la base en service, c'est-à-dire `POSTGRES_DB` ou `PGDATABASE` : sans lui, refus même avec `--force` ; préférer restaurer dans une base neuve), `--strict-counts` (un comptage différent du manifeste fait échouer au lieu d'avertir), `--migrations-dir drizzle` (compare le niveau de migrations au journal du code, utile en exercice depuis un poste de développement). Connexion par `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` ; dans le conteneur `db`, les variables `POSTGRES_*` servent de repli.

### Depuis un poste de développement (hors Coolify)

```sh
export BACKUP_ENCRYPTION_KEY='…'                      # saisie à la main, jamais dans un fichier
export PGHOST=localhost PGUSER=postgres PGPASSWORD=…
sh scripts/backup/restore.sh --migrations-dir drizzle --target-db nuitsignal_exercice nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc
```

## Contrôles effectués à chaque restauration

1. Somme SHA-256 du fichier (altération, troncature) ; paramètres de chiffrement du fichier et du manifeste (AES-256, intégrité protégée) ; déchiffrement authentifié du fichier entier et lecture du sommaire (mauvaise clé, fichier modifié même avec une somme recalculée) ; statut du déchiffrement contrôlé de nouveau pendant la vraie restauration.
2. Base cible vide, sinon refus (sauf `--force`).
3. Restauration en une seule transaction, arrêt à la première erreur : une restauration partielle ne reste jamais en place.
4. Niveau de migrations Drizzle égal à celui de la sauvegarde (et du code avec `--migrations-dir`).
5. Comptages par table égaux au manifeste (le manifeste et le dump viennent du même instantané : `--strict-counts` est fiable et utilisé par le test mensuel ; sans lui, simple avertissement).
6. Empreinte de structure égale : déclencheurs, politiques RLS, activation RLS, contraintes, index, fonctions ; aucune contrainte non validée.
7. **Journal d'audit en ajout seul** : un essai (annulé) de `TRUNCATE`, `UPDATE` et `DELETE` sur `audit_events` doit être refusé par les déclencheurs restaurés.
8. **Isolation RLS** : le rôle `nuitsignal_app` (recréé si absent, car `pg_dump` ne sauvegarde pas les rôles) ne voit aucun logement sans tenant et seulement ceux du tenant demandé.
9. Requêtes métier : propriétaires, logements, annonces, réservations (nuits, montants), journal d'audit ; incohérences (nuits ≠ dates, réservations ou annonces sans logement) à zéro.

## Tests automatisés

- **CI**, job « Sauvegarde et restauration » (`.github/workflows/ci.yml`) : PostgreSQL 19 jetable, migrations et seed de démonstration (`seed-test-data.ts`, deux propriétaires), clé générée pour le job (aucun secret), sauvegarde, restauration dans une base vierge, comparaison des comptages et empreintes de **toutes** les tables (`compare-databases.sh`), puis cas d'échec : mauvaise clé, fichier altéré ou tronqué (y compris avec une somme recalculée : refus par l'authentification gpg), ancien format, manifeste d'un autre algorithme, somme absente, base cible non vide, base en service refusée, échec après `--force`, sauvegarde sans clé, signal `TERM` en cours de sauvegarde, écriture concurrente pendant le dump (`--strict-counts`), déclencheur d'ajout seul supprimé, RLS désactivée, rotation. Le job lance aussi `shellcheck -s sh -x scripts/backup/*.sh`. Un second job, « Migration PostgreSQL 16 vers 19 », répète la bascule de version (sauvegarde sur un serveur 16, restauration sur un serveur 19) : voir [le runbook de migration](runbooks/migration-postgres-19.md). Ils ne tournent sur une PR que si `scripts/backup/`, `drizzle/`, `drizzle.config.ts`, `src/` (le seed importe des services), `docker-compose.yml`, `package*.json` ou la CI changent. **Ils ne sont pas dans les checks requis de `main`** : c'est à la propriétaire de les ajouter dans la protection de branche (Settings → Branches), noms des checks : « Sauvegarde et restauration » et « Migration PostgreSQL 16 vers 19 ».
- **Vitest** (`npm test`, `scripts/backup/backup.test.ts`) : refus sans clé, réglages invalides, rotation (une par jour, fichier protégé, `.tmp.*` périmés), refus de la base en service, chiffrement gpg (aller-retour, fichier modifié, mauvaise clé), variables documentées.
- En local : `createdb` une base, `DATABASE_URL=… npx tsx scripts/backup/seed-test-data.ts`, puis `BACKUP_TEST_SOURCE_DB=<base> PGHOST=localhost PGUSER=postgres PGPASSWORD=… sh scripts/backup/test-chaine.sh`.

## Exercice mensuel (le 1er du mois)

1. La tâche planifiée `sh /backup/verify-latest.sh` s'exécute (sinon la lancer à la main). Elle refuse une dernière sauvegarde de plus de `BACKUP_MAX_AGE_HOURS` heures (RPO), restaure dans `nuitsignal_verification` avec `--strict-counts`, puis supprime cette base.
2. Vérifier que la copie hors VPS existe et date de moins de 24 h (`rclone lsl stockage:nuitsignal-sauvegardes | tail`).
3. Une fois par trimestre, faire l'exercice complet chronométré (tableau ci-dessus) sur un autre poste, à partir de la **copie externe** et de la clé du gestionnaire de mots de passe : c'est la seule preuve que la clé et la copie sont bonnes.
4. Noter la date, la durée et le résultat.
