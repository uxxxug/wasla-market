# gov-cases-merge-queue.sh — حالاتُ طفرةٍ لـ`scripts/ci/merge-queue-identity.sh` (CLM-0781 · Merge Queue).
#
# تُستدعى من `scripts/checks/test-governance.sh` وتعتمدُ على `t()` المُعرَّفةِ هناك.
# السكربتُ يسمّي الفرعَ المحلّيَّ باسمِ رأسِ الطلبِ المصطفِّ على حدثِ `merge_group` ويُصدِّرُ أساسَ
# المجموعة — فبابُه الوحيدُ أن يرفضَ كلَّ تناقض. لكلِّ تناقضٍ هنا طفرةٌ يجبُ أن تُسقِطَه، والأصلُ
# يجبُ أن يمرَّ ويُسمّي الفرعَ فعلًا — وإلّا فقد يكونُ ساقطًا دائمًا لا عاضًّا.
# لا شبكةَ: `WASLA_GH_BIN` يُحقَنُ بقارئٍ وهميٍّ يطبعُ ردًّا مُعدًّا.

printf '\n\033[1m[MQ] هويّةُ الطلبِ المصطفِّ على merge_group (CLM-0781)\033[0m\n'

MQI="$REPO_ROOT/scripts/ci/merge-queue-identity.sh"
if [[ ! -f "$MQI" ]]; then
  printf '  \033[31m✗\033[0m %s مفقودٌ\n' "$MQI"; ((FAIL++))
  return 0 2>/dev/null || exit 1
fi

MQ_DIR="$(mktemp -d)"
git -C "$MQ_DIR" init -q -b main
git -C "$MQ_DIR" -c user.name=t -c user.email=t@t commit -q --allow-empty -m base
MQ_BASE="$(git -C "$MQ_DIR" rev-parse HEAD)"
git -C "$MQ_DIR" -c user.name=t -c user.email=t@t commit -q --allow-empty -m group
MQ_HEAD="$(git -C "$MQ_DIR" rev-parse HEAD)"
MQ_REF="gh-readonly-queue/main/pr-77-$(printf '%040d' 0 | tr 0 a)"
git -C "$MQ_DIR" checkout -q -B "$MQ_REF"
MQ_GH="$MQ_DIR/.fake-gh"; MQ_JSON="$MQ_DIR/.pr.json"
printf '#!/usr/bin/env bash\n[[ "$*" == "api repos/o/r/pulls/77" ]] || exit 3\ncat "%s"\n' "$MQ_JSON" > "$MQ_GH"; chmod +x "$MQ_GH"
_mq_pr() { printf '{"state":"%s","base":{"ref":"%s"},"head":{"ref":"%s","repo":{"full_name":"%s"}}}' "$1" "$2" "$3" "$4" > "$MQ_JSON"; }
_mq_run() {  # $1 = HEAD_REF · $2 = BASE_REF · $3 = HEAD_SHA · $4 = BASE_SHA
  git -C "$MQ_DIR" checkout -q "$MQ_REF" 2>/dev/null
  : > "$MQ_DIR/.env"
  ( cd "$MQ_DIR" && env MG_HEAD_REF="$1" MG_BASE_REF="$2" MG_HEAD_SHA="$3" MG_BASE_SHA="$4" \
      GITHUB_REPOSITORY=o/r GITHUB_ENV="$MQ_DIR/.env" WASLA_GH_BIN="$MQ_GH" bash "$MQI" ) || return 1
  [[ "$(git -C "$MQ_DIR" rev-parse --abbrev-ref HEAD)" == "feat/x" ]] || return 1
  grep -qx "MQ_BASE_SHA=$4" "$MQ_DIR/.env"
}

_mq_pr open main feat/x o/r
t "MQ1: الأصلُ يمرُّ — الفرعُ يُسمّى feat/x على الالتزامِ نفسِه ويُصدَّرُ الأساس" pass \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
t "MQ2: مرجعٌ ليسَ مرجعَ طابورٍ يُسقِط" fail \
  _mq_run refs/heads/feat/x refs/heads/main "$MQ_HEAD" "$MQ_BASE"
t "MQ3: أساسُ الحدثِ يخالفُ أساسَ المرجعِ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/release "$MQ_HEAD" "$MQ_BASE"
t "MQ4: HEAD المسحوبُ ليسَ رأسَ المجموعةِ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_BASE" "$MQ_BASE"
t "MQ5: أساسٌ ليسَ سلفًا للرأسِ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$(printf '%040d' 0 | tr 0 b)"
_mq_pr closed main feat/x o/r
t "MQ6: الطلبُ غيرُ مفتوحٍ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
_mq_pr open release feat/x o/r
t "MQ7: أساسُ الطلبِ يخالفُ أساسَ المجموعةِ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
_mq_pr open main feat/x fork/r
t "MQ8: رأسُ الطلبِ من نسخةٍ خارجيّةٍ يُسقِط (لا ينتحلُ اسمَ حجز)" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
_mq_pr open main "$MQ_REF" o/r
t "MQ9: اسمُ فرعِ الطلبِ مرجعُ طابورٍ يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
rm -f "$MQ_JSON"
t "MQ10: تعذُّرُ قراءةِ الطلبِ من المنصّةِ يُسقِط (fail-closed)" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" "$MQ_BASE"
_mq_pr open main feat/x o/r
t "MQ11: متغيّرٌ ناقصٌ (لا merge_group) يُسقِط" fail \
  _mq_run "refs/heads/$MQ_REF" refs/heads/main "$MQ_HEAD" ""

rm -rf "$MQ_DIR"
