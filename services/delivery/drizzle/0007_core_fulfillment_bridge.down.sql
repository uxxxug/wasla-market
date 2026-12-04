-- Rollback CLM-0704 (ADR-077): the previous release never reads these tables.
-- Rolling back discards the Core request ledger; export it first if any row is not terminal.
-- @wasla-upgrade-proof: all-non-baseline

DROP TABLE IF EXISTS delivery_core_inbox;
--> statement-breakpoint
DROP INDEX IF EXISTS ix_delivery_core_fulfillment_requests_due;
--> statement-breakpoint
DROP TABLE IF EXISTS delivery_core_fulfillment_requests;
