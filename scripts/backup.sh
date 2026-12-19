#!/usr/bin/env sh
# Nightly PostgreSQL backup: pg_dump | gzip, upload to the S3-compatible bucket, keep 14 daily.
#
#   DATABASE_URL=postgres://...  BACKUP_BUCKET=annsetu-backups  scripts/backup.sh
#
# Uploads use the AWS CLI, which works with Cloudflare R2 and MinIO through S3_ENDPOINT.
# Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (or S3_ACCESS_KEY_ID /
# S3_SECRET_ACCESS_KEY). With BACKUP_DIR set and no bucket, backups stay in that folder instead.
set -eu
: "${DATABASE_URL:?DATABASE_URL is required}"
KEEP="${BACKUP_KEEP:-14}"
PREFIX="${BACKUP_PREFIX:-postgres}"
STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"
NAME="annsetu-${STAMP}.sql.gz"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# --no-owner/--no-privileges so the dump restores into a database with a different role.
pg_dump --no-owner --no-privileges --format=plain "$DATABASE_URL" > "$TMP/dump.sql"
grep -q '^-- PostgreSQL database dump complete' "$TMP/dump.sql" || { echo "incomplete dump" >&2; exit 1; }
gzip -9 < "$TMP/dump.sql" > "$TMP/$NAME"
gzip -t "$TMP/$NAME"
SIZE="$(wc -c < "$TMP/$NAME" | tr -d ' ')"
[ "$SIZE" -gt 1000 ] || { echo "backup looks empty ($SIZE bytes); not uploading" >&2; exit 1; }

if [ -n "${BACKUP_BUCKET:-}" ]; then
  export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:-}}"
  export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:-}}"
  export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-${S3_REGION:-auto}}"
  EP=""; [ -n "${S3_ENDPOINT:-}" ] && EP="--endpoint-url $S3_ENDPOINT"
  # shellcheck disable=SC2086
  aws s3 cp $EP --only-show-errors "$TMP/$NAME" "s3://$BACKUP_BUCKET/$PREFIX/$NAME"
  # Keep the newest $KEEP; names sort by time.
  # shellcheck disable=SC2086
  aws s3 ls $EP "s3://$BACKUP_BUCKET/$PREFIX/" | awk '{print $4}' | grep '^annsetu-.*\.sql\.gz$' | sort -r | tail -n +"$((KEEP + 1))" |
    while read -r old; do aws s3 rm $EP --only-show-errors "s3://$BACKUP_BUCKET/$PREFIX/$old"; done
  echo "uploaded s3://$BACKUP_BUCKET/$PREFIX/$NAME ($SIZE bytes)"
else
  DIR="${BACKUP_DIR:?set BACKUP_BUCKET or BACKUP_DIR}"
  mkdir -p "$DIR"
  mv "$TMP/$NAME" "$DIR/$NAME"
  ls -1 "$DIR" | grep '^annsetu-.*\.sql\.gz$' | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f "$DIR/$old"; done
  echo "saved $DIR/$NAME ($SIZE bytes)"
fi
