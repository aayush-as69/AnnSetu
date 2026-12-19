#!/usr/bin/env sh
# Restore a backup into a database. Refuses a database that already has tables unless --force.
#
#   TARGET_DATABASE_URL=postgres://.../annsetu_restore scripts/restore.sh s3://annsetu-backups/postgres/annsetu-....sql.gz
#   TARGET_DATABASE_URL=postgres://.../annsetu_restore scripts/restore.sh ./backups/annsetu-....sql.gz
#   ... scripts/restore.sh latest          (newest object in BACKUP_BUCKET/BACKUP_PREFIX)
set -eu
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required (restore into a fresh database first)}"
SRC="${1:?usage: restore.sh <s3://... | file.sql.gz | latest> [--force]}"
FORCE="${2:-}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
EP=""; [ -n "${S3_ENDPOINT:-}" ] && EP="--endpoint-url $S3_ENDPOINT"
export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:-}}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:-}}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-${S3_REGION:-auto}}"

if [ "$SRC" = "latest" ]; then
  : "${BACKUP_BUCKET:?BACKUP_BUCKET is required for 'latest'}"
  PREFIX="${BACKUP_PREFIX:-postgres}"
  # shellcheck disable=SC2086
  NAME="$(aws s3 ls $EP "s3://$BACKUP_BUCKET/$PREFIX/" | awk '{print $4}' | grep '^annsetu-.*\.sql\.gz$' | sort | tail -n 1)"
  [ -n "$NAME" ] || { echo "no backups found" >&2; exit 1; }
  SRC="s3://$BACKUP_BUCKET/$PREFIX/$NAME"
fi
case "$SRC" in
  s3://*) aws s3 cp $EP --only-show-errors "$SRC" "$TMP/backup.sql.gz"; FILE="$TMP/backup.sql.gz" ;;
  *) FILE="$SRC" ;;
esac

TABLES="$(psql "$TARGET_DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'")"
if [ "$TABLES" != "0" ] && [ "$FORCE" != "--force" ]; then
  echo "target database already has $TABLES tables; restore into an empty database or pass --force" >&2
  exit 1
fi
gzip -t "$FILE"
gunzip -c "$FILE" > "$TMP/restore.sql"
grep -q '^-- PostgreSQL database dump complete' "$TMP/restore.sql" || { echo "incomplete dump" >&2; exit 1; }
psql -X --single-transaction --quiet --set ON_ERROR_STOP=1 "$TARGET_DATABASE_URL" -f "$TMP/restore.sql" > /dev/null
echo "restored $SRC"
psql "$TARGET_DATABASE_URL" -Atc "select 'organizations', count(*) from organizations union all select 'donations', count(*) from donations union all select 'allocations', count(*) from allocations union all select 'migrations', count(*) from drizzle.__drizzle_migrations"
