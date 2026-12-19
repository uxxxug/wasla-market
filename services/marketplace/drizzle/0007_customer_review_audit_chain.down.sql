-- Refuses to drop the audit chain while reviews exist: the hashes are the only
-- tamper evidence for those rows (CLM-0765). Export and verify them first.
DO $guard$
BEGIN
    IF EXISTS (SELECT 1 FROM customer_reviews) THEN
        RAISE EXCEPTION 'refusing to roll back 0007_customer_review_audit_chain: customer reviews exist (export and verify customer_review_audit_problems() first; CLM-0765)';
    END IF;
END
$guard$;
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_delete ON customer_review_revisions;
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_update ON customer_review_revisions;
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_insert ON customer_review_revisions;
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_delete ON customer_reviews;
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_update ON customer_reviews;
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_insert ON customer_reviews;
DROP FUNCTION IF EXISTS customer_review_audit_problems();
DROP FUNCTION IF EXISTS customer_review_revisions_chain();
DROP FUNCTION IF EXISTS customer_reviews_seal();
DROP FUNCTION IF EXISTS customer_review_revision_digest(TEXT, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, SMALLINT, SMALLINT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS customer_review_genesis_digest(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, SMALLINT, TEXT);
DROP FUNCTION IF EXISTS customer_review_ts(TIMESTAMPTZ);
ALTER TABLE customer_review_revisions DROP COLUMN IF EXISTS entry_hash;
ALTER TABLE customer_review_revisions DROP COLUMN IF EXISTS prev_hash;
ALTER TABLE customer_reviews DROP COLUMN IF EXISTS genesis_hash;
