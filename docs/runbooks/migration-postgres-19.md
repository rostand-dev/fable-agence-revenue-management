# Migration de PostgreSQL 16 vers 19 (staging puis production)

> **Gravité : G2 prévue, à planifier** (indisponibilité de l'application pendant la bascule : compter 20 à 30 minutes ; la répétition en CI sur un jeu de données réaliste prend quelques secondes, la durée réelle est à noter au staging). Rien ne presse : la 16 reste maintenue plusieurs années. À faire un moment calme, **staging d'abord**.
> **Ne pas fusionner la PR de migration avant le jour J, ni avant les étapes 1 à 3** : le même `docker-compose.yml` sert au staging et à la production, et Coolify déploierait la 19 sur un volume vide dès la fusion. Pendant l'opération, désactiver le déploiement automatique de la production (ou ne déployer que la branche de la PR, à la main, sur la ressource visée).
> Les scripts, leurs options et les contrôles de la restauration sont dans [`docs/sauvegardes.md`](../sauvegardes.md) : ce runbook ne les recopie pas.

## Pourquoi ce n'est pas un simple changement d'image

- Un dossier de données PostgreSQL 16 **ne se lit pas** en 19 (changement de version majeure). L'image `postgres:19-alpine` refuse d'ailleurs de démarrer sur un ancien volume : c'est ce qui arrivait avec la PR Dependabot #198, à fermer au profit de la PR de migration.
- Depuis PostgreSQL 18, l'image range les données dans `/var/lib/postgresql/19/docker` : le volume se monte sur `/var/lib/postgresql` (et non plus `/data`). Le compose utilise donc un **volume neuf** `nuitsignal-db-19`.
- La méthode retenue est la **sauvegarde logique puis restauration** (`backup.sh` sur le 16, `restore.sh` sur le 19), avec les contrôles d'intégrité des scripts. `pg_upgrade` exigerait les binaires 16 et 19 dans le même conteneur, que les images officielles n'offrent pas.
- **Retour arrière facile** : l'ancien volume `nuitsignal-db` (PostgreSQL 16) n'est ni modifié ni supprimé par la bascule.
- La CI répète cette procédure à chaque changement des scripts ou des migrations (job « Migration PostgreSQL 16 vers 19 »). La répétition (faite localement avant d'écrire ce runbook) a déjà révélé un écart : PostgreSQL 18 enregistre les contraintes `NOT NULL` dans le catalogue, pas la 16 ; l'empreinte de structure les ignore désormais.

## Avant le jour J

1. **Vérifier les sauvegardes** : `docker exec "$DB" cat /backups/LAST_SUCCESS` (moins de 26 h) puis `sh /backup/verify-latest.sh` dans le conteneur `db`. Si l'un des deux échoue, ne pas continuer.
2. **Retrouver `BACKUP_ENCRYPTION_KEY` et `APP_SECRET`** dans le gestionnaire de mots de passe (hors du VPS). Sans la première, aucune sauvegarde ne se lit.
3. **Copier la dernière sauvegarde hors du VPS** (rclone ou `docker cp`, voir `docs/sauvegardes.md`).
4. **Tester `apk add gnupg` dans le conteneur `db` du staging en 19** (`restore.sh` l'installe à la volée et a besoin du réseau) ; en cas de doute, construire l'image dérivée de `docs/sauvegardes.md` avant la bascule. Un échec à l'étape 6 arriverait sur une base déjà vidée.
5. **Archiver l'ancien volume** (filet de sécurité du retour arrière) : `docker run --rm -v <volume-nuitsignal-db>:/v -v /root:/out alpine tar czf /out/nuitsignal-db-pg16.tgz -C /v .` ; ne jamais lancer `docker volume prune` ni `docker system prune --volumes` tant que l'ancien volume existe (il n'est plus monté, donc ils le supprimeraient).
6. Prévenir les utilisatrices et utilisateurs : l'application sera arrêtée environ 30 minutes. Choisir un moment sans exécution PriceLabs prévue.
7. Noter le nom du service Coolify et celui du conteneur `db` (`docker ps | grep db-`).

## Procédure (staging, puis identique en production)

| # | Étape | Contrôle |
|---|---|---|
| 1 | Coolify : **Stop** du service `app` (`db` reste démarré). Noter l'heure (T0). | `app` arrêté : plus d'écriture. |
| 2 | Dans le terminal du conteneur `db` (PostgreSQL 16) : `sh /backup/backup.sh`. | Fin par « Terminé. Sauvegardes présentes : n. » ; `cat /backups/LAST_SUCCESS` à l'heure de l'étape. Noter le nom du fichier `nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc`. |
| 3 | **Copier ce fichier hors du VPS** (avec `.sha256` et `.manifest`). | Copie présente. |
| 4 | Déployer la version du dépôt qui contient cette migration (c'est ici seulement que la PR est fusionnée, ou sa branche déployée à la main). Coolify crée le conteneur `db` en PostgreSQL 19 avec le volume neuf `nuitsignal-db-19`. Le volume `nuitsignal-backups` est conservé : la sauvegarde de l'étape 2 y est toujours. | Le conteneur `db` est « healthy ». |
| 5 | **Arrêter `app` immédiatement** : il redémarre à coup sûr au déploiement (il attend que `db` soit sain), crée des tables vides dans la base 19, relance ses tâches de fond et peut recevoir des appels extérieurs. Tout ce qu'il écrit dans cette fenêtre est effacé par l'étape 6. | `app` arrêté. |
| 6 | Dans le terminal du conteneur `db` (maintenant 19) : `sh /backup/restore.sh --strict-counts --force --i-know-this-is-production --target-db nuitsignal /backups/nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc`. `--force` vide la base 19 neuve avant de restaurer ; `--i-know-this-is-production` est exigé parce que `nuitsignal` est la base en service. | Sortie terminée par « Restauration vérifiée », aucun « ECHEC ». **Au moindre échec : ne rien mettre en service, passer à « Retour arrière ».** |
| 7 | `restore.sh` lance déjà `ANALYZE` (sans arrêter en cas d'échec) : le refaire à la main par sécurité, `psql -U nuitsignal -d nuitsignal -c "ANALYZE"`. | Sans erreur. |
| 8 | Contrôler la version : `psql -U nuitsignal -d nuitsignal -Atc "show server_version"` | Commence par 19. |
| 9 | Coolify : **Start** de `app`. Les migrations de l'application sont déjà au niveau de la sauvegarde (rien à rejouer, la restauration les a contrôlées) ; ouvrir `https://<domaine>/api/health`. | `"status":"ok"` (et `"tenantIsolation":"available"` si `TENANT_RLS=on`). |
| 10 | Se connecter, ouvrir portefeuille, un logement, les réservations et le journal d'audit ; vérifier que les clés API enregistrées (PriceLabs, SuperHote) sont lisibles dans Paramètres (preuve que `APP_SECRET` est le bon). | Écrans corrects, mêmes chiffres qu'avant. |
| 11 | Première sauvegarde faite par le 19 puis test de restauration : `sh /backup/backup.sh` puis `sh /backup/verify-latest.sh`. Les tâches planifiées Coolify restent inchangées (mêmes commandes, conteneur `db`). | Les deux se terminent sans erreur. |
| 12 | Noter l'heure de fin (durée = indisponibilité réelle) et le résultat. | |

**Remarque sur l'écrasement.** Entre les étapes 4 et 6, la base 19 est vide ou presque : ne laisser personne s'inscrire ni saisir. Un compte créé dans cette fenêtre est écrasé par la restauration (la référence est la sauvegarde de l'étape 2). Après l'étape 9, vérifier à l'écran Intégrations que les synchronisations SuperHote et PriceLabs reprennent, et relancer une synchronisation à la main si un événement reçu pendant l'arrêt manque.

## Retour arrière

- **Avant l'étape 9 (application jamais redémarrée sur la 19)** : aucune donnée n'a été perdue. Rétablir le compose précédent (revert du commit de migration, redéploiement) : le conteneur `db` repasse en PostgreSQL 16 sur l'ancien volume `nuitsignal-db`, intact. Démarrer `app`.
- **Après l'étape 9 (des écritures ont eu lieu sur la 19)** : le même retour est possible mais **les écritures faites depuis la bascule sont perdues** : un dump PostgreSQL 19 ne se restaure pas dans un PostgreSQL 16. Pour en garder une partie, exporter avant le retour les tables concernées depuis la 19 (`pg_dump --format=plain --data-only -t <table>`) et les réinsérer à la main ; sinon, elles sont perdues. D'où la période d'observation ci-dessous.
- **Dans les deux cas** : les sauvegardes faites par la 19 (étape 11 et suivantes) sont illisibles en 16 et la rotation les compte avec les autres : après le retour en 16, les sortir de `/backups`, puis lancer `sh /backup/backup.sh` tout de suite ; la sauvegarde de l'étape 2 (copiée hors du VPS à l'étape 3) reste la référence.
- Le staging sert à répéter : une fois la procédure faite et chronométrée là-bas, la production est la même sans surprise.

## Après la bascule

1. **Observer 7 jours** (la rotation garde 7 sauvegardes quotidiennes : **ne pas supprimer la copie hors VPS de l'étape 3** avant la fin) : `LAST_SUCCESS` à jour chaque nuit, test mensuel de restauration (`verify-latest.sh`), journal de l'application sans erreur de base.
2. Après les 7 jours et une dernière sauvegarde copiée hors du VPS : supprimer l'ancien volume (`docker volume ls | grep nuitsignal-db`, il porte le préfixe du service Coolify et ne se termine pas par `-19`, puis `docker volume rm <nom>`). **Ne supprimer que celui-là.**
3. Retirer de la CI le job « Migration PostgreSQL 16 vers 19 » (`ci.yml`) et `scripts/backup/test-migration-pg19.sh`, devenus inutiles ; les images `postgres` du CI se relèvent à la main avec celle du compose.
4. Pour les environnements de prévisualisation (Preview) : rien à migrer, chaque préversion crée sa propre base jetable en 19.

## Si la bascule échoue : où chercher

| Symptôme | Cause probable |
|---|---|
| `db` redémarre en boucle avec « in 18+, these Docker images are configured to store database data… » | Le volume monté est l'ancien (`nuitsignal-db`) ou le montage est encore `/var/lib/postgresql/data` : vérifier le compose déployé. |
| `restore.sh` refuse : « base en service » | Il manque `--i-know-this-is-production` (voulu : la base `nuitsignal` est celle de l'application). |
| `restore.sh` refuse : « n'est pas vide » | Il manque `--force` (la base 19 contient les tables vides créées par `app`). |
| « gpg » ne se déchiffre pas | Mauvaise `BACKUP_ENCRYPTION_KEY` dans Coolify : remettre celle du gestionnaire de mots de passe. |
| Clés API illisibles après le démarrage | `APP_SECRET` différente de l'ancienne : remettre l'originale (voir `docs/sauvegardes.md`). |
