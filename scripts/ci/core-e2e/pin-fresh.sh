#!/usr/bin/env bash
# scripts/ci/core-e2e/pin-fresh.sh — the pinned CORE is CORE's current contract.
#
# core-e2e runs MARKET against a pinned CORE SHA (reproducible, reviewed bumps).
# A pin alone lets the job go green against a CORE that no longer exists: on
# 2026-12-10 the pin was be5c8e0 while CORE main was d663a90, two merges later,
# with a new identity read and a new notification contract that MARKET was never
# tested against. This guard closes that gap. It fails when:
#
#   1. the pin is not an ancestor of CORE's default branch (a rewritten or
#      foreign SHA), or
#   2. CORE's default branch changed its *contract surface* after the pin:
#      contracts/ (OpenAPI + event schemas), db/ (migrations), and every HTTP
#      router and the event edge under src/.
#
# Internal CORE changes outside that surface do not fail MARKET. The fix for a
# failure is always the same and is printed: run core-e2e against the new CORE
# head, then bump WASLA_CORE_SHA in .github/workflows/ci.yml.
#
# Required: CORE_DIR (a checkout with full history of CORE's default branch),
#           WASLA_CORE_SHA.
set -euo pipefail
: "${CORE_DIR:?CORE_DIR is required}"
: "${WASLA_CORE_SHA:?WASLA_CORE_SHA is required}"
cd "$CORE_DIR"
default_ref="${CORE_DEFAULT_REF:-origin/main}"
git rev-parse --verify --quiet "$default_ref" >/dev/null || git fetch --quiet origin main:refs/remotes/origin/main
head="$(git rev-parse "$default_ref")"
echo "core-pin: pinned ${WASLA_CORE_SHA:0:8} · CORE ${default_ref} ${head:0:8}"
if ! git merge-base --is-ancestor "$WASLA_CORE_SHA" "$head"; then
  echo "::error::core-pin: WASLA_CORE_SHA ${WASLA_CORE_SHA:0:8} is not on CORE ${default_ref}" >&2
  exit 1
fi
surface=(contracts db src/modules/*/http.ts src/platform/http src/platform/eventing src/app.ts)
changed="$(git diff --name-only "$WASLA_CORE_SHA" "$head" -- "${surface[@]}")"
if [ -n "$changed" ]; then
  echo "::error::core-pin: CORE's contract surface changed after the pin — core-e2e would test a CORE that is no longer current." >&2
  printf '  %s\n' $changed >&2
  echo "Fix: run core-e2e against CORE ${head:0:12}, then set WASLA_CORE_SHA: ${head} in .github/workflows/ci.yml." >&2
  exit 1
fi
behind="$(git rev-list --count "$WASLA_CORE_SHA..$head")"
echo "core-pin: fresh — ${behind} later CORE commit(s), none on the contract surface"
