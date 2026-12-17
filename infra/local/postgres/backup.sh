#!/bin/sh
# نسخةٌ منطقيّةٌ كاملةٌ (pg_dump -Fc) + بصمةُ sha256، ثمَّ تحقّقٌ بقراءةِ الفهرس (pg_restore -l).
# لا يُرفَعُ شيءٌ خارجَ المضيف هنا: النقلُ خارجَ الموقعِ خطوةٌ مستقلّةٌ بقرارِ المالك.
set -eu
umask 077
printf 'postgres:5432:*:%s:%s\n' "$PGUSER" "$(cat /run/secrets/pg_admin_password)" > "$PGPASSFILE"
chmod 600 "$PGPASSFILE"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="/backups/wasla_market-$TS.dump"
pg_dump --format=custom --no-owner --file="$OUT.partial" "$PGDATABASE"
pg_restore --list "$OUT.partial" > /dev/null
mv "$OUT.partial" "$OUT"
( cd /backups && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256" )
echo "backup: $(basename "$OUT") $(wc -c < "$OUT") bytes"
