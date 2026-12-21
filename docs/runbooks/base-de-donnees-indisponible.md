# Base de données indisponible, ou disque plein

> **Gravité par défaut : G1.** Pas d'alerte d'exploitation dédiée : les alertes sont **écrites dans la base** (`platform_alerts`), donc rien ne peut s'ouvrir tant qu'elle est injoignable (voir « Manques constatés »). La détection vient de `/api/health`, de Coolify ou d'un propriétaire.
> Voir aussi : [application-indisponible.md](application-indisponible.md) (premiers gestes), [restauration-sauvegarde.md](restauration-sauvegarde.md) si la base est perdue ou corrompue.

## Symptômes et détection

| Ce qu'on voit | Où |
|---|---|
| `GET /api/health` répond **503** `{"status":"degraded"}` alors que `GET /api/health/live` répond 200 | santé (le processus vit, la base non) ; `HEALTHCHECK` Docker de `app` |
| Conteneur `db` « unhealthy », « Exited » ou « Restarting » | Coolify, `docker ps -a` ; son `healthcheck` est `pg_isready -U nuitsignal -d nuitsignal` (toutes les 5 s) |
| Pages d'erreur, actions qui échouent, formulaires qui ne répondent pas | propriétaires ; journaux `"msg":"erreur serveur"` avec `err.message` du type `connect ECONNREFUSED`, `the database system is starting up`, `terminating connection due to administrator command`, `could not write to file`, `No space left on device` |
| Ligne `"msg":"battement non enregistré"` / `"fin de battement non enregistrée"` (niveau `error`) | les tâches planifiées ne peuvent plus écrire leur battement |
| Les 6 tâches passent « En retard » une fois la base revenue | écran Santé, alertes `job:*` ouvertes au premier passage de `ops-watch` qui peut écrire |
| `/api/health` 200 mais lent, ou connexions refusées (`too many clients`) | pool de 10 connexions par processus (`src/db/index.ts`) ; `pg_stat_activity` |
| Le disque du VPS est plein | `df -h` ; Postgres s'arrête avec `PANIC: could not write to file "pg_wal/…": No space left on device` |

Rien n'avertit de la saturation du disque avant qu'elle ne survienne : un coup d'œil mensuel à `df -h` est à ajouter à l'exercice de restauration.

## Diagnostic pas à pas

1. **Le conteneur de base tourne-t-il ?**
   ```sh
   docker ps -a --format 'table {{.Names}}\t{{.Status}}' | grep 'db-'
   docker exec "$DB" pg_isready -U nuitsignal -d nuitsignal         # « accepting connections » attendu
   docker logs --tail 100 "$DB"                                      # journaux PostgreSQL (texte, pas JSON)
   ```
   Lignes qui comptent : `database system was not properly shut down; automatic recovery in progress` (reprise automatique, attendre), `FATAL: the database system is starting up`, `PANIC` / `No space left on device` (disque), `FATAL: password authentication failed` (mot de passe : voir 4), `could not open file` / `invalid page header` (corruption : restauration).
2. **Disque** :
   ```sh
   df -h / /var/lib/docker
   docker exec "$DB" df -h /var/lib/postgresql /backups
   docker system df                                                  # images, conteneurs, volumes, cache de build
   docker volume ls | grep nuitsignal                                # nuitsignal-db-19 et nuitsignal-backups (préfixés par l'identifiant du service)
   ```
   Les sauvegardes sont sur un volume **séparé** de la base (`nuitsignal-backups`) mais sur **le même disque** du VPS : un disque plein les touche aussi. Rotation : 7 quotidiennes + 12 mensuelles.
3. **Qui occupe la place ?** (si la base répond) :
   ```sql
   select pg_size_pretty(pg_database_size('nuitsignal')) as base;
   select c.relname as table, pg_size_pretty(pg_total_relation_size(c.oid)) as taille
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' order by pg_total_relation_size(c.oid) desc limit 10;
   ```
   Hors base : `docker ps -q | xargs docker inspect --format '{{.Name}} {{.LogPath}}' | while read n p; do echo "$(du -sh "$p" | cut -f1) $n"; done | sort -rh | head` (journaux de conteneurs), `du -sh /var/lib/docker/*`.
4. **Authentification** : si `app` journalise `password authentication failed` alors que `db` tourne, `DATABASE_URL` de `app` et `POSTGRES_PASSWORD` de `db` ne portent plus le même mot de passe (tous deux dérivent de `SERVICE_PASSWORD_POSTGRES`). Voir [fuite-de-secret.md](fuite-de-secret.md) (§ mot de passe Postgres) : le mot de passe stocké dans le volume est celui du **premier** démarrage ; changer la variable ne le change pas dans la base.
5. **Connexions** (si saturation) :
   ```sql
   select state, count(*) from pg_stat_activity where datname = 'nuitsignal' group by 1 order by 2 desc;
   select pid, now() - xact_start as duree, state, left(query, 120) from pg_stat_activity where datname = 'nuitsignal' and xact_start is not null order by xact_start limit 10;
   ```
6. **Migrations** : `select count(*) from drizzle.__drizzle_migrations;` doit égaler le nombre d'entrées de `drizzle/meta/_journal.json` (l'écran Santé l'affiche).

## Mitigation

1. **Base arrêtée sans corruption** (arrêt, redémarrage du VPS, reprise automatique) : `docker start "$DB"` ou Coolify → **Start** sur `db`. PostgreSQL rejoue son journal (WAL) au démarrage ; attendre `pg_isready`. Ensuite, **redémarrer `app`** (Coolify → Restart sur `app`) : si la base manquait au démarrage de `app`, le résultat des migrations est mémorisé et les tâches planifiées ne sont pas lancées tant que le processus n'est pas relancé.
2. **Disque plein**, du moins risqué au plus risqué :
   1. Libérer **hors de la base**, sans toucher aux volumes : `docker image prune -f`, `docker builder prune -f` (anciennes images et cache de build laissés par les déploiements), journaux système (`journalctl --vacuum-size=200M`), journaux de conteneurs trop gros (les copier si besoin avant). **Ne jamais** utiliser `docker system prune --volumes` ni `docker volume prune` : ils suppriment tout volume qu'aucun conteneur ne référence plus (service supprimé ou recréé, par exemple) : `nuitsignal-db-19` et `nuitsignal-backups` en font partie dans ce cas.
   2. Si la place manque encore : **agrandir le disque** chez l'hébergeur (le plus sûr), puis redémarrer `db`.
   3. En dernier recours seulement, après avoir fait une sauvegarde fraîche (`docker exec "$DB" sh /backup/backup.sh`) et copié le fichier hors du VPS : alléger les tables qui n'ont pas de purge (`webhook_deliveries` : livraisons `PROCESSED` ou `IGNORED` anciennes ; `agent_runs`). Ce nettoyage n'est **pas automatique** ni fourni par l'application, et ne doit jamais toucher `audit_events` (journal en ajout seul, déclencheurs qui refusent `UPDATE` et `DELETE`) ni `external_writes` (preuve des écritures PriceLabs). `VACUUM FULL` exige de la place libre : à éviter disque plein.
   4. Ne jamais supprimer à la main des fichiers dans `pg_wal` ou dans le volume `nuitsignal-db-19` : corruption.
3. **Base qui ne démarre plus** (corruption, `invalid page header`, volume perdu) : ne pas improviser, passer à [restauration-sauvegarde.md](restauration-sauvegarde.md). Avant tout, copier le volume tel quel si l'espace le permet (`docker run --rm -v <volume-nuitsignal-db-19>:/v -v /tmp:/out alpine tar czf /out/db-avant-restauration.tgz -C /v .`) : elle servira à l'analyse et à récupérer ce qui est postérieur à la dernière sauvegarde.
4. **Saturation de connexions** : redémarrer `app` libère ses 10 connexions ; chercher la requête longue (§ 5) avant de la laisser recommencer. `select pg_terminate_backend(<pid>)` arrête une session précise.
5. **Mot de passe désaligné** : réaligner **dans la base** plutôt que dans l'application (l'inverse change `DATABASE_URL` de `app`) : `docker exec -i "$DB" psql -U nuitsignal -d nuitsignal -c "alter user nuitsignal password '<valeur de SERVICE_PASSWORD_POSTGRES>'"` (taper la valeur dans la session `psql` interactive plutôt que dans la ligne de commande, qui reste dans l'historique du shell et dans `ps`).
6. En attendant : aucune action externe n'est tentée sans pouvoir lire l'état courant (`docs/epic-9-execution-pricelabs.md`, principe 5) ; une base absente rend toute écriture PriceLabs impossible (le journal d'idempotence `external_writes` est écrit avant l'envoi). Rien à couper.

## Retour à la normale et vérification

1. `docker exec "$DB" pg_isready -U nuitsignal -d nuitsignal` puis `curl -s https://<domaine>/api/health` : `"database":"ok"`.
2. Écran **Santé de la plateforme** : migrations « à jour » ; les 6 tâches repassent « À l'heure » (10 à 45 s après le démarrage de `app`, le décompte du retard repart du démarrage).
3. Intégrité d'ensemble après une reprise sur arrêt brutal :
   ```sql
   select count(*) as logements from properties;
   select max(created_at) as dernier_audit from audit_events;
   select job, max(finished_at) filter (where status = 'OK') as dernier_ok from job_heartbeats group by job order by job;
   ```
4. Disque : `df -h` sous 80 % avec une marge pour 30 jours de croissance ; relever la taille de la base pour la comparer le mois suivant.
5. Lancer une sauvegarde à la main (`docker exec "$DB" sh /backup/backup.sh`, doit se terminer par « Terminé. ») et vérifier `cat /backups/LAST_SUCCESS`.
6. Les écritures en cours au moment de la panne se règlent seules : une action restée « en exécution » plus de 8 minutes déclenche l'alerte `STUCK` ([pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md)) ; les tâches en arrière-plan interrompues sont reprises ou closes en erreur au démarrage.

## Communication

- Panne de base de plus de 30 minutes : même message que pour l'indisponibilité de l'application ([application-indisponible.md](application-indisponible.md), § Communication).
- **Perte de données** (restauration d'une sauvegarde plus ancienne) : dire l'heure de la sauvegarde utilisée, donc ce qui est perdu (au plus 24 h : RPO) ; chaque propriétaire doit pouvoir vérifier ses dernières décisions et réservations. Liste des espaces à prévenir :
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id where u.role = 'OWNER' order by t.name;
  ```

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md). Propre à cette situation : taux de remplissage du disque au moment de la panne et croissance par mois (quelle table) ; fraîcheur de la dernière sauvegarde (`LAST_SUCCESS`) ; temps entre la panne et la détection ; décision de purge à prendre pour les tables sans conservation (le chantier de durées de conservation est dans [politique-de-conservation.md](../rgpd/politique-de-conservation.md)).

## Manques constatés

- **Alerte impossible pendant la panne** : `platform_alerts` et `job_heartbeats` sont dans la base ; seuls Coolify et une sonde extérieure sur `/api/health` (503) préviennent.
- **Aucune alerte de remplissage du disque** ni de taille de base ; le volume des sauvegardes partage le disque de la base.
- **`ensureMigrated` n'est pas retenté** après un échec (`src/db/index.ts`) : redémarrer `app` après le retour de la base.
- **Aucun écouteur d'erreur sur le pool `pg`** (`src/db/index.ts`) : à la lecture du code, une coupure brutale des connexions (arrêt de `db`) peut faire tomber le processus `app`, que Docker relance (`restart: unless-stopped`). À vérifier à la prochaine panne de base .
- **Pas de purge automatique** de `webhook_deliveries`, `agent_runs`, `source_snapshots` (hors `job_heartbeats`, conservés 35 jours).
