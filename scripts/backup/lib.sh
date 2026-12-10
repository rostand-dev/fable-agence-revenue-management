# NuitSignal : fonctions communes aux scripts de sauvegarde et de restauration (US-121).
# Fichier à « sourcer » (. lib.sh), jamais exécuté seul. POSIX sh : tourne tel quel dans postgres:16-alpine (busybox ash) comme sur un poste.
#
# Chiffrement : openssl enc, AES-256-CBC, clé dérivée par PBKDF2 (600 000 itérations, sel aléatoire). Pourquoi openssl :
#  - c'est l'outil le plus répandu (présent sur tout VPS ; installable en une commande dans l'image postgres:16-alpine, voir ensure_openssl) ;
#  - la clé est lue dans l'environnement (-pass env:) : elle n'apparaît ni dans la ligne de commande (visible par `ps`), ni sur le disque, ni dans les journaux ;
#  - le flux pg_dump -> openssl -> fichier ne laisse aucune copie en clair sur le disque.
# Limite connue : CBC n'authentifie pas le fichier. L'intégrité est contrôlée par la somme SHA-256 (corruption, troncature) puis par la
# lecture complète du format pg_dump (zlib vérifie ses propres sommes) ; une falsification volontaire par quelqu'un qui aurait aussi la main
# sur la somme n'est pas couverte (voir docs/sauvegardes.md).

BACKUP_PBKDF2_ITER=600000
BACKUP_NAME_RE='^nuitsignal-[0-9]{8}T[0-9]{6}Z\.dump\.enc$'

log() { printf '%s %-7s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2"; }
info() { log INFO "$*"; }
warn() { log AVERT "$*" >&2; }
die() { log ERREUR "$*" >&2; exit 1; }

# Entier positif ou nul exigé pour les variables de rotation.
require_uint() { # nom valeur
  case $2 in ''|*[!0-9]*) die "$1 doit être un entier positif ou nul (reçu : « $2 »).";; esac
}

# Refus explicite de produire une sauvegarde en clair : la clé est obligatoire, et assez longue pour ne pas être devinée.
require_key() {
  [ -n "${BACKUP_ENCRYPTION_KEY:-}" ] || die "BACKUP_ENCRYPTION_KEY est absente ou vide : refus de travailler sans clé de chiffrement (aucune sauvegarde en clair). Voir docs/sauvegardes.md."
  [ "${#BACKUP_ENCRYPTION_KEY}" -ge 32 ] || die "BACKUP_ENCRYPTION_KEY est trop courte (${#BACKUP_ENCRYPTION_KEY} caractères, 32 au minimum). Générer une clé avec : openssl rand -hex 32"
  export BACKUP_ENCRYPTION_KEY
}

# openssl est présent sur un poste ou un VPS ; l'image postgres:16-alpine peut ne pas l'embarquer : installation à la volée (apk, en root, réseau nécessaire).
ensure_openssl() {
  command -v openssl >/dev/null 2>&1 && return 0
  if command -v apk >/dev/null 2>&1; then
    info "openssl absent : installation avec apk (une seule fois par conteneur)."
    apk add --no-cache openssl >/dev/null 2>&1 || die "Installation d'openssl impossible (apk add --no-cache openssl). Installez-le à la main."
    return 0
  fi
  die "openssl est introuvable : installez-le (apt install openssl, apk add openssl)."
}

require_tools() { # outil...
  for t in "$@"; do command -v "$t" >/dev/null 2>&1 || die "Outil introuvable : $t (client PostgreSQL 16 attendu)."; done
}

# Dans le conteneur postgres, les variables POSTGRES_* servent de repli aux variables libpq (PGUSER, PGPASSWORD, PGDATABASE).
pg_defaults() {
  if [ -z "${PGUSER:-}" ] && [ -n "${POSTGRES_USER:-}" ]; then PGUSER=$POSTGRES_USER; fi
  if [ -z "${PGPASSWORD:-}" ] && [ -n "${POSTGRES_PASSWORD:-}" ]; then PGPASSWORD=$POSTGRES_PASSWORD; fi
  if [ -z "${PGDATABASE:-}" ] && [ -n "${POSTGRES_DB:-}" ]; then PGDATABASE=$POSTGRES_DB; fi
  [ -z "${PGUSER:-}" ] || export PGUSER
  [ -z "${PGPASSWORD:-}" ] || export PGPASSWORD
  [ -z "${PGDATABASE:-}" ] || export PGDATABASE
  return 0
}

psqlq() { psql -X -q -v ON_ERROR_STOP=1 -At "$@"; }

# Contrôle complet d'un fichier chiffré : déchiffrement intégral (clé et rembourrage) puis lecture du sommaire pg_dump dans « $2 ».
# pg_restore --list ne lit que le début du flux : le second déchiffrement, interrompu volontairement, n'est pas journalisé.
check_encrypted_dump() { # fichier sommaire erreurs
  decrypt_stream < "$1" > /dev/null 2> "$3" || return 1
  decrypt_stream < "$1" 2> /dev/null | pg_restore --list > "$2" 2>> "$3"
}

encrypt_stream() { openssl enc -aes-256-cbc -pbkdf2 -iter "$BACKUP_PBKDF2_ITER" -salt -pass env:BACKUP_ENCRYPTION_KEY; }
decrypt_stream() { openssl enc -d -aes-256-cbc -pbkdf2 -iter "$BACKUP_PBKDF2_ITER" -pass env:BACKUP_ENCRYPTION_KEY; }

# Empreinte de la structure d'une base : une ligne « struct|genre|nombre|md5 » par famille d'objets. Sert au manifeste (sauvegarde)
# et à la comparaison (restauration) : déclencheurs, politiques RLS, activation RLS, contraintes, index, fonctions.
structure_query() { # genre
  case $1 in
    triggers) echo "select c.relname||'.'||t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public' order by 1";;
    policies) echo "select tablename||'.'||policyname||'.'||coalesce(array_to_string(roles,','),'')||'.'||cmd from pg_policies where schemaname='public' order by 1";;
    rls) echo "select c.relname||':'||c.relrowsecurity||':'||c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') order by 1";;
    constraints) echo "select c.relname||'.'||co.conname||':'||co.contype::text from pg_constraint co join pg_class c on c.oid=co.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' order by 1";;
    indexes) echo "select tablename||'.'||indexname from pg_indexes where schemaname='public' order by 1";;
    functions) echo "select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1";;
  esac
}
STRUCTURE_KINDS="triggers policies rls constraints indexes functions"

structure_report() { # base
  for kind in $STRUCTURE_KINDS; do
    out=$(psqlq -d "$1" -c "$(structure_query "$kind")") || return 1
    n=$(printf '%s\n' "$out" | grep -c . || true)
    h=$(printf '%s\n' "$out" | md5sum | cut -d' ' -f1)
    printf 'struct|%s|%s|%s\n' "$kind" "$n" "$h"
  done
}

# Nombre de lignes de chaque table (schémas public et drizzle) : « count|schéma.table|n ».
table_counts() { # base
  psqlq -d "$1" -c "select 'count|'||s.n||'|'||s.c from (select schemaname||'.'||tablename as n, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text as c from pg_tables where schemaname in ('public','drizzle')) s order by s.n"
}

# Niveau de migrations Drizzle : « nombre|date de la dernière » (0 si la table n'existe pas).
migrations_level() { # base
  psqlq -d "$1" -c "select case when to_regclass('drizzle.__drizzle_migrations') is null then '0|' else (select count(*)::text||'|'||coalesce(max(created_at)::text,'') from drizzle.__drizzle_migrations) end"
}

# Rotation : garde les N sauvegardes quotidiennes les plus récentes, plus la plus ancienne de chacun des M mois les plus récents
# (la « mensuelle »). Tout le reste est supprimé, avec sa somme et son manifeste. Ne touche qu'aux fichiers nommés par BACKUP_NAME_RE.
rotate_backups() { # dossier quotidiennes mensuelles
  _dir=$1; _kd=$2; _km=$3
  [ -n "$_dir" ] && [ -d "$_dir" ] || return 0
  _list=$(ls -1 "$_dir" 2>/dev/null | grep -E "$BACKUP_NAME_RE" | sort -r || true)
  [ -n "$_list" ] || return 0
  _keep=$(printf '%s\n' "$_list" | head -n "$_kd")
  _months=$(printf '%s\n' "$_list" | sed -E 's/^nuitsignal-([0-9]{6}).*/\1/' | sort -ru | head -n "$_km")
  for _m in $_months; do
    _keep="$_keep
$(printf '%s\n' "$_list" | grep "^nuitsignal-$_m" | tail -n 1)"
  done
  for _f in $_list; do
    if printf '%s\n' "$_keep" | grep -Fxq "$_f"; then continue; fi
    _b=${_f%.dump.enc}
    rm -f "$_dir/$_f" "$_dir/$_b.sha256" "$_dir/$_b.manifest"
    info "Rotation : $_f supprimée (hors des $_kd quotidiennes et des $_km mensuelles conservées)."
  done
  return 0
}
