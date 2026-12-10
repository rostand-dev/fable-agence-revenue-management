#!/bin/sh
# NuitSignal : sauvegarde chiffrée de la base PostgreSQL (US-121, Blueprint §16.5 : RPO 24 h).
#
# Produit, dans BACKUP_DIR :
#   nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc   pg_dump (format custom, compressé) chiffré AES-256 ; jamais de copie en clair sur le disque
#   nuitsignal-AAAAMMJJTHHMMSSZ.sha256     somme SHA-256 du fichier chiffré
#   nuitsignal-AAAAMMJJTHHMMSSZ.manifest   niveau de migrations, comptages par table, empreinte de structure (lu par restore.sh)
# puis applique la rotation. Code de sortie non nul au moindre échec ; la clé n'est jamais écrite ni journalisée.
#
# Variables d'environnement :
#   BACKUP_ENCRYPTION_KEY  OBLIGATOIRE, 32 caractères au moins (openssl rand -hex 32). Sans elle : refus, aucune sauvegarde en clair.
#   BACKUP_DIR             dossier des sauvegardes (défaut /backups)
#   BACKUP_KEEP_DAILY      nombre de sauvegardes quotidiennes conservées (défaut 7, 1 au minimum)
#   BACKUP_KEEP_MONTHLY    nombre de sauvegardes mensuelles conservées, la plus ancienne de chaque mois (défaut 12 ; 0 = aucune)
#   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE : connexion libpq ; dans le conteneur postgres, POSTGRES_USER/PASSWORD/DB servent de repli.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

require_key
BACKUP_DIR=${BACKUP_DIR:-/backups}
BACKUP_KEEP_DAILY=${BACKUP_KEEP_DAILY:-7}
BACKUP_KEEP_MONTHLY=${BACKUP_KEEP_MONTHLY:-12}
require_uint BACKUP_KEEP_DAILY "$BACKUP_KEEP_DAILY"
require_uint BACKUP_KEEP_MONTHLY "$BACKUP_KEEP_MONTHLY"
[ "$BACKUP_KEEP_DAILY" -ge 1 ] || die "BACKUP_KEEP_DAILY doit valoir 1 au moins."
ensure_openssl
require_tools pg_dump pg_restore psql sha256sum md5sum
pg_defaults
[ -n "${PGDATABASE:-}" ] || die "Base à sauvegarder inconnue : renseigner PGDATABASE (ou POSTGRES_DB)."

umask 077
mkdir -p "$BACKUP_DIR" || die "Dossier de sauvegarde inaccessible : $BACKUP_DIR"
start=$(date +%s)
psqlq -c 'select 1' >/dev/null 2>&1 || die "Connexion à la base « $PGDATABASE » impossible (PGHOST/PGUSER/PGPASSWORD ?)."

base="nuitsignal-$(date -u +%Y%m%dT%H%M%SZ)"
[ ! -e "$BACKUP_DIR/$base.dump.enc" ] || die "$base existe déjà (deux sauvegardes dans la même seconde)."
tmp=$(mktemp -d "$BACKUP_DIR/.tmp.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
info "Sauvegarde de la base « $PGDATABASE » vers $BACKUP_DIR/$base.dump.enc"

# Manifeste : pris juste avant la sauvegarde (les comptages peuvent donc légèrement différer si l'application écrit pendant l'export).
{
  echo "meta|format|1"
  echo "meta|created_at|$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "meta|database|$PGDATABASE"
  echo "meta|server_version|$(psqlq -c 'show server_version')"
  echo "meta|migrations|$(migrations_level "$PGDATABASE")"
  structure_report "$PGDATABASE"
  table_counts "$PGDATABASE"
} > "$tmp/manifest" || die "Lecture de l'état de la base impossible (manifeste)."

# pg_dump | openssl : le code de sortie de pg_dump passe par un fichier (le « | » ne transmet que celui d'openssl).
if ! ( rc=0; pg_dump --format=custom --compress=6 || rc=$?; echo "$rc" > "$tmp/dump.status"; exit 0 ) | encrypt_stream > "$tmp/out.enc"; then
  die "Chiffrement en échec."
fi
[ "$(cat "$tmp/dump.status" 2>/dev/null || echo 1)" = 0 ] || die "pg_dump a échoué (code $(cat "$tmp/dump.status" 2>/dev/null || echo inconnu)) : aucune sauvegarde produite."
[ -s "$tmp/out.enc" ] || die "Fichier chiffré vide."

# Contrôle immédiat : le fichier se déchiffre avec la clé et pg_restore sait lire tout le sommaire.
if ! check_encrypted_dump "$tmp/out.enc" "$tmp/toc" "$tmp/toc.err"; then
  die "Relecture de contrôle en échec (déchiffrement ou format) : $(head -c 300 "$tmp/toc.err")"
fi
entries=$(grep -c 'TABLE DATA' "$tmp/toc" || true)
[ "$entries" -gt 0 ] || die "La sauvegarde ne contient aucune donnée de table."

sum=$(sha256sum "$tmp/out.enc" | cut -d' ' -f1)
echo "$sum  $base.dump.enc" > "$tmp/sum"
size=$(wc -c < "$tmp/out.enc" | tr -d ' ')
# Le fichier chiffré est déplacé en dernier : sa présence signale une sauvegarde complète.
mv "$tmp/manifest" "$BACKUP_DIR/$base.manifest"
mv "$tmp/sum" "$BACKUP_DIR/$base.sha256"
mv "$tmp/out.enc" "$BACKUP_DIR/$base.dump.enc"
date -u +%Y-%m-%dT%H:%M:%SZ > "$BACKUP_DIR/LAST_SUCCESS"
info "Sauvegarde écrite : $base.dump.enc ($size octets, $entries tables, sha256 $sum) en $(( $(date +%s) - start )) s."

rotate_backups "$BACKUP_DIR" "$BACKUP_KEEP_DAILY" "$BACKUP_KEEP_MONTHLY"
info "Terminé. Sauvegardes présentes : $(ls -1 "$BACKUP_DIR" | grep -Ec "$BACKUP_NAME_RE" || true)."
