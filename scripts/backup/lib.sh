# NuitSignal : fonctions communes aux scripts de sauvegarde et de restauration (US-121).
# Fichier à « sourcer » (. lib.sh), jamais exécuté seul. POSIX sh : tourne tel quel dans postgres:19-alpine (busybox ash) comme sur un poste.
#
# Chiffrement : GnuPG en mode symétrique (gpg --symmetric), AES-256, clé dérivée par S2K itérée salée (SHA-512, 65 011 712 itérations),
# paquet « intégrité protégée » (MDC, SHA-1 sur tout le flux chiffré). Pourquoi gpg plutôt qu'openssl enc :
#  - AES-CBC d'openssl n'authentifie rien : or pg_restore s'exécute en superutilisateur, un fichier falsifié (avec un .sha256 recalculé) pourrait
#    injecter du SQL. Avec gpg, toute modification du fichier fait échouer le déchiffrement (« message has been manipulated ») ;
#  - la clé passe par un descripteur de fichier (--passphrase-fd 3, alimenté par un « here-document » interne au shell) : elle n'apparaît ni dans la ligne
#    de commande (visible par `ps`), ni sur le disque, ni dans les journaux ;
#  - le flux pg_dump -> gpg -> fichier ne laisse aucune copie en clair sur le disque.
# ATTENTION : gpg écrit le texte clair AVANT d'avoir vérifié l'intégrité (la vérification se fait à la fin du flux). Ne jamais brancher
# decrypt_stream sur pg_restore sans avoir d'abord authentifié tout le fichier : check_encrypted_dump le fait (restore.sh), puis le statut de la
# vraie restauration est lui aussi contrôlé.
# Les anciennes sauvegardes openssl ne sont pas relues : aucune n'a jamais existé en production (le format est nouveau, manifeste « cipher »).

BACKUP_CIPHER=gpg-symmetric
BACKUP_CIPHER_ALGO=AES256
BACKUP_S2K_DIGEST=SHA512
BACKUP_S2K_COUNT=65011712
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
  case $BACKUP_ENCRYPTION_KEY in *"
"*) die "BACKUP_ENCRYPTION_KEY ne doit pas contenir de saut de ligne (elle est transmise à gpg ligne par ligne).";; esac
  export BACKUP_ENCRYPTION_KEY
}

# gpg est présent sur un poste ou un VPS ; l'image postgres:19-alpine ne l'embarque pas : installation à la volée (apk add gnupg, en root, réseau
# nécessaire, une fois par conteneur). Les erreurs d'apk restent visibles. Pour ne pas dépendre du réseau ni réinstaller à chaque recréation du
# conteneur, préférer une image dérivée (voir docs/sauvegardes.md, « Installer gpg »).
ensure_gpg() {
  if ! command -v gpg >/dev/null 2>&1; then
    if command -v apk >/dev/null 2>&1; then
      info "gpg absent : installation avec apk (apk add --no-cache gnupg ; une seule fois par conteneur)."
      apk add --no-cache gnupg || die "Installation de gnupg impossible (voir l'erreur d'apk ci-dessus : réseau, droits root ?). Installez-le à la main ou utilisez une image dérivée (docs/sauvegardes.md)."
    else
      die "gpg est introuvable : installez GnuPG 2 (apt install gnupg, apk add gnupg)."
    fi
  fi
  command -v gpg >/dev/null 2>&1 || die "gpg reste introuvable après installation."
  # gpg 2.1 minimum : --pinentry-mode loopback (clé donnée par descripteur de fichier).
  _gv=$(gpg --version | sed -n '1s/.* //p')
  case $_gv in 2.[1-9]*|2.[1-9][0-9]*|[3-9]*) ;; *) die "GnuPG 2.1 ou plus récent requis (trouvé : ${_gv:-inconnu}).";; esac
  # Dossier personnel gpg jetable : aucun trousseau, aucune configuration de l'utilisateur, un agent propre qu'on arrête à la fin (gpg_cleanup).
  GNUPGHOME=$(mktemp -d) || die "Dossier temporaire gpg impossible à créer."
  export GNUPGHOME
}

# À appeler dans le « trap » de sortie : arrête l'agent gpg lancé pour ce dossier et le supprime.
gpg_cleanup() {
  [ -n "${GNUPGHOME:-}" ] || return 0
  gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf "$GNUPGHOME"
  GNUPGHOME=""
}

require_tools() { # outil...
  for t in "$@"; do command -v "$t" >/dev/null 2>&1 || die "Outil introuvable : $t (client PostgreSQL attendu)."; done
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

# Lignes « meta|… » du manifeste décrivant le chiffrement : relues par restore.sh (check_cipher_manifest).
cipher_manifest_lines() {
  echo "meta|cipher|$BACKUP_CIPHER"
  echo "meta|cipher_algo|$BACKUP_CIPHER_ALGO"
  echo "meta|s2k|mode3-$BACKUP_S2K_DIGEST-count$BACKUP_S2K_COUNT"
  echo "meta|integrity|mdc"
  echo "meta|compress|none"
}

# Chiffrement : la clé arrive sur le descripteur 3 (here-document du shell : tube, aucun fichier ni argument). Données en clair sur l'entrée standard.
encrypt_stream() {
  gpg --batch --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 --symmetric \
    --cipher-algo "$BACKUP_CIPHER_ALGO" --s2k-mode 3 --s2k-digest-algo "$BACKUP_S2K_DIGEST" --s2k-count "$BACKUP_S2K_COUNT" --compress-algo none 3<<EOF
$BACKUP_ENCRYPTION_KEY
EOF
}
# Déchiffrement : code de sortie non nul si la clé est mauvaise OU si le fichier a été modifié, mais le texte clair a déjà été écrit (voir l'avertissement en tête).
decrypt_stream() {
  gpg --batch --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 --decrypt 3<<EOF
$BACKUP_ENCRYPTION_KEY
EOF
}

# Paramètres réels du fichier (et non ceux du manifeste, que rien n'authentifie) : AES-256 et paquet à intégrité protégée exigés.
# Seul le début du fichier est lu (paquets d'en-tête).
check_cipher_file() { # fichier
  _pk=$(head -c 4096 "$1" | LC_ALL=C gpg --batch --no-tty --list-packets 2>/dev/null || true)
  case $_pk in *"symkey enc packet: version 4, cipher 9,"*) ;; *) return 1;; esac
  case $_pk in *"s2k 3, hash 10"*) ;; *) return 1;; esac
  case $_pk in *"tag=18"*) ;; *) return 1;; esac
}

# Compare les lignes « meta|cipher… » du manifeste aux paramètres attendus par ce code ; un manifeste d'un autre format est refusé.
check_cipher_manifest() { # manifeste dossier_de_travail (reçoit cipher.found pour le message d'erreur)
  cipher_manifest_lines > "$2/cipher.expected"
  grep -E '^meta\|(cipher|cipher_algo|s2k|integrity|compress)\|' "$1" > "$2/cipher.found" || true
  cmp -s "$2/cipher.expected" "$2/cipher.found"
}

# Contrôle complet d'un fichier chiffré : déchiffrement INTÉGRAL et authentifié (clé, intégrité : un octet modifié suffit à échouer), puis lecture du
# sommaire pg_dump dans « $2 ». Seul le sommaire est relu : les données de tables sont validées par la restauration (test mensuel, verify-latest.sh).
# pg_restore --list ne lit que le début du flux : ce second déchiffrement, interrompu volontairement, n'est pas journalisé.
check_encrypted_dump() { # fichier sommaire erreurs
  decrypt_stream < "$1" > /dev/null 2> "$3" || return 1
  decrypt_stream < "$1" 2> /dev/null | pg_restore --list > "$2" 2>> "$3"
}

# Instantané commun : une session psql reste ouverte (transaction REPEATABLE READ) et exporte son instantané (pg_export_snapshot). Le manifeste et
# pg_dump (--snapshot) lisent la base dans le MÊME état : comptages et structure du manifeste = contenu exact du dump, même si l'application écrit.
# Sans cela, --strict-counts donnerait de faux échecs. Tube nommé (fifo) : fermer le descripteur 4 termine la session (annule la transaction).
# Positionne SNAPSHOT_ID ; snapshot_close est à appeler à la sortie (trap).
snapshot_open() { # dossier_de_travail
  mkfifo "$1/hold" || die "Tube nommé impossible à créer (mkfifo)."
  : > "$1/snapshot"
  psqlq < "$1/hold" > "$1/snapshot" 2> "$1/hold.err" &
  HOLD_PID=$!
  exec 4> "$1/hold"
  trap '' PIPE
  printf '%s\n' 'begin isolation level repeatable read;' 'select pg_export_snapshot();' >&4 || die "Session d'instantané fermée : $(head -c 300 "$1/hold.err")"
  trap - PIPE
  _i=0
  while [ ! -s "$1/snapshot" ]; do
    kill -0 "$HOLD_PID" 2>/dev/null || die "Session d'instantané terminée prématurément : $(head -c 300 "$1/hold.err")"
    _i=$((_i + 1)); [ "$_i" -le 100 ] || die "Instantané de la base non obtenu en 20 s."
    sleep 0.2 2>/dev/null || sleep 1
  done
  SNAPSHOT_ID=$(head -n 1 "$1/snapshot")
  case $SNAPSHOT_ID in ''|*[!0-9A-F-]*) die "Identifiant d'instantané inattendu : « $SNAPSHOT_ID ».";; esac
}
snapshot_close() {
  exec 4>&- 2>/dev/null || true
  if [ -n "${HOLD_PID:-}" ]; then kill "$HOLD_PID" 2>/dev/null || true; fi
  HOLD_PID=""; SNAPSHOT_ID=""
}

# Requête sur une base : dans l'instantané SNAPSHOT_ID s'il est défini, sinon dans l'état courant.
db_query() { # base requête
  if [ -n "${SNAPSHOT_ID:-}" ]; then
    psqlq -d "$1" -c 'begin isolation level repeatable read' -c "set transaction snapshot '$SNAPSHOT_ID'" -c "$2" -c 'commit'
  else
    psqlq -d "$1" -c "$2"
  fi
}

# Empreinte de la structure d'une base : une ligne « struct|genre|nombre|md5 » par famille d'objets. Sert au manifeste (sauvegarde)
# et à la comparaison (restauration) : déclencheurs, politiques RLS, activation RLS, contraintes, index, fonctions.
structure_query() { # genre
  case $1 in
    triggers) echo "select c.relname||'.'||t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public' order by 1";;
    policies) echo "select tablename||'.'||policyname||'.'||coalesce(array_to_string(roles,','),'')||'.'||cmd from pg_policies where schemaname='public' order by 1";;
    rls) echo "select c.relname||':'||c.relrowsecurity||':'||c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') order by 1";;
    # Sans les contraintes NOT NULL (contype 'n') : PostgreSQL 18 et suivants les enregistrent dans pg_constraint, pas la 16. Les compter rendrait une sauvegarde
    # faite en 16 incomparable à sa restauration en 19 ; la colonne reste NOT NULL (le dump la porte), seule sa ligne de catalogue diffère.
    constraints) echo "select c.relname||'.'||co.conname||':'||co.contype::text from pg_constraint co join pg_class c on c.oid=co.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and co.contype <> 'n' order by 1";;
    indexes) echo "select tablename||'.'||indexname from pg_indexes where schemaname='public' order by 1";;
    functions) echo "select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1";;
  esac
}
STRUCTURE_KINDS="triggers policies rls constraints indexes functions"

structure_report() { # base
  for kind in $STRUCTURE_KINDS; do
    out=$(db_query "$1" "$(structure_query "$kind")") || return 1
    n=$(printf '%s\n' "$out" | grep -c . || true)
    h=$(printf '%s\n' "$out" | md5sum | cut -d' ' -f1)
    printf 'struct|%s|%s|%s\n' "$kind" "$n" "$h"
  done
}

# Nombre de lignes de chaque table (schémas public et drizzle) : « count|schéma.table|n ».
table_counts() { # base
  db_query "$1" "select 'count|'||s.n||'|'||s.c from (select schemaname||'.'||tablename as n, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text as c from pg_tables where schemaname in ('public','drizzle')) s order by s.n"
}

# Niveau de migrations Drizzle : « nombre|date de la dernière » (0 si la table n'existe pas).
migrations_level() { # base
  db_query "$1" "select case when to_regclass('drizzle.__drizzle_migrations') is null then '0|' else (select count(*)::text||'|'||coalesce(max(created_at)::text,'') from drizzle.__drizzle_migrations) end"
}

# Sauvegardes présentes dans un dossier (noms de fichiers .dump.enc conformes), de la plus ancienne à la plus récente.
list_backups() { # dossier
  for _p in "$1"/nuitsignal-*.dump.enc; do
    [ -f "$_p" ] || continue
    basename "$_p"
  done | grep -E "$BACKUP_NAME_RE" | sort || true
}

# Rotation : « N quotidiennes » = une sauvegarde par jour (AAAAMMJJ, la plus récente du jour) pour les N derniers jours où il en existe ; s'il y a eu
# plusieurs sauvegardes le même jour (essai manuel), les autres sont supprimées. Plus, pour les M mois les plus récents, la plus ancienne de chaque
# mois (la « mensuelle »). Tout le reste est supprimé, avec sa somme et son manifeste. Ne touche qu'aux fichiers nommés par BACKUP_NAME_RE.
# Le fichier qui vient d'être créé (4e argument, nom sans dossier) n'est jamais supprimé. Les dossiers .tmp.* de plus de 24 h (sauvegarde tuée
# sans pouvoir se nettoyer : SIGKILL, délai de la tâche planifiée dépassé) sont supprimés (find -mmin : compatible busybox).
rotate_backups() { # dossier quotidiennes mensuelles [fichier_protégé]
  _dir=$1; _kd=$2; _km=$3; _protect=${4:-}
  [ -n "$_dir" ] && [ -d "$_dir" ] || return 0
  _old=$(find "$_dir" -maxdepth 1 -name '.tmp.*' -mmin +1440 | grep -c . || true)
  if [ "$_old" -gt 0 ]; then
    find "$_dir" -maxdepth 1 -name '.tmp.*' -mmin +1440 -exec rm -rf {} +
    info "Rotation : $_old dossier(s) temporaire(s) .tmp.* de plus de 24 h supprimé(s)."
  fi
  _list=$(list_backups "$_dir" | sort -r)
  [ -n "$_list" ] || return 0
  _keep=$_protect
  _days=$(printf '%s\n' "$_list" | sed -E 's/^nuitsignal-([0-9]{8}).*/\1/' | sort -ru | head -n "$_kd")
  for _d in $_days; do
    _keep="$_keep
$(printf '%s\n' "$_list" | grep "^nuitsignal-$_d" | head -n 1)"
  done
  _months=$(printf '%s\n' "$_list" | sed -E 's/^nuitsignal-([0-9]{6}).*/\1/' | sort -ru | head -n "$_km")
  for _m in $_months; do
    _keep="$_keep
$(printf '%s\n' "$_list" | grep "^nuitsignal-$_m" | tail -n 1)"
  done
  for _f in $_list; do
    if printf '%s\n' "$_keep" | grep -Fxq "$_f"; then continue; fi
    _b=${_f%.dump.enc}
    rm -f "$_dir/$_f" "$_dir/$_b.sha256" "$_dir/$_b.manifest"
    info "Rotation : $_f supprimée (hors des $_kd jours et des $_km mois conservés)."
  done
  return 0
}
