# Plan : migration de PostgreSQL 16 vers 19

Demande de Rosy (21/12) : préparer la migration vers PostgreSQL 19 (PR Dependabot #198, à ne pas merger telle quelle). Rien n'est exécuté sur le staging ni la production : cette PR prépare le code, la CI et la procédure.

## Constats (vérifiés avec les vraies images)
- `postgres:19-alpine` stocke ses données dans `/var/lib/postgresql/19/docker` (variable `PGDATA`) et déclare le volume `/var/lib/postgresql`. Le compose actuel monte le volume sur `/var/lib/postgresql/data` : avec un volume 16 existant, le conteneur 19 **refuse de démarrer** (message explicite de l'image), donc la #198 seule casse le déploiement.
- Un fichier de données 16 ne se lit pas en 19. Deux voies : `pg_upgrade` (exige les binaires 16 et 19 ensemble, absents des images officielles) ou **sauvegarde logique puis restauration**. On retient la seconde : les scripts `scripts/backup/` existent, sont testés en CI, chiffrent, et la base est petite.
- Les scripts de sauvegarde n'ont aucune dépendance à la version 16 (sauf des textes et un contrôle de version dans la CI).

## Choix
1. **Nouveau volume** `nuitsignal-db-19` monté sur `/var/lib/postgresql`. L'ancien volume `nuitsignal-db` n'est plus monté mais **n'est jamais supprimé** : c'est le retour arrière.
2. Volume `nuitsignal-backups` inchangé : les sauvegardes faites en 16 restent lisibles en 19.
3. Image `postgres:19-alpine@sha256:…` (digest épinglé) dans le compose et dans les 4 jobs de la CI.
4. **CI** : clients `pg_dump`, `pg_restore`, `psql` 19 (dépôt PGDG) pour le job de sauvegarde ; un **nouveau job « Migration PostgreSQL 16 → 19 »** rejoue exactement la procédure de production : seed sur un serveur 16, sauvegarde avec les clients 16, restauration avec les clients 19 dans un serveur 19, `--strict-counts`, comparaison table par table entre les deux serveurs, puis migrations de l'application rejouées sur la base 19.
5. **Procédure** : `docs/runbooks/migration-postgres-19.md` (pas à pas pour Coolify, staging d'abord, contrôles, retour arrière) ; liens depuis `docs/sauvegardes.md`, le guide technique et le README (version).

## Fichiers
- `docker-compose.yml` (image, volume, commentaires), `.github/workflows/ci.yml`.
- `scripts/backup/compare-databases.sh` : variable facultative `COMPARE_SECOND_PGPORT` pour comparer deux serveurs ; `scripts/backup/test-migration-pg19.sh` (test de la chaîne 16 → 19) ; textes « 16 » de `lib.sh`, `test-chaine.sh`.
- Docs : runbook, `sauvegardes.md`, `guide-technique.md`, `README.md`, `test-de-charge.md` inchangé (mesure historique).

## Vérifications
- Rejeu local avec Docker de toute la chaîne (16 → 19) avant de pousser ; `shellcheck`.
- CI complète verte, y compris le nouveau job, avant merge. Aucun écran modifié : pas de test navigateur nécessaire.
- Relecture par un agent avant push ; la PR #198 est fermée au profit de celle-ci.

## Règles du projet appliquées
Plan avant code, variables d'environnement décrites au plus près, migrations idempotentes (aucune migration SQL ici), relecture par un agent, CI verte avant merge.
