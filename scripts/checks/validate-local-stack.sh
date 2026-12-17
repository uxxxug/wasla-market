#!/usr/bin/env bash
# validate-local-stack.sh — يولِّدُ إعدادَ Compose النهائيَّ بقيمٍ وهميّةٍ ويمرّرُه للحارس (CLM-0791).
# لا يُقلِعُ شيئاً ولا يقرأُ سرّاً: `docker compose config` فقط.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
L="$ROOT/infra/local"
read -ra DOCKER <<<"${DOCKER:-docker}"
python3 "$ROOT/scripts/checks/validate-local-stack.py" --self-test
# من verify.sh: بلا Docker Compose يبقى الاختبارُ الذاتيُّ وحدَه، ويُقالُ ذلك صراحةً (لا نجاحَ صامت).
# سيرُ العمل local-stack.yml يشغّلُ المسارَ الكاملَ دائماً على مُشغِّلٍ فيه Docker.
if ! "${DOCKER[@]}" compose version >/dev/null 2>&1; then
  echo "validate-local-stack: Docker Compose غيرُ متاحٍ هنا — نُفِّذَ الاختبارُ الذاتيُّ فقط؛ الفحصُ الكاملُ في .github/workflows/local-stack.yml"
  exit 0
fi
TMP="$(mktemp -d)"; CREATED=0
cleanup() { rm -rf "$TMP"; if ((CREATED)); then rm -f "$L/market.env"; fi; }
trap cleanup EXIT
mkdir -p "$TMP/secrets"; : > "$TMP/secrets/pg_admin_password"; : > "$TMP/secrets/pg_app_password"
# env_file يجبُ أن يوجدَ ليُحلَّ: فارغٌ مؤقّتٌ إن غاب، ويُحذَفُ عند الخروج.
[[ -e "$L/market.env" ]] || { : > "$L/market.env"; CREATED=1; }
WASLA_MARKET_IMAGE=wasla-market-image-under-test WASLA_SECRETS_DIR="$TMP/secrets" \
  "${DOCKER[@]}" compose --project-directory "$L" -f "$L/compose.yaml" \
  --profile backup --profile core-identity config --format json > "$TMP/config.json"
python3 "$ROOT/scripts/checks/validate-local-stack.py" "$TMP/config.json"
