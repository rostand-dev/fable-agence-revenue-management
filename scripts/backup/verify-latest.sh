#!/bin/sh
# NuitSignal : test de restauration mensuel (US-121) : prend la sauvegarde la plus récente de BACKUP_DIR, vérifie qu'elle est assez fraîche
# (RPO 24 h), la restaure dans une base jetable « nuitsignal_verification » avec tous les contrôles d'intégrité, puis supprime cette base.
# À planifier une fois par mois (Coolify : Scheduled Tasks) ; code de sortie non nul au moindre problème. Ne touche jamais à la base en service.
# Variables : BACKUP_ENCRYPTION_KEY, BACKUP_DIR (défaut /backups), BACKUP_MAX_AGE_HOURS (âge maximal de la dernière sauvegarde, défaut 26),
# connexion libpq (PGHOST, PGUSER, PGPASSWORD ; POSTGRES_* en repli).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
require_key
BACKUP_DIR=${BACKUP_DIR:-/backups}
MAX_AGE=${BACKUP_MAX_AGE_HOURS:-26}
require_uint BACKUP_MAX_AGE_HOURS "$MAX_AGE"
pg_defaults
VERIF_DB=nuitsignal_verification
latest=$(ls -1 "$BACKUP_DIR" 2>/dev/null | grep -E "$BACKUP_NAME_RE" | sort | tail -n 1 || true)
[ -n "$latest" ] || die "Aucune sauvegarde dans $BACKUP_DIR."
f="$BACKUP_DIR/$latest"
if [ -n "$(find "$f" -mmin +$((MAX_AGE * 60)))" ]; then
  die "La dernière sauvegarde ($latest) a plus de $MAX_AGE h : l'objectif de point de reprise (24 h) n'est pas tenu. Vérifier la tâche planifiée."
fi
info "Dernière sauvegarde : $latest (moins de $MAX_AGE h)."
rc=0
sh "$here/restore.sh" --force --strict-counts --target-db "$VERIF_DB" "$f" || rc=$?
psqlq -d "${RESTORE_ADMIN_DB:-postgres}" -c "drop database if exists \"$VERIF_DB\"" >/dev/null 2>&1 || warn "Base $VERIF_DB non supprimée : la supprimer à la main."
[ "$rc" = 0 ] || die "Test de restauration en ÉCHEC (code $rc) : la sauvegarde $latest n'est pas fiable."
info "Test de restauration réussi : $latest est exploitable."
