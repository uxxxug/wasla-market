# WASLA Migration Owner Inventory

**Last Updated:** 2026-09-18
**Related:** M2-05, ADR-005, ADR-024
**Machine-readable source:** [`infra/migrations/migration-owners.json`](../../infra/migrations/migration-owners.json)

## Overview

This inventory documents schema ownership and migration runner status for every WASLA service. It is the first step of M2-05 (unified migrations). The upgrade/repair drill and runner unification remain as next steps.

## Summary

- **13 services** with `contracts/schema.sql` — all have schema owners assigned
- **13 services** with `drizzle/meta/_journal.json` — all are "regulated" (منتظمة)
- **13 services** with `src/db/migrate.ts` (all services now have migration runners)
- **13 services** with `src/db/migrate-cli.ts` (all services have CLI entrypoints)
- **0 services** with migration runner MISSING

## Service Status

| Service | Schema Owner | Journal | Migrate Runner | Migrate CLI | Status |
|---|---|---|---|---|---|
| customers | @wasla/customers | 3 entries | yes | yes | RUNNER_PRESENT |
| delivery | @wasla/delivery | 9 entries | yes | yes | RUNNER_PRESENT |
| dispatch | @wasla/dispatch | 3 entries | yes | yes | RUNNER_PRESENT |
| drivers | @wasla/drivers | 3 entries | yes | yes | RUNNER_PRESENT |
| geography | @wasla/geography | 3 entries | yes | yes | RUNNER_PRESENT |
| identity | @wasla/identity | 3 entries | yes | yes | RUNNER_PRESENT |
| marketplace | @wasla/marketplace | 3 entries | yes | yes | RUNNER_PRESENT |
| matching | @wasla/matching | 3 entries | yes | yes | RUNNER_PRESENT |
| negotiations | @wasla/negotiations | 3 entries | yes | yes | RUNNER_PRESENT |
| orders | @wasla/orders | 3 entries | yes | yes | RUNNER_PRESENT |
| reputation | @wasla/reputation | 3 entries | yes | yes | RUNNER_PRESENT |
| search | @wasla/search | 3 entries | yes | yes | RUNNER_PRESENT |
| subscriptions | @wasla/subscriptions | 3 entries | yes | yes | RUNNER_PRESENT |

## Delivery: WASLA CORE bridge ledgers (CLM-0704 · CLM-0741)

| Migration | Table | Owner | Holds | Does not hold |
|---|---|---|---|---|
| `0007_core_fulfillment_bridge` | `delivery_core_fulfillment_requests`, `delivery_core_inbox` | @wasla/delivery | the fulfillment request outbox to CORE and CORE's status; the de-duplication inbox for `core.*` events | driver, vehicle or trip data (MOVE's, via CORE) |
| `0008_core_notification_requests` | `delivery_core_notification_requests` | @wasla/delivery | the notification request outbox to CORE (`market.notification.requested` v1): a CORE identity id, a template key, named facts, and relay state | a message subject or body, an address, or a channel credential — those are CORE's (wasla-core ADR 0026) |

Both are additive, with tested down migrations (`migration-upgrade-with-data.integration.test.ts`). The delivery outcome of a notification is CORE's notification log, not this table.

**Measured drift, not reconciled here (2026-12-10):** this inventory dates from 2026-09-18. Today 16 services have a Drizzle journal (`audit`, `billing` and `support` are missing from the table above), and the journal counts of most rows have changed since then. Only the `delivery` row is corrected in this change; the rest needs a separate inventory refresh with the guard.

## What is proven

- Every `services/*/contracts/schema.sql` has an assigned schema owner and migration owner
- Every service has a Drizzle journal (`drizzle/meta/_journal.json`) with 3 entries
- All 13 services now have `migrate.ts` and `migrate-cli.ts` — migration runners are unified
- The runner pattern follows the established design: `pool.query(readSchemaContract())` via `pg` directly

## What remains for M2-05

- **Upgrade/repair drill:** requires PostgreSQL test database to verify migration apply + rollback
- **Common entrypoint evaluation:** all services now follow the same pattern, but no shared runner exists yet
