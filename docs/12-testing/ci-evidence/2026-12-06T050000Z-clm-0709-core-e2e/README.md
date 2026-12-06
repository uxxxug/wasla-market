# CLM-0709 · M8-04 — `core-e2e`: MARKET against a real WASLA CORE in CI

**Date:** 2026-12-06 · **Branch:** `feat/clm-0709-core-e2e` · **Base:** `main@d2cef253`
**Environment:** CI/test only. No production change, no secret read or set, no deploy. Every credential used is minted inside the job by CORE's own bootstrap commands and dies with the runner.

## 1. What was wrong

- `docs/12-testing/CROSS_SYSTEM_E2E.md` and `docs/02-architecture/CORE_INTEGRATION.md` §7 said that CORE is a private repository, so the real-CORE suites could not run in CI. That was measured to be false: `github.com/uxxxug/wasla-core` is **public**, so it can be checked out with no secret.
- Because of that, `core.integration.test.ts` (13 tests) and `core-cross-system.integration.test.ts` (6 tests) only ever skipped in CI. A skip counts as a pass, so nothing measured them.

## 2. What was added

- A new `core-e2e` job in `.github/workflows/ci.yml`:
  - Checks out `uxxxug/wasla-core` at the pinned `WASLA_CORE_SHA=be5c8e0ebf3872e51779cea7b45ac6e8194d7377` and asserts `HEAD` equals that SHA before building.
  - Uses a `postgres:17` service.
  - Runs `npm ci && npm run build` in CORE, `pnpm install --frozen-lockfile` in MARKET, then `scripts/ci/core-e2e/up.sh`, then both suites.
  - Always prints and uploads the CORE and relay logs.
- `scripts/ci/core-e2e/up.sh`:
  - Refuses a non-loopback database.
  - Drops and recreates `core_e2e`, `market_delivery_it` and `market_delivery_e2e`.
  - Runs CORE's migrations with CORE's runner.
  - Creates an organization and three credentials with CORE's own bootstrap (`wasla-market` and `wasla-move` with role `service`, and an operator with `platform_admin`).
  - Generates a local CA and a `127.0.0.1` certificate.
  - Starts CORE's API and relay with `NODE_ENV=production`.
  - Applies MARKET's delivery migrations.
  - Masks every token and secret before writing them to `$GITHUB_ENV`.
- New `WASLA_CORE_IT_REQUIRED=1` and `WASLA_CORE_E2E_REQUIRED=1` flags, registered in `env-registry.json`. With either flag set, an incomplete environment **fails** the file and names the missing variable. Outside `core-e2e` the files still skip, because those jobs have no CORE.

## 3. Measured locally (same script, CORE `be5c8e0`, PostgreSQL 18 on loopback)

- [`raw/local-run.txt`](raw/local-run.txt): `core.integration.test.ts` 13/13 passed and `core-cross-system.integration.test.ts` 6/6 passed.
- [`raw/required-flag-negative.txt`](raw/required-flag-negative.txt): removing `WASLA_CORE_IT_ORG` or `WASLA_CORE_E2E_MOVE_SECRET` makes the file fail with `refusing to skip`. It does not skip.
- CI run: recorded in the PR once measured.

## 4. Limits

- CORE is pinned. A newer CORE reaches this job only through a reviewed bump of `WASLA_CORE_SHA`.
- MOVE is a simulator that talks only to CORE. MARKET never addresses MOVE.
- `core-e2e` is not a required status in Ruleset `28847702` yet. Adding it is the coordinator's action once it has been measured green on `main`.
