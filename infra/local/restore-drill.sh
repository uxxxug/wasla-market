#!/usr/bin/env bash
# restore-drill.sh — استعادةٌ معزولةٌ لنسخةٍ من backup.sh وإثباتُ تطابقِ المحتوى (CLM-0791).
#
#   bash infra/local/restore-drill.sh <ملف.dump>
#
# - يتحقّقُ من بصمةِ sha256 قبلَ أيِّ شيء.
# - يُقلِعُ PostgreSQL نفسَه (بالبصمةِ نفسِها في compose.yaml) في حاويةٍ **بلا شبكةٍ**
#   (--network none) — لا اتّصالَ بالحزمةِ الحيّةِ ولا بأيِّ قاعدةٍ إنتاجيّة.
# - يستعيدُ، ثمَّ يحسبُ بصمةَ المحتوى (postgres/fingerprint.sql) ويقارنُها بالقيمةِ
#   المتوقَّعةِ إن مُرِّرَت في EXPECT_FP (من القاعدةِ المصدرِ لحظةَ النسخ).
# - يطبعُ زمنَ الاستعادةِ (RTO المقيس لهذه النسخةِ على هذا المضيف) ولا يدّعي غيرَه.
set -euo pipefail
DUMP="${1:?ملفُّ .dump مطلوب}"
HERE="$(cd "$(dirname "$0")" && pwd)"
read -ra DOCKER <<<"${DOCKER:-docker}"
PG_IMAGE="$(awk '/^  postgres:/{f=1} f&&/image:/{print $2; exit}' "$HERE/compose.yaml")"
[[ "$PG_IMAGE" == *@sha256:* ]] || { echo "restore-drill: صورةُ postgres غيرُ مثبّتةٍ ببصمة" >&2; exit 1; }
( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" )
NAME="wasla-restore-drill-$$"
cleanup() { "${DOCKER[@]}" rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
T0=$(date +%s.%N)
"${DOCKER[@]}" run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=drill-only \
  -e POSTGRES_USER=wasla_admin -e POSTGRES_DB=wasla_market "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do "${DOCKER[@]}" exec "$NAME" pg_isready -U wasla_admin -d wasla_market >/dev/null 2>&1 && break; sleep 1; done
# الأدوارُ عامّةٌ على العنقودِ فلا يحملُها pg_dump: يُنشَأُ دورُ التطبيقِ بلا كلمةِ مرورٍ (لا دخولَ)
# كي تنطبقَ صلاحيّاتُ GRANT كما في المصدر.
"${DOCKER[@]}" exec -i "$NAME" psql -v ON_ERROR_STOP=1 -U wasla_admin -d wasla_market -q \
  -c "CREATE ROLE wasla_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;" \
  -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;"
"${DOCKER[@]}" exec -i "$NAME" pg_restore --exit-on-error --no-owner -U wasla_admin -d wasla_market < "$DUMP"
T1=$(date +%s.%N)
FP="$("${DOCKER[@]}" exec -i "$NAME" psql -U wasla_admin -d wasla_market -tA < "$HERE/postgres/fingerprint.sql" | tail -1)"
echo "restore-drill: fingerprint=$FP  restore_seconds=$(awk "BEGIN{printf \"%.2f\", $T1-$T0}")"
if [[ -n "${EXPECT_FP:-}" ]]; then
  [[ "$FP" == "$EXPECT_FP" ]] || { echo "restore-drill: ✗ البصمةُ لا تطابقُ المصدر ($EXPECT_FP)" >&2; exit 1; }
  echo "restore-drill: ✓ المحتوى المستعادُ يطابقُ المصدرَ"
fi
