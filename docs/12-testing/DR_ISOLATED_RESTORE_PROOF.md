# DR isolated restore proof — backup → restore mechanism (TEST ENVIRONMENT)

> **Work item:** M6-18B · `CLM-0720` · RISK-0055 · **Last Updated:** 2026-12-06 · **Status:** Active
>
> **This is test-environment evidence, not production evidence.** The source database is a
> disposable `postgres:17` on the CI runner, built from the Market migrations on the tested
> commit and filled with synthetic rows. The passphrase is generated inside the job. No
> repository secret is read and no remote database is contacted. It proves that the
> **mechanism** works; it does not prove that a production backup exists (it does not — see
> [DB_BACKUP_SECRETS.md](../14-runbooks/DB_BACKUP_SECRETS.md) §0).

## What runs

Workflow `.github/workflows/dr-isolated-restore-proof.yml` (pull_request on the backup/DR paths,
weekly `15 5 * * 1`, manual dispatch with `seed_base_rows`). Permissions: `contents: read` only.

| Step | What | Why it is meaningful |
|---|---|---|
| 1 | Source `postgres:17` ← Market migrations (`customers`, `marketplace`, `search`, `delivery` via `pnpm db:migrate`; `partners` via the same `migrate-cli.ts` through `tsx`) + `contracts/schema.sql` of the 12 frozen services (ADR-076: their tables still exist physically in production) | the production table inventory, not a toy schema; the job refuses fewer than 100 public tables |
| 2 | `scripts/ops/dr-drill/seed-synthetic.mjs` — catalog-driven generator: FK order, CHECK lists/regex/length/bounds, hot tables ×10…×60; refuses any non-local host | realistic volume and valid constraint-respecting data, no PII |
| 3 | **real** `scripts/ops/db-backup/backup.sh` (unchanged path that `db-backup.yml` runs) with a throwaway `openssl rand -base64 48` key | exercises the production code path: snapshot dump, AES256 GPG, decrypt-back byte compare, verify-restore, encrypted integrity file |
| 4 | **real** `scripts/ops/dr-drill/restore-drill.sh` (the path `dr-restore-drill.yml` runs weekly on the stored artifact) into a **fresh** `postgres:17`: manifest → cipher → decrypt → restore → compare → **content** → **rto** | per-table row counts **and** content checksums equal; restore time measured from the start of the drill and gated at 1800 s |
| 5 | Independent cross-checks: `table-checksums.sh` (SQL) on the untouched source and on the restored DB vs the snapshot checksums inside the integrity file (three-way equal); `pg_dump --schema-only --schema=public` diff source vs restored = empty | the two checksum implementations agree; schema = migration state is identical |
| 6 | Four negative controls, each must fail closed at its stage: wrong passphrase → `decrypt`; tampered dump → `cipher`; tampered integrity file → `content` (sha256); one value changed after restore with row counts unchanged → `content` (checksum mismatch) | the checks can actually fail |

### Content checksum

Per table: `count(*)` and `sum(('x' || left(md5(row::text), 15))::bit(60)::bigint)` (order-independent),
computed under pinned settings (`scripts/ops/dr-drill/checksum-settings.txt`: `TimeZone=UTC`,
`DateStyle=ISO, MDY`, `IntervalStyle=postgres`, `extra_float_digits=3`, `bytea_output=hex`) so the
text form of every row is identical on source and target. At backup time the checksums are taken
inside the same exported snapshot as the dump (`snapshot-dump.mjs`), stored in
`wasla-db-<TS>.integrity.json.gpg` (encrypted, sha256 in the manifest). The drill requires them
when `DRILL_REQUIRE_CHECKSUMS=1` (set in both drills).

## Local pre-flight (sandbox, 2026-12-06)

Local PostgreSQL 18 cluster, same scripts, `SEED_BASE_ROWS=200`: 124/124 public tables, 98 seeded,
275,822 rows; manifest → cipher → decrypt → restore → compare (124/124 tables, 275,822/275,822 rows)
→ content PASS; three-way checksums equal; schema diff empty; all four negative controls failed
closed at the expected stage. Local timings are not evidence (the sandbox `date` cannot produce
milliseconds); CI timings below are the measured ones.

The 26 tables left empty all belong to frozen Core/Move components (`driver_*`, `matching_*`,
`negotiation_*`, `orders`/`order_*`, `referrals`, `reputation_*`, `subscription*`, `fraud_signals`,
`identity_sessions`, `billing_relay_consumed_events`) whose cross-table constraints the generator
does not satisfy; every Market table (`customer_*`, `delivery_*`, `marketplace_*`, `products`,
`product_*`, `store_*`, `search_*`, `partner_*`, `inventory_adjustments`) is seeded. They are still
restored and compared (0 = 0 rows, schema identical).

## CI evidence

Run [47604529991](https://github.com/uxxxug/wasla-market/actions/runs/47604529991) (PR #10, `pull_request`, success): 124 tables, **2,758,058 synthetic rows** (850.6 MiB);
`backup.sh` 45 s (dump 12.8 s, 132 MB); drill PASS at every stage incl. content (124/124 rows +
checksums) with **data restore RTO 21.4 s** against a 1800 s limit; three-way checksums equal; schema
diff empty; 4/4 negative controls failed closed. Details and raw JSON:
[ci-evidence/2026-12-06T120000Z-clm-0720-dr-isolated-restore-proof](ci-evidence/2026-12-06T120000Z-clm-0720-dr-isolated-restore-proof/README.md).
Again: **test environment, synthetic data — not production.**

## Not proven by this workflow

- That a production backup exists or restores (secrets are missing; owner action in the runbook).
- Production-size timing: current production row counts are not visible to agents. The last
  measured production-derived restore (replacement project, HA_CAPACITY_DR.md) had 120 public
  tables and 38 rows, so the synthetic volume is orders of magnitude larger than that; it is still
  not a measurement of today's production restore.
- `auth`, `storage`, `vault` schemas (Supabase platform; not reproducible in vanilla postgres).
- Service failover / repoint time (only data restore is measured).

## Docker-free variant for a local test database (CLM-0766 · 2026-12-13)

`scripts/ops/dr-drill/local-restore-test.sh` runs the same stages as this proof — real migrations, `seed-synthetic.mjs`, `pg_dump -Fc`, GPG AES256, byte-identical decrypt, `pg_restore --exit-on-error --single-transaction`, per-table rows and content checksums through `table-checksums.sh`, and two negative controls (wrong passphrase, tampered ciphertext) — against a throw-away **loopback** PostgreSQL instead of `docker run postgres:17`. It refuses any non-loopback host and drops its own databases. Usage and limits: [DB_BACKUP_SECRETS.md §5a](../14-runbooks/DB_BACKUP_SECRETS.md).

| Run (local PostgreSQL 18, no Docker) | Tables | Synthetic rows | Restore | Result |
|---|---|---|---|---|
| `RESTORE_TEST_SERVICES=marketplace`, `SEED_BASE_ROWS=500` | 13 | 87,000 | 5.25 s | PASS |
| `customers marketplace search delivery`, `SEED_BASE_ROWS=200` | 42 | 162,003 | 1.24 s | PASS |
| host `10.0.0.5` | — | — | — | refused, `stage=guard` |

Smaller than the 124-table proof above (only the services migrated through `db:migrate`; frozen services' `schema.sql` are not applied). It proves the mechanism where Docker is absent; it is not a production backup or a production RTO.
