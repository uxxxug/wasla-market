#!/usr/bin/env bash
# merge-queue-identity.sh — هويّةُ الطلبِ المصطفِّ على حدثِ `merge_group` (Merge Queue · توجيهُ المالك §9).
#
# في الطابورِ يبني GitHub التزامَ «مجموعةِ دمج» على مرجعِ `gh-readonly-queue/<base>/pr-<n>-<sha>`
# ويطلبُ عليه كلَّ فحصٍ مطلوب. حرّاسُ الحوكمةِ في Market تربطُ التغييرَ بفرعِه المسمّى
# (`validate-work-claims.sh` و`lib/state_sync.py` و`verify.sh` يقرؤون `git rev-parse --abbrev-ref HEAD`)،
# وعلى مرجعِ الطابورِ لا حجزَ لذلك الاسم فيفشلُ كلُّ شيءٍ بحقّ.
#
# هذا السكربتُ لا يُخفِّفُ فحصًا: يُثبِتُ أنّ الالتزامَ المسحوبَ هو التزامُ المجموعةِ نفسُه، ويقرأُ
# الطلبَ المصطفَّ من المنصّة (رقمُه من المرجعِ الذي سمّاه GitHub)، ثمّ **يسمّي الفرعَ المحلّيَّ**
# باسمِ رأسِ ذلك الطلب على الالتزامِ نفسِه (لا تتغيّرُ الشجرةُ ولا الالتزام)، ويُصدِّرُ أساسَ المجموعةِ
# `MQ_BASE_SHA` ليُحكَمَ على `merge_group.base_sha..head_sha` — أي على ما سيدمجُه الطابورُ فعلًا.
# كلُّ تناقضٍ إخفاقٌ مغلق (خروج 1).
#
# المدخلات (من سيرِ العمل): MG_HEAD_REF · MG_BASE_REF · MG_HEAD_SHA · MG_BASE_SHA · GITHUB_REPOSITORY.
# الحقنُ للاختبار: WASLA_GH_BIN (بديلُ `gh`) · GITHUB_ENV (ملفُّ التصدير).
set -euo pipefail

fail() { printf '::error::merge-queue-identity: %s\n' "$1" >&2; exit 1; }

for v in MG_HEAD_REF MG_BASE_REF MG_HEAD_SHA MG_BASE_SHA GITHUB_REPOSITORY GITHUB_ENV; do
  [[ -n "${!v:-}" ]] || fail "المتغيّرُ $v فارغ — لا يعملُ هذا السكربتُ إلا على merge_group."
done
GH_BIN="${WASLA_GH_BIN:-gh}"

base="${MG_BASE_REF#refs/heads/}"
ref="${MG_HEAD_REF#refs/heads/}"
[[ "$ref" =~ ^gh-readonly-queue/(.+)/pr-([0-9]+)-([0-9a-f]{40})$ ]] \
  || fail "المرجعُ «$ref» ليسَ مرجعَ طابور (gh-readonly-queue/<base>/pr-<n>-<sha>)."
ref_base="${BASH_REMATCH[1]}"; pr="${BASH_REMATCH[2]}"
[[ "$ref_base" == "$base" ]] || fail "أساسُ المرجعِ «$ref_base» يخالفُ أساسَ الحدثِ «$base»."
[[ "$MG_HEAD_SHA" =~ ^[0-9a-f]{40}$ && "$MG_BASE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "SHA غيرُ صالح."

head_now="$(git rev-parse HEAD)"
[[ "$head_now" == "$MG_HEAD_SHA" ]] || fail "HEAD المسحوبُ ($head_now) ليسَ رأسَ المجموعة ($MG_HEAD_SHA)."
git merge-base --is-ancestor "$MG_BASE_SHA" HEAD || fail "أساسُ المجموعةِ $MG_BASE_SHA ليسَ سلفًا لرأسِها."

json="$("$GH_BIN" api "repos/$GITHUB_REPOSITORY/pulls/$pr")" || fail "تعذّرَ قراءةُ الطلب #$pr من المنصّة."
read -r state pbase prepo head_ref < <(python3 -c '
import json, sys
d = json.loads(sys.stdin.read())
print(d.get("state", ""), (d.get("base") or {}).get("ref", ""),
      ((d.get("head") or {}).get("repo") or {}).get("full_name", "") or "-",
      (d.get("head") or {}).get("ref", ""))
' <<< "$json") || fail "ردُّ المنصّةِ للطلب #$pr غيرُ مقروء."
[[ "$state" == "open" ]] || fail "الطلب #$pr ليسَ مفتوحًا (state=$state)."
[[ "$pbase" == "$base" ]] || fail "أساسُ الطلب #$pr «$pbase» يخالفُ أساسَ المجموعة «$base»."
# اسمُ فرعِ طلبٍ من نسخةٍ خارجيّةٍ قد يطابقُ حجزًا في هذا المستودع — فلا يُقبَل.
[[ "$prepo" == "$GITHUB_REPOSITORY" ]] || fail "رأسُ الطلب #$pr من مستودعٍ آخر ($prepo)."
git check-ref-format --branch "$head_ref" >/dev/null 2>&1 || fail "اسمُ فرعِ الطلب «$head_ref» غيرُ صالح."
[[ "$head_ref" != gh-readonly-queue/* ]] || fail "اسمُ فرعِ الطلب «$head_ref» مرجعُ طابور."

git checkout -q -B "$head_ref"
[[ "$(git rev-parse HEAD)" == "$MG_HEAD_SHA" ]] || fail "تغيّرَ الالتزامُ بعدَ التسمية."
[[ "$(git rev-parse --abbrev-ref HEAD)" == "$head_ref" ]] || fail "لم يُسمَّ الفرعُ المحلّيّ."

printf 'MQ_BASE_SHA=%s\nMQ_PR=%s\nMQ_PR_HEAD_REF=%s\n' "$MG_BASE_SHA" "$pr" "$head_ref" >> "$GITHUB_ENV"
printf '✓ merge-queue-identity: الطلب #%s («%s») · المدى %s..%s\n' "$pr" "$head_ref" "$MG_BASE_SHA" "$MG_HEAD_SHA"
