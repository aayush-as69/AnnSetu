#!/bin/sh
# Run in the project root. No database connection or external storage.
set -eu
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/pg_dump" <<'DUMP'
#!/bin/sh
head -c 4000 /dev/urandom | base64
echo 'Simulated partial dump' >&2
exit 1
DUMP
chmod +x "$tmp/pg_dump"
if env -i PATH="$tmp:/usr/bin:/bin" DATABASE_URL=placeholder BACKUP_DIR="$tmp/out" sh scripts/backup.sh; then
 echo 'FAIL — a partial dump returned success'
 exit 1
fi
if test -d "$tmp/out" && test -n "$(ls -A "$tmp/out")"; then
 echo 'FAIL — a partial dump was retained'
 exit 1
fi
echo 'PASS — partial dump rejected'
