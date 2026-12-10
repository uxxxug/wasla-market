-- Rollback CLM-0741: the previous release never reads this table.
-- Rolling back discards the notification request ledger; export it first if any row is pending.
-- @wasla-upgrade-proof: all-non-baseline

DROP INDEX IF EXISTS ix_delivery_core_notification_requests_due;
--> statement-breakpoint
DROP TABLE IF EXISTS delivery_core_notification_requests;
