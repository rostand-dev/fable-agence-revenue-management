#!/bin/sh
# NuitSignal : test de bout en bout de la chaîne sauvegarde -> restauration -> contrôles, avec cas d'échec (US-121).
# Utilisé par la CI (job « Sauvegarde et restauration ») et lançable en local.
# Prérequis : BACKUP_TEST_SOURCE_DB = base déjà migrée et alimentée (scripts/backup/seed-test-data.ts) ; connexion libpq par PGHOST, PGUSER, PGPASSWORD.
# Crée puis supprime les bases BACKUP_TEST_SOURCE_DB_r1 et _r2 (BACKUP_TEST_KEEP=1 les conserve). Clé de chiffrement générée pour l'occasion.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
SRC=${BACKUP_TEST_SOURCE_DB:?BACKUP_TEST_SOURCE_DB manquant}
R1="${SRC}_r1"; R2="${SRC}_r2"
pg_defaults
work=$(mktemp -d)
KEY=$(openssl rand -hex 32)
OTHER_KEY=$(openssl rand -hex 32)
cleanup() {
  [ "${BACKUP_TEST_KEEP:-0}" = 1 ] || for d in "$R1" "$R2"; do psqlq -d postgres -c "drop database if exists \"$d\"" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT
n=0
pass() { n=$((n + 1)); info "TEST $n réussi : $*"; }
fail() { log ECHEC "TEST échoué : $*" >&2; [ ! -f "$work/out" ] || sed 's/^/    | /' "$work/out" >&2; exit 1; }
# expect_fail "description" "motif attendu dans la sortie" commande...
expect_fail() {
  desc=$1; pat=$2; shift 2
  if "$@" > "$work/out" 2>&1; then fail "$desc : la commande aurait dû échouer"; fi
  grep -q -e "$pat" "$work/out" || fail "$desc : message attendu « $pat » absent"
  pass "$desc (refus : $pat)"
}
newdb() { psqlq -d postgres -c "drop database if exists \"$1\"" -c "create database \"$1\""; }
BK="$here/backup.sh"; RS="$here/restore.sh"

# 1. Chaîne nominale.
BACKUP_ENCRYPTION_KEY=$KEY BACKUP_DIR="$work/b" PGDATABASE=$SRC sh "$BK" > "$work/backup.log" 2>&1 || { cat "$work/backup.log" >&2; fail "sauvegarde nominale"; }
f=$(ls "$work"/b/nuitsignal-*.dump.enc)
pass "sauvegarde nominale ($(basename "$f"))"
grep -q "$KEY" "$work/backup.log" && fail "la clé figure dans le journal de sauvegarde"
pass "la clé n'apparaît pas dans le journal"
head -c 5 "$f" | grep -q PGDMP && fail "le fichier contient du pg_dump en clair"
grep -qa 'CREATE TABLE\|PGDMP' "$f" && fail "contenu en clair détecté dans le fichier chiffré"
pass "le fichier est chiffré (aucun contenu lisible)"
[ -z "$(find "$work/b" -name '.tmp.*')" ] || fail "fichier temporaire laissé derrière"
newdb "$R1" >/dev/null
BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --strict-counts --migrations-dir "$here/../../drizzle" --target-db "$R1" "$f" > "$work/restore.log" 2>&1 || { cat "$work/restore.log" >&2; fail "restauration nominale"; }
grep -q "$KEY" "$work/restore.log" && fail "la clé figure dans le journal de restauration"
pass "restauration nominale et contrôles d'intégrité"
sh "$here/compare-databases.sh" "$SRC" "$R1" > "$work/out" 2>&1 || fail "comparaison source/restaurée : $(cat "$work/out")"
pass "bases identiques : $(sed 's/^[^ ]* *INFO *//' "$work/out")"

# 2. Échecs attendus.
expect_fail "base cible non vide sans --force" "n'est pas vide" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R1" "$f"
env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --force --target-db "$R1" "$f" > "$work/out" 2>&1 || fail "restauration avec --force : $(cat "$work/out")"
pass "restauration avec --force sur une base non vide"
expect_fail "mauvaise clé" "mauvaise clé" env BACKUP_ENCRYPTION_KEY=$OTHER_KEY sh "$RS" --target-db "${R2}" "$f"
[ "$(psqlq -d postgres -c "select count(*) from pg_database where datname='$R2'")" = 0 ] || fail "base cible créée malgré la mauvaise clé"
pass "mauvaise clé : aucune base créée"
cp "$f" "$work/alteree.dump.enc"; cp "${f%.dump.enc}.sha256" "$work/alteree.sha256"
# Altération d'un octet au milieu du fichier.
size=$(wc -c < "$work/alteree.dump.enc"); printf 'X' | dd of="$work/alteree.dump.enc" bs=1 seek=$((size / 2)) conv=notrunc 2>/dev/null
expect_fail "fichier altéré" "Somme SHA-256 différente" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R2" "$work/alteree.dump.enc"
head -c $((size - 100)) "$f" > "$work/tronquee.dump.enc"; cp "${f%.dump.enc}.sha256" "$work/tronquee.sha256"
expect_fail "fichier tronqué" "Somme SHA-256 différente" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R2" "$work/tronquee.dump.enc"
cp "$f" "$work/sanssomme.dump.enc"
expect_fail "somme de contrôle absente" "Somme de contrôle introuvable" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R2" "$work/sanssomme.dump.enc"
# Altération avec une somme recalculée : le contrôle de déchiffrement ou de format doit prendre le relais.
cp "$work/alteree.dump.enc" "$work/recalculee.dump.enc"; echo "$(sha256sum "$work/recalculee.dump.enc" | cut -d' ' -f1)  recalculee.dump.enc" > "$work/recalculee.sha256"
expect_fail "fichier altéré avec somme recalculée" "Déchiffrement ou lecture impossible\|pg_restore a échoué" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R2" "$work/recalculee.dump.enc"
expect_fail "sauvegarde sans clé (refus du clair)" "refus de travailler sans clé" env -u BACKUP_ENCRYPTION_KEY BACKUP_ENCRYPTION_KEY= BACKUP_DIR="$work/c" PGDATABASE=$SRC sh "$BK"
expect_fail "clé trop courte" "trop courte" env BACKUP_ENCRYPTION_KEY=court BACKUP_DIR="$work/c" PGDATABASE=$SRC sh "$BK"
[ ! -e "$work/c" ] || fail "un dossier de sauvegarde a été créé malgré le refus"
pass "aucun fichier produit sans clé"
expect_fail "restauration sans --target-db" "--target-db est obligatoire" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" "$f"

# 3. Les contrôles détectent une base abîmée : déclencheur d'ajout seul supprimé, puis RLS désactivée, puis ligne orpheline.
psqlq -d "$R1" -c 'drop trigger audit_events_no_change on audit_events' >/dev/null
BACKUP_ENCRYPTION_KEY=$KEY BACKUP_DIR="$work/d" PGDATABASE=$R1 sh "$BK" >/dev/null 2>&1 || fail "sauvegarde de la base abîmée"
g=$(ls "$work"/d/nuitsignal-*.dump.enc)
expect_fail "déclencheur d'ajout seul manquant" "journal d'audit" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --target-db "$R2" "$g"
psqlq -d "$R2" -c "drop schema public cascade; drop schema drizzle cascade; create schema public" >/dev/null 2>&1
# Manifeste d'une base saine, base restaurée abîmée : la structure doit être signalée différente.
psqlq -d "$R1" -c 'create trigger audit_events_no_change before update or delete on audit_events for each row execute function audit_events_append_only()' >/dev/null
BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --force --target-db "$R1" "$f" >/dev/null 2>&1 || fail "remise en état de $R1"
psqlq -d "$R1" -c 'alter table properties disable row level security' >/dev/null
BACKUP_ENCRYPTION_KEY=$KEY BACKUP_DIR="$work/e" PGDATABASE=$R1 sh "$BK" >/dev/null 2>&1 || fail "sauvegarde de la base sans RLS"
h=$(ls "$work"/e/nuitsignal-*.dump.enc)
psqlq -d "$R2" -c "drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public" >/dev/null 2>&1
expect_fail "RLS désactivée sur properties" "RLS" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --force --target-db "$R2" "$h"
# Manifeste d'une base saine appliqué à un dump sans RLS : écart de structure.
cp "${f%.dump.enc}.manifest" "${h%.dump.enc}.manifest"
expect_fail "structure différente du manifeste" "structure « rls » différente" env BACKUP_ENCRYPTION_KEY=$KEY sh "$RS" --force --target-db "$R2" "$h"

# 4. Rotation : 3 quotidiennes et 2 mensuelles sur des fichiers fictifs.
mkdir "$work/r"
for d in 20260101 20260102 20260105 20260301 20260302 20260303 20260401 20260402 20260403 20260404; do : > "$work/r/nuitsignal-${d}T030000Z.dump.enc"; : > "$work/r/nuitsignal-${d}T030000Z.sha256"; : > "$work/r/nuitsignal-${d}T030000Z.manifest"; done
rotate_backups "$work/r" 3 2 > /dev/null
left=$(ls "$work/r" | grep -c 'dump.enc')
# Quotidiennes : 0404, 0403, 0402 ; mensuelles : 0401 (avril) et 0301 (mars) -> 5 fichiers.
[ "$left" = 5 ] || fail "rotation : $left sauvegardes restantes (5 attendues)"
[ ! -e "$work/r/nuitsignal-20260102T030000Z.sha256" ] || fail "rotation : somme non supprimée avec sa sauvegarde"
pass "rotation (3 quotidiennes + 2 mensuelles)"
info "Chaîne complète validée : $n contrôles réussis."
