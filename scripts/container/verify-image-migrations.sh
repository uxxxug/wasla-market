#!/usr/bin/env bash
# verify-image-migrations.sh — الهجراتُ تُشغَّلُ من الصورةِ المنشورةِ نفسِها. (M2-02 · مراجعةُ #71)
#
# ── العيبُ المقيسُ الذي عولِجَ هنا ─────────────────────────────────────────
# بعدَ M2-02 لم تعُدْ الصورةُ تشحنُ `tsx`، وكلُّ `db:migrate` (16 حزمةً على main
# 6546faa4) كانَ `tsx src/db/migrate-cli.ts`. فلم يكنْ في الصورةِ أيُّ طريقٍ
# لتشغيلِ الهجرات. صارَ لكلِّ حزمةٍ `db:migrate:runtime` من `dist` تحتَ بوّابةِ
# الملكيّةِ (يفرضُ شكلَهُ البابُ 11)، وهذا السكربتُ يقيسُهُ **داخلَ الصورةِ**:
#
#   1) مكوّنٌ نشطٌ أو مُجمَّدٌ جزئيّاً: الهجرةُ تنجحُ (0)، ثمَّ تنجحُ ثانيةً على
#      القاعدةِ نفسِها (إعادةُ المحاولةِ آمنةٌ).
#   2) مكوّنٌ مُجمَّدٌ: بوّابةُ الملكيّةِ ترفضُ بـ78 قبلَ أيِّ اتّصالٍ، ولا جدولَ
#      جديدٌ في القاعدة.
#   3) قاعدةٌ لا تُجيبُ: خروجٌ غيرُ صفريٍّ (لا نجاحَ صامتٌ).
#   4) `DATABASE_URL` غائبٌ: خروجٌ غيرُ صفريٍّ.
#
# الاستعمالُ:
#   MIGRATE_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/db \
#     scripts/container/verify-image-migrations.sh <وسمُ الصورة>
#
# الشبكةُ `host` لأنَّ القاعدةَ على المضيفِ. القاعدةُ **قاعدةُ اختبارٍ فارغةٌ** —
# لا يُشغَّلُ هذا على قاعدةٍ إنتاجيّةٍ (موافقةٌ تشغيليّةٌ منفصلةٌ).
#
# حدٌّ مُعلَنٌ: هذا يُثبِتُ طريقَ الهجرةِ من الصورةِ وتكرارَها وفشلَها الصريحَ. لا
# يُثبِتُ ترتيبَ الهجراتِ بينَ الخدماتِ ولا هجرةً فوقَ بياناتٍ إنتاجيّةٍ.
set -uo pipefail

TAG="${1:?وسمُ الصورةِ مطلوبٌ}"
URL="${MIGRATE_DATABASE_URL:?MIGRATE_DATABASE_URL مطلوبٌ (قاعدةُ اختبارٍ فارغةٌ)}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
read -ra DOCKER <<<"${DOCKER:-docker}"  # يقبلُ "sudo docker"
GRN=$'\033[32m'; RED=$'\033[31m'; RST=$'\033[0m'
FAILURES=()

# الحِزَمُ وحالتُها من المستودعِ نفسِهِ: البيانُ وسجلُّ الملكيّة — لا قائمةَ مكتوبةً هنا.
mapfile -t ROWS < <(python3 - "$ROOT" <<'PY'
import json, sys
from pathlib import Path
root = Path(sys.argv[1])
reg = json.loads((root / "packages/ownership/component-ownership.json").read_text(encoding="utf-8"))
status = {c.get("package"): c.get("status") for c in reg["components"] if c.get("package")}
for m in sorted(root.glob("services/*/package.json")):
    d = json.loads(m.read_text(encoding="utf-8"))
    if "db:migrate:runtime" in (d.get("scripts") or {}):
        print(f"{d['name']}\t{status.get(d['name'], 'unregistered')}")
PY
)
((${#ROWS[@]} > 0)) || { echo "لا حزمةَ لها db:migrate:runtime" >&2; exit 1; }

run() { # run <pkg> <database_url|-> → يطبعُ رمزَ الخروجِ في آخرِ سطر
  local env=(-e WASLA_START_SCRIPT=db:migrate:runtime)
  [[ "$2" != "-" ]] && env+=(-e "DATABASE_URL=$2")
  timeout 120 "${DOCKER[@]}" run --rm --network host "${env[@]}" "$TAG" "$1" 2>&1
  echo "exit=$?"
}
tables() {
  "${DOCKER[@]}" run --rm --network host -e "DATABASE_URL=$URL" --entrypoint node "$TAG" \
    --input-type=module -e "import pg from '/app/node_modules/.pnpm/node_modules/pg/lib/index.js';
      const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
      const r = await c.query(\"select count(*)::int n from pg_tables where schemaname not in ('pg_catalog','information_schema')\");
      console.log(r.rows[0].n); await c.end();" 2>/dev/null || echo "?"
}

for row in "${ROWS[@]}"; do
  pkg="${row%%$'\t'*}"; st="${row#*$'\t'}"
  case "$st" in
    active|partially-frozen)
      for attempt in 1 2; do
        out="$(run "$pkg" "$URL")"; code="${out##*exit=}"
        if [[ "$code" == 0 ]]; then
          printf '%s✓%s %s (%s): الهجرةُ من الصورةِ نجحَتْ — المحاولةُ %s\n' "$GRN" "$RST" "$pkg" "$st" "$attempt"
        else
          FAILURES+=("$pkg ($st): المحاولةُ $attempt خرجَتْ بـ$code — $(tail -3 <<<"$out" | head -2 | tr '\n' ' ' | cut -c1-200)")
        fi
      done
      ;;
    *)
      before="$(tables)"
      out="$(run "$pkg" "$URL")"; code="${out##*exit=}"
      after="$(tables)"
      if [[ "$code" == 78 && "$before" =~ ^[0-9]+$ && "$before" == "$after" ]]; then
        printf '%s✓%s %s (%s): بوّابةُ الملكيّةِ رفضَتْ بـ78 ولا جدولَ جديدٌ (%s)\n' "$GRN" "$RST" "$pkg" "$st" "$after"
      else
        FAILURES+=("$pkg ($st): المتوقَّعُ 78 بلا كتابةٍ، والمقيسُ خروجُ $code والجداولُ $before→$after")
      fi
      ;;
  esac
done

# خروجٌ «غيرُ صفريٍّ» لا يكفي: 124 مهلةٌ و125–127 فشلُ Docker أو أمرٌ غيرُ موجودٍ،
# وكلُّها تُخفي أنَّ الهجرةَ لم تُجرَّبْ أصلاً.
explicit_failure() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 != 0 && ($1 < 124 || $1 > 127) )); }

# الفشلُ الصريحُ: أوّلُ حزمةٍ نشطةٍ على منفذٍ مغلقٍ، ثمَّ بلا DATABASE_URL.
active="$(printf '%s\n' "${ROWS[@]}" | awk -F'\t' '$2=="active"{print $1; exit}')"
if [[ -n "$active" ]]; then
  out="$(run "$active" "postgres://nobody:none@127.0.0.1:1/none")"; code="${out##*exit=}"
  if explicit_failure "$code"; then printf '%s✓%s %s: قاعدةٌ لا تُجيبُ ⇒ خروجُ %s\n' "$GRN" "$RST" "$active" "$code"
  else FAILURES+=("$active: قاعدةٌ لا تُجيبُ ⇒ خروجُ $code، والمطلوبُ فشلٌ صريحٌ (≠0 وخارجَ 124–127)"); fi
  out="$(run "$active" -)"; code="${out##*exit=}"
  if explicit_failure "$code"; then printf '%s✓%s %s: بلا DATABASE_URL ⇒ خروجُ %s\n' "$GRN" "$RST" "$active" "$code"
  else FAILURES+=("$active: بلا DATABASE_URL ⇒ خروجُ $code، والمطلوبُ فشلٌ صريحٌ (≠0 وخارجَ 124–127)"); fi
fi

if ((${#FAILURES[@]})); then
  printf '%s✗ هجراتُ الصورة:%s\n' "$RED" "$RST"
  printf '  ✗ %s\n' "${FAILURES[@]}"
  exit 1
fi
printf '%s✓ هجراتُ الصورة: %s حزمةً — النشطةُ تُهاجِرُ مرّتينِ، والمُجمَّدةُ تُرفَضُ بـ78، والفشلُ صريحٌ.%s\n' "$GRN" "${#ROWS[@]}" "$RST"
