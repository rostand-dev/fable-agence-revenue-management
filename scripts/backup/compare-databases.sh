#!/bin/sh
# NuitSignal : compare deux bases table par table (nombre de lignes et empreinte md5 du contenu) : preuve qu'une restauration est fidèle.
# Usage : compare-databases.sh BASE_SOURCE BASE_RESTAUREE   (connexion par PGHOST, PGPORT, PGUSER, PGPASSWORD)
# COMPARE_SECOND_PGPORT (facultatif) : port du serveur de la seconde base, quand les deux bases sont sur deux serveurs (migration de version, test-migration-pg19.sh) ; absent = même serveur.
# À utiliser sur une base qui n'est plus modifiée (copie ou test mensuel) : une base en service change entre les deux lectures.
# Code de sortie non nul si une table diffère ou manque. Coûteux sur une grosse base (lit chaque table en entier).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh source-path=SCRIPTDIR
. "$here/lib.sh"
[ $# -eq 2 ] || die "Usage : compare-databases.sh BASE_SOURCE BASE_RESTAUREE"
pg_defaults
require_tools psql md5sum

fingerprints() { # base : « schéma.table|nombre|md5 » par table
  psqlq -d "$1" -c "select s.n||'|'||(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %s', s.n), false, true, '')))[1]::text||'|'||(xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(t::text, E''\n'' order by t::text), '''')) as h from %s t', s.n), false, true, '')))[1]::text from (select format('%I.%I', schemaname, tablename) as n from pg_tables where schemaname in ('public','drizzle')) s order by 1"
}
a=$(mktemp); b=$(mktemp)
trap 'rm -f "$a" "$b"' EXIT
fingerprints "$1" > "$a" || die "Lecture de $1 impossible."
if [ -n "${COMPARE_SECOND_PGPORT:-}" ]; then
  ( PGPORT=$COMPARE_SECOND_PGPORT; export PGPORT; fingerprints "$2" ) > "$b" || die "Lecture de $2 impossible."
else
  fingerprints "$2" > "$b" || die "Lecture de $2 impossible."
fi
[ -s "$a" ] || die "Aucune table dans $1."
n=$(wc -l < "$a" | tr -d ' ')
if cmp -s "$a" "$b"; then
  info "Bases identiques : $n tables, mêmes comptages et mêmes empreintes ($(awk -F'|' '{s+=$2} END {print s}' "$a") lignes)."
else
  log ECHEC "Les bases $1 et $2 diffèrent :" >&2
  diff "$a" "$b" >&2 || true
  exit 1
fi
