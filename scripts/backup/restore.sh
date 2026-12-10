#!/bin/sh
# NuitSignal : restauration d'une sauvegarde chiffrée dans une base cible, puis contrôles d'intégrité (US-121, Blueprint §16.5 : RTO 8 h).
#
# Usage : restore.sh [--force] [--strict-counts] [--migrations-dir DOSSIER] --target-db NOM FICHIER.dump.enc
#   --target-db NOM          base cible (obligatoire, jamais déduite : on ne restaure pas « par défaut » sur la base en service). Créée si absente.
#   --force                  autorise à écraser une base cible non vide (schémas public et drizzle supprimés avant restauration).
#   --strict-counts          un comptage par table différent du manifeste fait échouer (sinon simple avertissement : la base
#                            a pu recevoir des écritures entre le manifeste et l'export).
#   --migrations-dir DOSSIER dossier drizzle/ du code déployé : le niveau de migrations restauré doit égaler son journal (meta/_journal.json).
# Variables : BACKUP_ENCRYPTION_KEY (obligatoire) ; PGHOST, PGPORT, PGUSER, PGPASSWORD (connexion, POSTGRES_* en repli) ;
#   RESTORE_ADMIN_DB (base de maintenance pour créer la cible, défaut postgres).
# Étapes : somme SHA-256 -> déchiffrement et lecture du sommaire -> cible vide ? -> pg_restore -> contrôles. Code de sortie non nul si une étape ou un contrôle échoue.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"

FORCE=0; STRICT=0; TARGET=""; FILE=""; MIGDIR=""
while [ $# -gt 0 ]; do
  case $1 in
    --force) FORCE=1;;
    --strict-counts) STRICT=1;;
    --target-db) [ $# -ge 2 ] || die "--target-db demande un nom de base."; TARGET=$2; shift;;
    --migrations-dir) [ $# -ge 2 ] || die "--migrations-dir demande un dossier."; MIGDIR=$2; shift;;
    -h|--help) sed -n '2,14p' "$0"; exit 0;;
    -*) die "Option inconnue : $1";;
    *) [ -z "$FILE" ] || die "Un seul fichier de sauvegarde attendu."; FILE=$1;;
  esac
  shift
done
[ -n "$FILE" ] || die "Fichier de sauvegarde manquant. Usage : restore.sh [--force] --target-db NOM FICHIER.dump.enc"
[ -n "$TARGET" ] || die "--target-db est obligatoire (la base à restaurer n'est jamais devinée)."
case $TARGET in ''|*[!A-Za-z0-9_]*) die "Nom de base cible invalide (lettres, chiffres et _ seulement) : $TARGET";; esac
[ -f "$FILE" ] || die "Fichier introuvable : $FILE"

require_key
ensure_openssl
require_tools pg_restore psql sha256sum md5sum
pg_defaults
ADMIN_DB=${RESTORE_ADMIN_DB:-postgres}
start=$(date +%s)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
FAILS=0
ok() { info "  OK      $*"; }
ko() { log ECHEC "  $*" >&2; FAILS=$((FAILS + 1)); }

# 1. Somme de contrôle : un fichier altéré ou tronqué est refusé avant tout déchiffrement.
base=${FILE%.dump.enc}
[ "$base" != "$FILE" ] || warn "Le nom du fichier ne se termine pas par .dump.enc."
[ -f "$base.sha256" ] || die "Somme de contrôle introuvable ($base.sha256) : refus de restaurer un fichier non vérifiable."
expected=$(cut -d' ' -f1 "$base.sha256")
actual=$(sha256sum "$FILE" | cut -d' ' -f1)
[ "$expected" = "$actual" ] || die "Somme SHA-256 différente (attendue $expected, calculée $actual) : fichier altéré ou incomplet, restauration refusée."
info "Somme SHA-256 vérifiée ($actual)."

# 2. Déchiffrement et lecture du sommaire : une mauvaise clé est détectée ici, avant de toucher à la base.
if ! check_encrypted_dump "$FILE" "$work/toc" "$work/toc.err"; then
  die "Déchiffrement ou lecture impossible (mauvaise clé BACKUP_ENCRYPTION_KEY ou fichier illisible) : $(head -c 300 "$work/toc.err")"
fi
info "Déchiffrement réussi, $(grep -c 'TABLE DATA' "$work/toc" || true) tables dans la sauvegarde."
manifest="$base.manifest"
if [ -f "$manifest" ]; then info "Manifeste trouvé : $manifest"; else warn "Manifeste absent ($manifest) : les comparaisons avec l'état sauvegardé sont sautées."; fi

# 3. Base cible : créée si absente ; refus si elle n'est pas vide, sauf --force.
exists=$(psqlq -d "$ADMIN_DB" -c "select count(*) from pg_database where datname = '$TARGET'") || die "Connexion au serveur impossible (PGHOST/PGUSER/PGPASSWORD ?)."
if [ "$exists" = 0 ]; then
  psqlq -d "$ADMIN_DB" -c "create database \"$TARGET\"" || die "Création de la base $TARGET impossible."
  info "Base $TARGET créée."
else
  objects=$(psqlq -d "$TARGET" -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r','p','v','m','S','f') and n.nspname not in ('pg_catalog','information_schema','pg_toast')")
  if [ "$objects" -gt 0 ]; then
    [ "$FORCE" = 1 ] || die "La base $TARGET n'est pas vide ($objects objets) : restauration refusée. Choisir une base neuve, ou relancer avec --force pour l'écraser."
    warn "--force : la base $TARGET est vidée (schémas public et drizzle supprimés) avant restauration."
    psqlq -d "$TARGET" -c 'set client_min_messages = warning; drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;' || die "Vidage de $TARGET impossible."
  fi
fi

# Rôle de la politique d'isolation (créé par la migration 0011) : pg_dump ne sauvegarde pas les rôles, or les droits et politiques le citent.
psqlq -d "$ADMIN_DB" -c "do \$\$ begin if not exists (select from pg_roles where rolname = 'nuitsignal_app') then create role nuitsignal_app nologin nosuperuser nobypassrls; end if; exception when insufficient_privilege then raise notice 'nuitsignal_app non créé (CREATEROLE manquant)'; end \$\$" || warn "Rôle nuitsignal_app non vérifié."

# 4. Restauration : en une transaction, arrêt à la première erreur (tout ou rien). Propriétaires non repris : la base cible appartient à l'utilisateur courant.
info "Restauration dans $TARGET..."
if ! ( rc=0; decrypt_stream < "$FILE" | pg_restore --dbname="$TARGET" --no-owner --exit-on-error --single-transaction || rc=$?; echo "$rc" > "$work/restore.status"; exit 0 ); then die "Restauration en échec."; fi
[ "$(cat "$work/restore.status" 2>/dev/null || echo 1)" = 0 ] || die "pg_restore a échoué (code $(cat "$work/restore.status" 2>/dev/null || echo inconnu)) : la base $TARGET est restée vide ou inchangée (transaction annulée)."
psqlq -d "$TARGET" -c 'analyze' >/dev/null 2>&1 || true
info "Restauration terminée en $(( $(date +%s) - start )) s. Contrôles d'intégrité :"

# 5. Contrôles.
mval() { grep "^meta|$1|" "$manifest" | head -n 1 | cut -d'|' -f3-; }

# 5a. Migrations Drizzle au bon niveau.
lvl=$(migrations_level "$TARGET"); n_mig=${lvl%%|*}
if [ "$n_mig" -gt 0 ]; then ok "table de migrations Drizzle restaurée : $n_mig migrations."; else ko "table drizzle.__drizzle_migrations absente ou vide."; fi
if [ -f "$manifest" ]; then
  if [ "$(mval migrations)" = "$lvl" ]; then ok "niveau de migrations identique à la sauvegarde ($n_mig)."; else ko "niveau de migrations différent : sauvegarde $(mval migrations), restauré $lvl."; fi
fi
if [ -n "$MIGDIR" ]; then
  journal="$MIGDIR/meta/_journal.json"
  if [ -f "$journal" ]; then
    n_code=$(grep -c '"tag"' "$journal" || true)
    if [ "$n_code" = "$n_mig" ]; then ok "niveau de migrations égal à celui du code ($n_code)."; else ko "la base a $n_mig migrations, le code déployé en attend $n_code : lancer l'application (elle applique les manquantes) ou restaurer une sauvegarde plus récente."; fi
  else ko "journal des migrations introuvable : $journal"; fi
fi

# 5b. Comptages par table.
table_counts "$TARGET" > "$work/counts"
if [ -f "$manifest" ]; then
  grep '^count|' "$manifest" > "$work/counts.expected" || true
  missing=0; diff=0
  while IFS='|' read -r _ tbl n; do
    got=$(grep -F "count|$tbl|" "$work/counts" | grep -x "count|$tbl|[0-9]*" | head -n 1 | cut -d'|' -f3)
    if [ -z "$got" ]; then ko "table $tbl absente après restauration."; missing=1
    elif [ "$got" != "$n" ]; then
      diff=$((diff + 1))
      if [ "$STRICT" = 1 ]; then ko "table $tbl : $got lignes restaurées, $n au manifeste."; else warn "table $tbl : $got lignes restaurées, $n au manifeste (écritures pendant l'export ?)."; fi
    fi
  done < "$work/counts.expected"
  [ "$missing" = 1 ] || ok "toutes les tables du manifeste existent ($(wc -l < "$work/counts.expected" | tr -d ' '))."
  [ "$diff" -gt 0 ] || ok "comptages par table identiques au manifeste."
else
  info "  (comptages bruts) $(wc -l < "$work/counts" | tr -d ' ') tables."
fi
info "  Comptages : $(sed 's/^count|//; s/|/=/' "$work/counts" | grep -E '^public\.(tenants|users|owners|properties|listings|reservations|audit_events)=' | tr '\n' ' ')"

# 5c. Structure : déclencheurs, politiques RLS, activation RLS, contraintes, index, fonctions.
structure_report "$TARGET" > "$work/struct"
if [ -f "$manifest" ]; then
  while IFS='|' read -r _ kind n h; do
    line=$(grep "^struct|$kind|" "$work/struct" | head -n 1)
    if [ "$line" = "struct|$kind|$n|$h" ]; then ok "structure « $kind » identique ($n)."; else ko "structure « $kind » différente : sauvegarde $n, restauré ${line#struct|$kind|}."; fi
  done <<EOF
$(grep '^struct|' "$manifest")
EOF
fi
bad=$(psqlq -d "$TARGET" -c "select count(*) from pg_constraint where not convalidated")
if [ "$bad" = 0 ]; then ok "aucune contrainte non validée."; else ko "$bad contrainte(s) non validée(s)."; fi

# 5d. Journal d'audit en ajout seul : les déclencheurs refusent réellement TRUNCATE, UPDATE et DELETE (essais annulés, rien n'est modifié).
if psqlq -d "$TARGET" >/dev/null 2>"$work/audit.err" <<'SQL'
begin;
do $$
declare n bigint; refused boolean;
begin
  if to_regclass('public.audit_events') is null then raise exception 'table audit_events absente'; end if;
  refused := false;
  begin truncate audit_events; exception when integrity_constraint_violation then refused := true; end;
  if not refused then raise exception 'TRUNCATE accepté sur audit_events (déclencheur manquant)'; end if;
  select count(*) into n from audit_events;
  if n > 0 then
    refused := false;
    begin update audit_events set summary = summary where id = (select min(id) from audit_events); exception when integrity_constraint_violation then refused := true; end;
    if not refused then raise exception 'UPDATE accepté sur audit_events (déclencheur manquant)'; end if;
    refused := false;
    begin delete from audit_events where id = (select min(id) from audit_events); exception when integrity_constraint_violation then refused := true; end;
    if not refused then raise exception 'DELETE accepté sur audit_events (déclencheur manquant)'; end if;
  end if;
end $$;
rollback;
SQL
then ok "journal d'audit en ajout seul : TRUNCATE, UPDATE et DELETE refusés par les déclencheurs."
else ko "journal d'audit : $(tr '\n' ' ' < "$work/audit.err" | head -c 300)"; fi

# 5e. Isolation RLS : le rôle restreint ne voit rien sans tenant, et seulement le sien avec (essai en lecture seule, annulé).
if psqlq -d "$TARGET" >/dev/null 2>"$work/rls.err" <<'SQL'
begin;
do $$
declare total bigint; mine bigint; seen bigint; t text;
begin
  if not exists (select from pg_roles where rolname = 'nuitsignal_app') then raise exception 'rôle nuitsignal_app absent'; end if;
  if not (select relrowsecurity from pg_class where oid = 'public.properties'::regclass) then raise exception 'RLS désactivée sur properties'; end if;
  select count(*) into total from properties;
  select tenant_id into t from properties limit 1;
  select count(*) into mine from properties where tenant_id = t;
  set local role nuitsignal_app;
  perform set_config('app.tenant_id', '', true);
  select count(*) into seen from properties;
  if seen <> 0 then raise exception 'RLS : % logements visibles sans tenant (0 attendu)', seen; end if;
  if t is not null then
    perform set_config('app.tenant_id', t, true);
    select count(*) into seen from properties;
    if seen <> mine then raise exception 'RLS : % logements visibles pour le tenant (% attendus)', seen, mine; end if;
    if seen = total and exists (select from properties where tenant_id <> t) then raise exception 'RLS : le rôle voit les logements des autres tenants'; end if;
  end if;
  reset role;
end $$;
rollback;
SQL
then ok "isolation RLS : le rôle nuitsignal_app ne voit que le tenant demandé."
else ko "isolation RLS : $(tr '\n' ' ' < "$work/rls.err" | head -c 300)"; fi

# 5f. Échantillon de requêtes métier.
sample=$(psqlq -d "$TARGET" -F ' ' <<'SQL' 2>"$work/sample.err"
select 'propriétaires=' || (select count(*) from tenants)
  || ' logements=' || (select count(*) from properties)
  || ' annonces=' || (select count(*) from listings)
  || ' réservations=' || (select count(*) from reservations)
  || ' nuits=' || coalesce((select sum(nights) from reservations), 0)
  || ' hébergement_cents=' || coalesce((select sum(gross_room_cents) from reservations), 0)
  || ' audit=' || (select count(*) from audit_events)
  || ' dernier_audit=' || coalesce((select max(created_at)::text from audit_events), '-');
select 'incohérences:nuits=' || (select count(*) from reservations where nights <> (check_out - check_in))
  || ' réservations_sans_logement=' || (select count(*) from reservations r where not exists (select from properties p where p.id = r.property_id))
  || ' annonces_sans_logement=' || (select count(*) from listings l where not exists (select from properties p where p.id = l.property_id))
  || ' logements_sans_tenant=' || (select count(*) from properties p where not exists (select from tenants t where t.id = p.tenant_id));
SQL
) || { ko "requêtes métier : $(tr '\n' ' ' < "$work/sample.err" | head -c 300)"; sample=""; }
if [ -n "$sample" ]; then
  info "  Échantillon : $(printf '%s' "$sample" | sed -n 1p)"
  inc=$(printf '%s' "$sample" | sed -n 2p)
  case $inc in
    *=[1-9]*) ko "$inc";;
    *) ok "$inc (tout à 0).";;
  esac
fi

elapsed=$(( $(date +%s) - start ))
if [ "$FAILS" -gt 0 ]; then
  log ECHEC "$FAILS contrôle(s) en échec après $elapsed s. La base $TARGET est conservée pour examen ; ne la mettre en service qu'après analyse." >&2
  exit 1
fi
info "Restauration vérifiée : base $TARGET prête, tous les contrôles passent ($elapsed s au total)."
