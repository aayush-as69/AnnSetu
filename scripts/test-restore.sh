#!/bin/sh
# Exercise both validation guards before allowing a mocked database write.
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export TARGET_DATABASE_URL=mock PATH="$tmp:$PATH" TRACE="$tmp/trace"
cat >"$tmp/psql" <<'MOCK'
#!/bin/sh
case "$*" in
 *information_schema*) echo 0 ;;
 *--single-transaction*) touch "$TRACE" ;;
esac
MOCK
chmod +x "$tmp/psql"
printf 'incomplete' | gzip > "$tmp/partial.gz"
if sh scripts/restore.sh "$tmp/partial.gz"; then exit 1; fi
test ! -e "$TRACE"
printf 'broken' > "$tmp/corrupt.gz"
if sh scripts/restore.sh "$tmp/corrupt.gz"; then exit 1; fi
test ! -e "$TRACE"
printf '%s\n' '-- PostgreSQL database dump complete' | gzip > "$tmp/valid.gz"
sh scripts/restore.sh "$tmp/valid.gz"
test -e "$TRACE"
echo "PASS: only a complete archive reached the mocked restore"
