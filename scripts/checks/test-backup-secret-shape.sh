#!/usr/bin/env bash
# test-backup-secret-shape.sh — CLM-0737: proves scripts/ops/db-backup/check-secret-shape.py
# accepts the documented shape, refuses each documented defect, and never prints a value.
# Synthetic values only; no network, no database.
#
#   bash scripts/checks/test-backup-secret-shape.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHK="$ROOT/scripts/ops/db-backup/check-secret-shape.py"
PW='s3cr3t-Pw-ZZq9'          # must never appear in output
PH='Ph-0123456789abcdefghijklmnopqrstuv'   # 34 chars, must never appear
ROLE='wasla_backup_reader'
REGION='aws-0-eu-central-1'
GOOD="postgresql://${ROLE}.ppixaauyqoykrogwdxtv:${PW}@${REGION}.pooler.supabase.com:5432/postgres?sslmode=require"
pass=0; fail=0
case_() { # case_ <name> <expected-rc> <expected-substring|-> <url> <passphrase>
  local name="$1" want="$2" needle="$3" out rc
  out="$(SUPABASE_DB_URL="$4" BACKUP_PASSPHRASE="$5" GITHUB_ACTIONS= python3 "$CHK" 2>&1)"; rc=$?
  local ok=1
  [[ "$rc" == "$want" ]] || ok=0
  [[ "$needle" == "-" || "$out" == *"$needle"* ]] || ok=0
  for leak in "$PW" "$PH" "$ROLE" "$REGION"; do [[ "$out" == *"$leak"* ]] && ok=0; done
  if (( ok )); then pass=$((pass+1)); echo "  ok   $name"; else fail=$((fail+1)); echo "  FAIL $name (rc=$rc want=$want)"; echo "$out" | sed 's/^/       /'; fi
}
echo "==> backup secret shape (CLM-0737)"
case_ "documented shape accepted"            0 "shape valid" "$GOOD" "$PH"
case_ "direct host accepted"                  0 "host class direct" "postgresql://postgres:${PW}@db.ppixaauyqoykrogwdxtv.supabase.co:5432/postgres?sslmode=require" "$PH"
case_ "both empty -> rc 2, both named"        2 "BACKUP_PASSPHRASE secret is missing" "" ""
case_ "transaction pooler 6543 refused"       1 "transaction pooler" "${GOOD/:5432/:6543}" "$PH"
case_ "other port refused"                    1 "port is 6000" "${GOOD/:5432/:6000}" "$PH"
case_ "retired ref refused"                   1 "retired production" "${GOOD/ppixaauyqoykrogwdxtv/snlpxywskyqrjattbpgn}" "$PH"
case_ "DR ref refused"                        1 "DR replacement" "${GOOD/ppixaauyqoykrogwdxtv/pvyuhjadrygqqdoczmnd}" "$PH"
case_ "unknown ref refused"                   1 "expected production" "${GOOD/ppixaauyqoykrogwdxtv/aaaaaaaaaaaaaaaaaaaa}" "$PH"
case_ "user without .ref refused"             1 "Supavisor form" "${GOOD/${ROLE}.ppixaauyqoykrogwdxtv/${ROLE}}" "$PH"
case_ "sslmode=disable refused"               1 "weakens TLS" "${GOOD/sslmode=require/sslmode=disable}" "$PH"
case_ "http scheme refused"                   1 "scheme" "${GOOD/postgresql:/https:}" "$PH"
case_ "no password refused"                   1 "no password" "postgresql://${ROLE}.ppixaauyqoykrogwdxtv@${REGION}.pooler.supabase.com:5432/postgres" "$PH"
case_ "no database name refused"              1 "no database name" "${GOOD/\/postgres?/?}" "$PH"
case_ "trailing newline in URL refused"       1 "whitespace" "$GOOD"$'\n' "$PH"
case_ "foreign host refused"                  1 "host is neither" "postgresql://u:${PW}@example.org:5432/postgres" "$PH"
case_ "short passphrase refused"              1 "shorter than 32" "$GOOD" "short-${PW}"
case_ "multi-line passphrase refused"         1 "more than one line" "$GOOD" "${PH}"$'\n'"${PH}"
case_ "several defects reported together"     1 "2 shape problem(s)" "${GOOD/:5432/:6543}" "x"
# rc and needle above; also prove the multi-defect case names every rule
out="$(SUPABASE_DB_URL="${GOOD/sslmode=require/sslmode=prefer}" BACKUP_PASSPHRASE=x python3 "$CHK" 2>&1)"
if [[ "$out" == *"weakens TLS"* && "$out" == *"shorter than 32"* ]]; then pass=$((pass+1)); echo "  ok   every defect named"; else fail=$((fail+1)); echo "  FAIL every defect named"; fi
echo "==> ${pass} passed, ${fail} failed"
(( fail == 0 ))
