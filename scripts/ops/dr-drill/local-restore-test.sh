#!/usr/bin/env bash
# CLM-0766 — Docker-free backup → encrypt → decrypt → restore → compare test
# for a THROW-AWAY local PostgreSQL (developer machine or CI test database).
#
# Usage:
#   RESTORE_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55433/postgres \
#     bash scripts/ops/dr-drill/local-restore-test.sh [out_dir]
#
# Env:
#   RESTORE_TEST_ADMIN_URL  superuser URL of a disposable cluster. Refused unless the host is
#                           127.0.0.1 / localhost / ::1 (never a shared or production database).
#   RESTORE_TEST_SERVICES   services whose real migrations are applied to the source
#                           (default "marketplace"; e.g. "customers marketplace search delivery").
#   SEED_BASE_ROWS          synthetic rows per table (default 200).
#
# Why it exists: the existing proofs (scripts/ops/db-backup/backup.sh via risk-0056/verify-backup.sh,
# and scripts/ops/dr-drill/restore-drill.sh) start a scratch postgres:17 with `docker run`. Where
# Docker is unavailable, nothing could prove a restore. This script exercises the same stages
# with the same checksum code (table-checksums.sh + checksum-settings.txt) and the same synthetic
# seeder (seed-synthetic.mjs), against two databases it creates and drops itself:
#   1. source  : real migrations + synthetic rows (no production data, no PII)
#   2. dump    : pg_dump -Fc
#   3. encrypt : gpg AES256 with a passphrase generated here, held only in this process, never printed
#   4. decrypt : the ciphertext must decrypt to the dump byte-for-byte
#   5. restore : pg_restore --exit-on-error --single-transaction into a fresh database
#   6. compare : per-table row count + content checksum, source vs restored, must be identical
#   7. negative: wrong passphrase must fail; a tampered ciphertext must fail
# It prints totals only (tables, rows, seconds), never per-table figures or the passphrase.
#
# What it is NOT: not a production backup, not proof that the scheduled db-backup.yml works
# (that needs the owner's SUPABASE_DB_URL / BACKUP_PASSPHRASE secrets), and not a production RTO.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/scripts/ops/dr-drill"
OUT="${1:-$(mktemp -d)}"
ADMIN="${RESTORE_TEST_ADMIN_URL:?RESTORE_TEST_ADMIN_URL is required (a disposable local cluster)}"
SERVICES="${RESTORE_TEST_SERVICES:-marketplace}"
export SEED_BASE_ROWS="${SEED_BASE_ROWS:-200}"

fail() { echo "RESTORE-TEST FAIL stage=$1 · $2" >&2; exit 1; }
ms() { echo $(( $(date +%s%N) / 1000000 )); }  # portable: some `date` builds ignore %3N

host="$(python3 -c 'import sys,urllib.parse as u; print(u.urlsplit(sys.argv[1]).hostname or "")' "$ADMIN")"
case "$host" in
  127.0.0.1|localhost|::1) ;;
  *) fail guard "host '${host}' is not loopback — refusing (throw-away local clusters only)";;
esac
[[ "$SEED_BASE_ROWS" =~ ^[0-9]+$ ]] || fail guard "SEED_BASE_ROWS must be an integer"
for bin in psql pg_dump pg_restore gpg python3 node openssl cmp; do
  command -v "$bin" >/dev/null || fail guard "missing tool: $bin"
done

url_for() { python3 -c 'import sys,urllib.parse as u; p=u.urlsplit(sys.argv[1]); print(u.urlunsplit(p._replace(path="/"+sys.argv[2])))' "$ADMIN" "$1"; }
SUFFIX="$(date -u +%Y%m%d%H%M%S)_$$"
SRC_DB="wasla_rt_src_${SUFFIX}"; DST_DB="wasla_rt_dst_${SUFFIX}"
SRC="$(url_for "$SRC_DB")"; DST="$(url_for "$DST_DB")"
WORK="$OUT/work"; mkdir -p "$WORK"
PASS="$(openssl rand -base64 48 | tr -d '\n')"

cleanup() {
  psql "$ADMIN" -q -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS \"$SRC_DB\" WITH (FORCE)" >/dev/null 2>&1 || true
  psql "$ADMIN" -q -v ON_ERROR_STOP=0 -c "DROP DATABASE IF EXISTS \"$DST_DB\" WITH (FORCE)" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

psql "$ADMIN" -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$SRC_DB\"" >/dev/null || fail setup "create source database"
psql "$ADMIN" -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DST_DB\"" >/dev/null || fail setup "create target database"

# 1 — source: real migrations, then synthetic rows
for s in $SERVICES; do
  [[ "$s" =~ ^[a-z][a-z-]*$ ]] || fail guard "bad service name"
  (cd "$ROOT" && DATABASE_URL="$SRC" pnpm --silent --filter "@wasla/${s}-service" db:migrate >"$WORK/migrate-${s}.log" 2>&1) \
    || fail migrate "db:migrate failed for ${s} (see $WORK/migrate-${s}.log before cleanup)"
done
TABLES=$(psql "$SRC" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")
[ "$TABLES" -ge 1 ] || fail migrate "no public tables after migrations"
(cd "$ROOT" && SEED_DB_URL="$SRC" node "$HERE/seed-synthetic.mjs" "$WORK/seed-report.json" >/dev/null) || fail seed "seed-synthetic.mjs failed"

# 2 — dump
t0=$(ms)
pg_dump -Fc --no-owner --no-privileges -f "$WORK/src.dump" "$SRC" || fail dump "pg_dump failed"
[ -s "$WORK/src.dump" ] || fail dump "empty dump"
pg_restore --list "$WORK/src.dump" >/dev/null || fail dump "pg_restore --list failed"
bash "$HERE/table-checksums.sh" "$SRC" "$WORK/src-ck.json"

# 3–4 — encrypt, then decrypt the ciphertext and require identical bytes
printf '%s' "$PASS" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
  --symmetric --cipher-algo AES256 --compress-algo none --output "$WORK/src.dump.gpg" "$WORK/src.dump" 2>/dev/null \
  || fail encrypt "gpg encrypt failed"
printf '%s' "$PASS" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
  --decrypt --output "$WORK/back.dump" "$WORK/src.dump.gpg" 2>/dev/null || fail decrypt "gpg decrypt failed"
cmp -s "$WORK/src.dump" "$WORK/back.dump" || fail decrypt "decrypted bytes differ from the dump"
t1=$(ms)

# 5 — restore the decrypted bytes into a fresh database
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$DST" "$WORK/back.dump" \
  >"$WORK/restore.log" 2>&1 || fail restore "pg_restore exited non-zero (first error aborts): $(grep -m1 -E 'error|ERROR' "$WORK/restore.log" | cut -c1-200)"
t2=$(ms)

# 6 — compare every table: row count and content checksum
bash "$HERE/table-checksums.sh" "$DST" "$WORK/dst-ck.json"
python3 - "$WORK/src-ck.json" "$WORK/dst-ck.json" <<'PY' || fail compare "source and restored databases differ"
import json, sys
a, b = (json.load(open(p)) for p in sys.argv[1:3])
if a["tables"].keys() != b["tables"].keys():
    sys.exit("table sets differ")
bad = [t for t in a["tables"] if a["tables"][t] != b["tables"][t] or a["checksums"][t] != b["checksums"][t]]
if bad:
    sys.exit(f"{len(bad)} table(s) differ")
PY

# 7 — negative controls: must FAIL
if printf '%s' "not-the-key" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
     --decrypt --output "$WORK/neg1.dump" "$WORK/src.dump.gpg" 2>/dev/null; then
  fail negative "a wrong passphrase decrypted the backup"
fi
cp "$WORK/src.dump.gpg" "$WORK/tampered.gpg"
python3 - "$WORK/tampered.gpg" <<'PY'
import sys
p = sys.argv[1]; b = bytearray(open(p, "rb").read()); i = len(b) // 2; b[i] ^= 0xFF; open(p, "wb").write(bytes(b))
PY
if printf '%s' "$PASS" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
     --decrypt --output "$WORK/neg2.dump" "$WORK/tampered.gpg" 2>/dev/null \
   && cmp -s "$WORK/src.dump" "$WORK/neg2.dump"; then
  fail negative "a tampered ciphertext decrypted to the original dump"
fi

ROWS=$(python3 -c 'import json,sys; print(sum(int(v) for v in json.load(open(sys.argv[1]))["tables"].values()))' "$WORK/src-ck.json")
python3 - "$OUT/restore-test-manifest.json" "$TABLES" "$ROWS" "$t0" "$t1" "$t2" "$SERVICES" <<'PY'
import json, sys
out, tables, rows, t0, t1, t2, services = sys.argv[1:]
t0, t1, t2 = int(t0), int(t1), int(t2)
m = {
    "result": "PASS",
    "services_migrated": services.split(),
    "public_tables": int(tables),
    "public_rows_total": int(rows),
    "dump_encrypt_decrypt_seconds": round((t1 - t0) / 1000, 2),
    "restore_seconds": round((t2 - t1) / 1000, 2),
    "checks": ["dump nonempty + listable", "ciphertext decrypts byte-identical", "restore --exit-on-error --single-transaction",
               "per-table rows + content checksums identical", "wrong passphrase fails", "tampered ciphertext fails"],
    "not_proven": "not a production backup; not the scheduled db-backup.yml (owner secrets absent); restore_seconds is local, not production RTO",
}
json.dump(m, open(out, "w"), indent=2)
print(json.dumps({k: m[k] for k in ("result", "public_tables", "public_rows_total", "restore_seconds")}))
PY
echo "RESTORE-TEST PASS · manifest: $OUT/restore-test-manifest.json"
