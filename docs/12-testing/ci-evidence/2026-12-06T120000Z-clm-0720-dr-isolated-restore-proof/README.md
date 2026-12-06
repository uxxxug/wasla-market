# CLM-0720 — DR isolated restore proof (TEST ENVIRONMENT, synthetic data)

> **Not production evidence.** Source = disposable `postgres:17` on a GitHub runner, Market
> migrations of the tested commit, synthetic rows; passphrase generated in the job. No secret
> read, no remote database contacted. Production backup status: none exists (secrets missing —
> [DB_BACKUP_SECRETS.md](../../../14-runbooks/DB_BACKUP_SECRETS.md) §0).

- **Run:** [47604529991](https://github.com/uxxxug/wasla-market/actions/runs/47604529991) · workflow `dr-isolated-restore-proof.yml` · event `pull_request` (PR #10) · merge commit `92ba8ef4` · conclusion **success** · 2026-12-06.
- **Artifact:** `dr-isolated-restore-proof-47604529991` (90 days); copied into `raw/` with `raw/SHA256SUMS`. `raw/proof-excerpt.log` = the result lines of the job log (verbatim, filtered).

## Measured

| Item | Value |
|---|---|
| Schema | 124 public base tables after migrations (5 Market services + 12 frozen `contracts/schema.sql`) |
| Synthetic source | 98/124 tables seeded by the generator, 104 non-empty (migration seed rows included) · **2,758,058 rows** · 850.6 MiB · seed 48 s |
| `backup.sh` (real) | dump 12.8 s · encrypt 1.5 s · backup-side verify-restore 30.7 s · total 45 s · dump 132,008,715 B · ciphertext 132,008,818 B · `restore_all_match: true` · `content_checksums_verified: true` |
| `restore-drill.sh` (real) into a fresh postgres:17 | manifest → cipher → decrypt → restore → compare **124/124 tables, 2,758,058/2,758,058 rows** → content **124/124 tables rows + checksums equal** → rto |
| Drill timings | download+integrity 0.1 s · decrypt 0.3 s · restore 15.0 s · compare 6.0 s · **data restore RTO 21.4 s** (limit 1800 s) |
| Cross-checks | SQL checksums (source, restored) = snapshot checksums in the encrypted integrity file: `three-way rows+checksums equal=True` · `pg_dump --schema-only --schema=public` diff source vs restored empty · schema sha256 `7b7cd0b6…02a8f` |
| Negative controls | wrong passphrase → `stage=decrypt` · tampered dump → `stage=cipher` · tampered integrity file → `stage=content` (sha256) · one value changed after restore (counts equal) → `stage=content` (checksum mismatch) — **4/4 failed closed** |

## What this does and does not prove

- Proves the backup → encrypted artifact → restore → integrity → timing **mechanism** works on the real Market schema at ~2.76 M rows, and that the checks can fail.
- Does **not** prove: that a production backup exists; production restore time; `auth`/`storage`/`vault`; service repoint/failover. The 26 tables the generator leaves empty are frozen Core/Move components (listed in `raw/seed-report.json`); they are restored and compared at 0 rows.
