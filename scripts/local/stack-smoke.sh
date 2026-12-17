#!/usr/bin/env bash
# stack-smoke.sh — يُقلِعُ infra/local/compose.yaml كاملاً ويقيسُ ما يُدَّعى عنه (CLM-0791).
#
#   WASLA_MARKET_IMAGE=<وسم> bash scripts/local/stack-smoke.sh
#
# يقيس: (1) الهجرةُ بدورِ التطبيقِ غيرِ المميَّزِ تنجحُ للخمسِ (2) الخدماتُ الثلاثُ صحيحةٌ
# في NODE_ENV=production وmarketplace على postgres (3) الحافّةُ: البادئاتُ النشطةُ تصلُ
# خدمتَها (401 = هويّةُ الخدمةِ مفروضة)، المُجمَّدةُ 404، customers/partners 503، مساراتُ الصحّةِ/الجاهزيّةِ/المقاييسِ غيرُ
# مكشوفةٍ (4) PostgreSQL بلا منفذٍ منشورٍ ودورُ التطبيقِ بلا SUPERUSER/BYPASSRLS
# (5) نسخةٌ → استعادةٌ معزولةٌ ببصمةِ محتوى مطابقة (6) نسخةٌ مُعبَثٌ بها تُرفَض
# (7) البياناتُ تبقى بعدَ down/up. ويُنظِّفُ كلَّ شيءٍ (down -v) عند الخروج.
#
# أسرارُه تُولَّدُ هنا وتموتُ مع التشغيل؛ ولا اتّصالَ بأيِّ قاعدةٍ أو خدمةٍ خارجيّة:
# WASLA_CORE_URL يشيرُ إلى https://core.invalid عمداً (لا Core محلّيٌّ في هذا الاختبار).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
L="$ROOT/infra/local"
read -ra DOCKER <<<"${DOCKER:-docker}"
: "${WASLA_MARKET_IMAGE:?WASLA_MARKET_IMAGE مطلوب}"
PORT_HTTP="${WASLA_EDGE_HTTP_PORT:-18080}"
COMPOSE=("${DOCKER[@]}" compose --project-directory "$L" -f "$L/compose.yaml")
[[ -n "${COMPOSE_OVERRIDE:-}" ]] && COMPOSE+=(-f "$COMPOSE_OVERRIDE")
WORK="$(mktemp -d)"; FAIL=0
ok() { printf '✓ %s\n' "$*"; }
bad() { printf '✗ %s\n' "$*"; FAIL=1; }
cleanup() { "${COMPOSE[@]}" --profile backup down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

export WASLA_SECRETS_DIR="$WORK/secrets" WASLA_BACKUP_DIR="$WORK/backups"
export WASLA_EDGE_HTTP_PORT="$PORT_HTTP" WASLA_EDGE_HTTPS_PORT="${WASLA_EDGE_HTTPS_PORT:-18443}" WASLA_SITE_ADDRESS=":80"
mkdir -p "$WASLA_SECRETS_DIR" "$WASLA_BACKUP_DIR"
( umask 027; openssl rand -hex 24 > "$WASLA_SECRETS_DIR/pg_admin_password"; openssl rand -hex 24 > "$WASLA_SECRETS_DIR/pg_app_password" )
# uid/gid 70 = مستخدمُ postgres في صورةِ alpine: يقرأُ السرَّ بالمجموعةِ لا بالعالَم.
chgrp 70 "$WASLA_SECRETS_DIR"/* 2>/dev/null || sudo chgrp 70 "$WASLA_SECRETS_DIR"/*
chmod 0640 "$WASLA_SECRETS_DIR"/*
APP_PW="$(cat "$WASLA_SECRETS_DIR/pg_app_password")"
cat > "$L/market.env" <<ENV
NODE_ENV=production
DATABASE_URL=postgres://wasla_app:$APP_PW@postgres:5432/wasla_market
WASLA_SERVICE_AUTH_KEYS=smoke:active:$(openssl rand -hex 32)
WASLA_SERVICE_AUTH_ACTIVE_KID=smoke
WASLA_CORE_URL=https://core.invalid
WASLA_CORE_ORGANIZATION_ID=00000000-0000-4000-8000-000000000001
WASLA_CORE_SERVICE_TOKEN=$(openssl rand -hex 32)
ENV
chmod 0600 "$L/market.env"
trap 'cleanup; rm -f "$L/market.env"' EXIT

"${COMPOSE[@]}" config -q
if "${COMPOSE[@]}" up -d --wait --wait-timeout 300 edge; then ok "الحزمةُ أقلعَت: postgres → migrate → marketplace/search/delivery (healthy) → edge"
else bad "الإقلاع"; "${COMPOSE[@]}" ps -a; "${COMPOSE[@]}" logs --tail 40; exit 1; fi
code="$("${DOCKER[@]}" inspect "$("${COMPOSE[@]}" ps -aq migrate)" --format '{{.State.ExitCode}}')"
[[ "$code" == 0 ]] && ok "migrate خرجَ بـ0 (الحزمُ الخمسُ بدورِ wasla_app)" || bad "migrate خرجَ بـ$code"

PSQL=("${COMPOSE[@]}" exec -T postgres psql -U wasla_admin -d wasla_market -tA -v ON_ERROR_STOP=1)
roles="$("${PSQL[@]}" -c "select rolsuper::int+rolcreatedb::int+rolcreaterole::int+rolbypassrls::int+rolreplication::int from pg_roles where rolname='wasla_app'")"
[[ "$roles" == 0 ]] && ok "wasla_app بلا SUPERUSER/CREATEDB/CREATEROLE/BYPASSRLS/REPLICATION" || bad "صلاحيّاتُ wasla_app: $roles"
owners="$("${PSQL[@]}" -c "select string_agg(distinct tableowner, ',') from pg_tables where schemaname='public'")"
[[ "$owners" == wasla_app ]] && ok "كلُّ جداولِ public يملكُها wasla_app (لا المشرف)" || bad "ملّاكُ الجداول: $owners"
pub="$("${DOCKER[@]}" inspect "$("${COMPOSE[@]}" ps -q postgres)" --format '{{json .NetworkSettings.Ports}}')"
[[ "$pub" != *HostPort* ]] && ok "PostgreSQL بلا منفذٍ منشورٍ على المضيف" || bad "PostgreSQL منشور: $pub"

h="$("${COMPOSE[@]}" exec -T marketplace node -e "fetch('http://127.0.0.1:8080/health').then(r=>r.text()).then(t=>console.log(t))")"
[[ "$h" == *'"mode":"postgres"'* ]] && ok "marketplace /health: $h" || bad "marketplace /health: $h"

EDGE="${EDGE_URL:-http://127.0.0.1:$PORT_HTTP}"
check() { local p="$1" want="$2" got; got="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$EDGE$p")"
  [[ "$got" == "$want" ]] && ok "الحافّة $p → $got" || bad "الحافّة $p → $got (المتوقَّع $want)"; }
for p in /stores /products /categories /search /delivery /store-orders; do check "$p" 401; done
for p in /customers /partners; do check "$p" 503; done
for p in /identity /orders /health /search/health /delivery/health /delivery/ready /partners/ready /metrics; do check "$p" 404; done

"${PSQL[@]}" -q < "$L/postgres/seed-synthetic.sql"
SRC_FP="$("${PSQL[@]}" < "$L/postgres/fingerprint.sql" | tail -1)"
ok "بصمةُ المصدر: $SRC_FP"
"${COMPOSE[@]}" --profile backup run --rm backup
DUMP="$(ls "$WASLA_BACKUP_DIR"/*.dump | head -1)"
EXPECT_FP="$SRC_FP" DOCKER="${DOCKER[*]}" bash "$L/restore-drill.sh" "$DUMP" && ok "استعادةٌ معزولةٌ مطابقة" || bad "الاستعادةُ المعزولة"

cp "$DUMP" "$WORK/tampered.dump"; sed "s#$(basename "$DUMP")#tampered.dump#" "$DUMP.sha256" > "$WORK/tampered.dump.sha256"
printf 'X' | dd of="$WORK/tampered.dump" bs=1 seek=4096 conv=notrunc 2>/dev/null
if DOCKER="${DOCKER[*]}" bash "$L/restore-drill.sh" "$WORK/tampered.dump" >/dev/null 2>&1; then bad "نسخةٌ مُعبَثٌ بها قُبِلَت"
else ok "نسخةٌ مُعبَثٌ بها رُفِضَت قبلَ الاستعادة"; fi

"${COMPOSE[@]}" down >/dev/null
"${COMPOSE[@]}" up -d --wait --wait-timeout 300 edge >/dev/null
AFTER="$("${PSQL[@]}" < "$L/postgres/fingerprint.sql" | tail -1)"
[[ "$AFTER" == "$SRC_FP" ]] && ok "البياناتُ باقيةٌ بعدَ down/up" || bad "بعدَ down/up: $AFTER ≠ $SRC_FP"

exit "$FAIL"
