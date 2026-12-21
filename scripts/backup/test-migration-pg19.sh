#!/bin/sh
# NuitSignal : répétition de la migration PostgreSQL 16 -> 19 par sauvegarde puis restauration (docs/runbooks/migration-postgres-19.md).
# Utilisé par la CI (job « Migration PostgreSQL 16 vers 19 ») et lançable en local. Rien n'est écrit sur la base source ; les bases cibles (_pg19 et _pg19_2) sont créées puis supprimées (BACKUP_TEST_KEEP=1 les conserve).
# Prérequis : un serveur 16 et un serveur 19 qui tournent, la base source déjà migrée et alimentée (seed-test-data.ts), gpg.
# Variables : MIGRATION_SOURCE_DB (base source), MIGRATION_SOURCE_PORT et MIGRATION_TARGET_PORT (ports des deux serveurs), MIGRATION_SOURCE_BIN et
# MIGRATION_TARGET_BIN (dossiers des clients pg_dump/pg_restore/psql 16 et 19, comme /usr/lib/postgresql/16/bin) ; connexion par PGHOST, PGUSER, PGPASSWORD (identiques sur les deux serveurs).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh source-path=SCRIPTDIR
. "$here/lib.sh"
SRC=${MIGRATION_SOURCE_DB:?MIGRATION_SOURCE_DB manquant}
SRC_PORT=${MIGRATION_SOURCE_PORT:?MIGRATION_SOURCE_PORT manquant}
DST_PORT=${MIGRATION_TARGET_PORT:?MIGRATION_TARGET_PORT manquant}
SRC_BIN=${MIGRATION_SOURCE_BIN:?MIGRATION_SOURCE_BIN manquant}
DST_BIN=${MIGRATION_TARGET_BIN:?MIGRATION_TARGET_BIN manquant}
DST="${SRC}_pg19"
pg_defaults
work=$(mktemp -d)
KEY=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
cleanup() {
  [ "${BACKUP_TEST_KEEP:-0}" = 1 ] || { on_dst psqlq -d postgres -c "drop database if exists \"$DST\"" -c "drop database if exists \"${DST}_2\"" >/dev/null 2>&1 || true; }
  rm -rf "$work"
}
trap cleanup EXIT
fail() { log ECHEC "TEST échoué : $*" >&2; exit 1; }
# Commandes lancées avec les clients et le port de l'un ou l'autre serveur.
# (sous-shell : fonctionne aussi pour les fonctions du shell comme psqlq ; le PATH modifié ne doit pas fuir, d'où SC2030 et SC2031)
# shellcheck disable=SC2030,SC2031
on_src() ( PATH="$SRC_BIN:$PATH"; PGPORT=$SRC_PORT; export PATH PGPORT; "$@" )
# shellcheck disable=SC2030,SC2031
on_dst() ( PATH="$DST_BIN:$PATH"; PGPORT=$DST_PORT; export PATH PGPORT; "$@" )

# 0. Les deux serveurs sont bien de versions majeures différentes (sinon le test ne prouve rien).
v_src=$(on_src psqlq -d postgres -c "show server_version_num") || fail "serveur source injoignable"; v_dst=$(on_dst psqlq -d postgres -c "show server_version_num") || fail "serveur cible injoignable"
[ $((v_src / 10000)) -lt $((v_dst / 10000)) ] || fail "le serveur cible ($v_dst) doit être plus récent que le serveur source ($v_src)"
info "Serveur source $v_src, serveur cible $v_dst."

# 1. Sauvegarde sur le serveur 16, avec les clients 16 (comme en production avant la bascule).
on_src env BACKUP_ENCRYPTION_KEY="$KEY" BACKUP_DIR="$work/b16" PGDATABASE="$SRC" sh "$here/backup.sh" > "$work/backup16.log" 2>&1 || { cat "$work/backup16.log" >&2; fail "sauvegarde sur le serveur source"; }
f=$(ls "$work"/b16/nuitsignal-*.dump.enc)
info "Sauvegarde faite sur le serveur source : $(basename "$f")."

# 2. Restauration dans le serveur 19, avec les clients 19, dans une base neuve, comptages stricts et niveau de migrations contrôlé.
on_dst psqlq -d postgres -c "drop database if exists \"$DST\"" -c "create database \"$DST\""
on_dst env BACKUP_ENCRYPTION_KEY="$KEY" sh "$here/restore.sh" --strict-counts --migrations-dir "$here/../../drizzle" --target-db "$DST" "$f" > "$work/restore19.log" 2>&1 || { cat "$work/restore19.log" >&2; fail "restauration sur le serveur cible"; }
info "Restauration vérifiée sur le serveur cible (comptages, structure, journal d'audit, RLS)."

# 3. Les deux bases ont les mêmes tables, mêmes comptages, mêmes empreintes de contenu.
on_src env COMPARE_SECOND_PGPORT="$DST_PORT" sh "$here/compare-databases.sh" "$SRC" "$DST" > "$work/out" 2>&1 || { cat "$work/out" >&2; fail "comparaison source et cible"; }
info "$(sed 's/^[^ ]* *INFO *//' "$work/out")"

# 4. La première sauvegarde faite par le serveur 19 (clients 19) se restaure elle aussi : c'est ce que fera la tâche planifiée après la bascule.
on_dst env BACKUP_ENCRYPTION_KEY="$KEY" BACKUP_DIR="$work/b19" PGDATABASE="$DST" sh "$here/backup.sh" > "$work/backup19.log" 2>&1 || { cat "$work/backup19.log" >&2; fail "première sauvegarde sur le serveur cible"; }
f2=$(ls "$work"/b19/nuitsignal-*.dump.enc)
on_dst psqlq -d postgres -c "drop database if exists \"${DST}_2\"" -c "create database \"${DST}_2\""
on_dst env BACKUP_ENCRYPTION_KEY="$KEY" sh "$here/restore.sh" --strict-counts --migrations-dir "$here/../../drizzle" --target-db "${DST}_2" "$f2" > "$work/restore19b.log" 2>&1 || { cat "$work/restore19b.log" >&2; fail "restauration de la sauvegarde faite sur le serveur cible"; }
on_dst sh "$here/compare-databases.sh" "$DST" "${DST}_2" > "$work/out" 2>&1 || { cat "$work/out" >&2; fail "comparaison cible et sauvegarde de la cible"; }
info "Migration 16 -> 19 répétée avec succès : la première sauvegarde du serveur 19 se restaure aussi."
