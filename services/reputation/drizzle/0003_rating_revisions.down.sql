-- Rollback of 0003_rating_revisions. It refuses while any revision or any
-- compensating rating_retracted fact exists: dropping them would silently
-- un-retract ratings and erase their audit. Export and decide first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "reputation_rating_revisions")
     OR EXISTS (SELECT 1 FROM "reputation_facts" WHERE "fact_kind" = 'rating_retracted') THEN
    RAISE EXCEPTION 'rating revisions exist; refusing to roll back 0003_rating_revisions';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "reputation_rule_weights" DROP CONSTRAINT "reputation_rule_weights_fact_kind_check";
--> statement-breakpoint
ALTER TABLE "reputation_rule_weights" ADD CONSTRAINT "reputation_rule_weights_fact_kind_check" CHECK ("reputation_rule_weights"."fact_kind" IN ('order_completed','order_cancelled_by_customer','order_cancelled_by_driver','assignment_accepted','assignment_rejected','assignment_timed_out','rating_received','dispute_resolved'));
--> statement-breakpoint
ALTER TABLE "reputation_facts" DROP CONSTRAINT "reputation_facts_fact_kind_check";
--> statement-breakpoint
ALTER TABLE "reputation_facts" ADD CONSTRAINT "reputation_facts_fact_kind_check" CHECK ("reputation_facts"."fact_kind" IN ('order_completed','order_cancelled_by_customer','order_cancelled_by_driver','assignment_accepted','assignment_rejected','assignment_timed_out','rating_received','dispute_resolved'));
--> statement-breakpoint
ALTER TABLE "reputation_idempotency" DROP CONSTRAINT "reputation_idempotency_scope_check";
--> statement-breakpoint
DELETE FROM "reputation_idempotency" WHERE "scope" = 'revise_rating';
--> statement-breakpoint
ALTER TABLE "reputation_idempotency" ADD CONSTRAINT "reputation_idempotency_scope_check" CHECK ("reputation_idempotency"."scope" IN ('record_fact','submit_rating','recompute_score','tick'));
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP CONSTRAINT "ck_reputation_ratings_retraction_shape";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP CONSTRAINT "ck_reputation_ratings_revision_shape";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP CONSTRAINT "reputation_ratings_revision_check";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP CONSTRAINT "reputation_ratings_status_check";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP COLUMN "retracted_at";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP COLUMN "revised_at";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP COLUMN "revision";
--> statement-breakpoint
ALTER TABLE "reputation_ratings" DROP COLUMN "status";
--> statement-breakpoint
DROP TABLE "reputation_rating_revisions";
