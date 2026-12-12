-- Refuses to drop review data: a rollback after a customer has reviewed would erase
-- Market-owned content and the audit trail, and leave CORE holding signals whose
-- source no longer exists. Empty tables are dropped; otherwise the operator must
-- export and decide (ADR-078).
DO $guard$
BEGIN
    IF EXISTS (SELECT 1 FROM customer_reviews) THEN
        RAISE EXCEPTION 'refusing to roll back 0005_customer_reviews: customer reviews exist (export them first; ADR-078)';
    END IF;
END
$guard$;
DROP TABLE IF EXISTS customer_review_core_signals;
DROP TABLE IF EXISTS customer_review_revisions;
DROP TABLE IF EXISTS customer_reviews;
