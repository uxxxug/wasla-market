-- CLM-0765 (owner directive §5.2: tamper-evident audit trail for store reviews).
--  * customer_reviews.genesis_hash: SHA-256 over the review's identity and its
--    initial rating/body, computed by trigger at INSERT; identity columns and the
--    genesis are immutable afterwards, and rows are never deleted (retraction is
--    a status).
--  * customer_review_revisions.prev_hash / entry_hash: a per-review hash chain
--    (revision 2 links to the genesis), computed by trigger; the table is
--    append-only (UPDATE/DELETE refused by trigger for every role, including the
--    runtime role that holds DML grants).
--  * customer_review_audit_problems(): recomputes everything and returns one row
--    per broken link, gap, discontinuity or current-state mismatch (empty = intact).
-- Limits: the table owner (migrator) can still disable triggers or rewrite the
-- whole chain; detecting that needs an external anchor (not built here). TRUNCATE
-- is not a row event; the runtime role has no TRUNCATE grant (CLM-0779).
-- Backfill-safe: additive columns, backfilled from the existing rows in order.
-- @wasla-upgrade-proof: all-non-baseline

ALTER TABLE customer_reviews ADD COLUMN IF NOT EXISTS genesis_hash TEXT CHECK (genesis_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE customer_review_revisions ADD COLUMN IF NOT EXISTS prev_hash TEXT CHECK (prev_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
ALTER TABLE customer_review_revisions ADD COLUMN IF NOT EXISTS entry_hash TEXT CHECK (entry_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_review_ts(at TIMESTAMPTZ) RETURNS TEXT
    LANGUAGE sql STABLE STRICT
    AS $fn$ SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') $fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_review_genesis_digest(
    p_review_id UUID, p_store_id UUID, p_reviewer TEXT, p_order TEXT, p_submitted_at TIMESTAMPTZ,
    p_rating SMALLINT, p_body TEXT
) RETURNS TEXT
    LANGUAGE sql STABLE
    AS $fn$
    SELECT encode(sha256(convert_to(jsonb_build_array(
        'wasla.customer_review.genesis.v1', p_review_id, p_store_id, p_reviewer, p_order,
        customer_review_ts(p_submitted_at), p_rating, p_body)::text, 'UTF8')), 'hex')
    $fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_review_revision_digest(
    p_prev_hash TEXT, p_review_id UUID, p_revision INTEGER, p_action TEXT, p_actor_type TEXT,
    p_actor TEXT, p_reason TEXT, p_previous_rating SMALLINT, p_new_rating SMALLINT,
    p_previous_body TEXT, p_new_body TEXT, p_revised_at TIMESTAMPTZ
) RETURNS TEXT
    LANGUAGE sql STABLE
    AS $fn$
    SELECT encode(sha256(convert_to(jsonb_build_array(
        'wasla.customer_review.revision.v1', p_prev_hash, p_review_id, p_revision, p_action, p_actor_type,
        p_actor, p_reason, p_previous_rating, p_new_rating, p_previous_body, p_new_body,
        customer_review_ts(p_revised_at))::text, 'UTF8')), 'hex')
    $fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_reviews_seal() RETURNS TRIGGER
    LANGUAGE plpgsql
    AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'customer_reviews is never deleted (retraction is a status): %', OLD.review_id
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        -- The genesis digest is computed here, never accepted from the caller.
        NEW.genesis_hash := customer_review_genesis_digest(
            NEW.review_id, NEW.store_id, NEW.reviewer_public_id, NEW.order_public_id, NEW.submitted_at,
            NEW.rating, NEW.body);
        RETURN NEW;
    END IF;
    IF NEW.review_id IS DISTINCT FROM OLD.review_id
        OR NEW.store_id IS DISTINCT FROM OLD.store_id
        OR NEW.reviewer_public_id IS DISTINCT FROM OLD.reviewer_public_id
        OR NEW.order_public_id IS DISTINCT FROM OLD.order_public_id
        OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
        OR NEW.genesis_hash IS DISTINCT FROM OLD.genesis_hash THEN
        RAISE EXCEPTION 'customer_reviews identity and genesis are immutable: %', OLD.review_id
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_review_revisions_chain() RETURNS TRIGGER
    LANGUAGE plpgsql
    AS $fn$
DECLARE
    v_prev TEXT;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'customer_review_revisions is append-only (% refused)', TG_OP
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.revision = 2 THEN
        SELECT genesis_hash INTO v_prev FROM customer_reviews WHERE review_id = NEW.review_id;
    ELSE
        SELECT entry_hash INTO v_prev FROM customer_review_revisions
            WHERE review_id = NEW.review_id AND revision = NEW.revision - 1;
    END IF;
    IF v_prev IS NULL THEN
        RAISE EXCEPTION 'customer_review_revisions: no predecessor for review % revision %', NEW.review_id, NEW.revision
            USING ERRCODE = 'foreign_key_violation';
    END IF;
    -- Both hashes are computed here; whatever the caller sent is overwritten.
    NEW.prev_hash := v_prev;
    NEW.entry_hash := customer_review_revision_digest(
        v_prev, NEW.review_id, NEW.revision, NEW.action, NEW.actor_type, NEW.actor_public_id,
        NEW.admin_reason_code, NEW.previous_rating, NEW.new_rating, NEW.previous_body, NEW.new_body,
        NEW.revised_at);
    RETURN NEW;
END;
$fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION customer_review_audit_problems()
    RETURNS TABLE (review_id UUID, revision INTEGER, problem TEXT)
    LANGUAGE plpgsql STABLE
    AS $fn$
#variable_conflict use_column
DECLARE
    r RECORD;
    v RECORD;
    v_prev TEXT;
    v_next INTEGER;
    v_seen BOOLEAN;
    v_initial_rating SMALLINT;
    v_initial_body TEXT;
    v_last_action TEXT;
    v_last_rating SMALLINT;
    v_last_body TEXT;
BEGIN
    FOR r IN SELECT * FROM customer_reviews cr ORDER BY cr.review_id LOOP
        SELECT c.previous_rating, c.previous_body INTO v_initial_rating, v_initial_body
            FROM customer_review_revisions c WHERE c.review_id = r.review_id ORDER BY c.revision LIMIT 1;
        IF NOT FOUND THEN
            v_initial_rating := r.rating;
            v_initial_body := r.body;
        END IF;
        IF r.genesis_hash IS DISTINCT FROM customer_review_genesis_digest(
                r.review_id, r.store_id, r.reviewer_public_id, r.order_public_id, r.submitted_at,
                v_initial_rating, v_initial_body) THEN
            review_id := r.review_id; revision := 1; problem := 'genesis_hash'; RETURN NEXT;
        END IF;
        v_prev := r.genesis_hash;
        v_next := 2;
        v_seen := false;
        FOR v IN SELECT * FROM customer_review_revisions c WHERE c.review_id = r.review_id ORDER BY c.revision LOOP
            IF v.revision <> v_next THEN
                review_id := r.review_id; revision := v_next; problem := 'missing_revision'; RETURN NEXT;
            END IF;
            IF v.prev_hash IS DISTINCT FROM v_prev THEN
                review_id := r.review_id; revision := v.revision; problem := 'prev_hash'; RETURN NEXT;
            END IF;
            IF v.entry_hash IS DISTINCT FROM customer_review_revision_digest(
                    v.prev_hash, v.review_id, v.revision, v.action, v.actor_type, v.actor_public_id,
                    v.admin_reason_code, v.previous_rating, v.new_rating, v.previous_body, v.new_body,
                    v.revised_at) THEN
                review_id := r.review_id; revision := v.revision; problem := 'entry_hash'; RETURN NEXT;
            END IF;
            IF v_seen AND (v.previous_rating IS DISTINCT FROM v_last_rating
                    OR v.previous_body IS DISTINCT FROM v_last_body) THEN
                review_id := r.review_id; revision := v.revision; problem := 'discontinuity'; RETURN NEXT;
            END IF;
            v_prev := v.entry_hash;
            v_next := v.revision + 1;
            v_seen := true;
            v_last_action := v.action;
            v_last_rating := v.new_rating;
            v_last_body := v.new_body;
        END LOOP;
        IF r.revision <> v_next - 1 THEN
            review_id := r.review_id; revision := r.revision; problem := 'revision_count'; RETURN NEXT;
        END IF;
        IF (NOT v_seen AND r.status <> 'active')
            OR (v_seen AND v_last_action = 'retracted' AND r.status <> 'retracted')
            OR (v_seen AND v_last_action = 'amended' AND (r.status <> 'active'
                OR r.rating IS DISTINCT FROM v_last_rating OR r.body IS DISTINCT FROM v_last_body)) THEN
            review_id := r.review_id; revision := r.revision; problem := 'current_state'; RETURN NEXT;
        END IF;
    END LOOP;
END;
$fn$;
--> statement-breakpoint
DO $backfill$
DECLARE
    v RECORD;
    v_prev TEXT;
BEGIN
    UPDATE customer_reviews cr SET genesis_hash = customer_review_genesis_digest(
            cr.review_id, cr.store_id, cr.reviewer_public_id, cr.order_public_id, cr.submitted_at,
            COALESCE((SELECT c.previous_rating FROM customer_review_revisions c
                      WHERE c.review_id = cr.review_id ORDER BY c.revision LIMIT 1), cr.rating),
            CASE WHEN EXISTS (SELECT 1 FROM customer_review_revisions c WHERE c.review_id = cr.review_id)
                 THEN (SELECT c.previous_body FROM customer_review_revisions c
                       WHERE c.review_id = cr.review_id ORDER BY c.revision LIMIT 1)
                 ELSE cr.body END)
        WHERE cr.genesis_hash IS NULL;
    FOR v IN SELECT * FROM customer_review_revisions c WHERE c.entry_hash IS NULL ORDER BY c.review_id, c.revision LOOP
        IF v.revision = 2 THEN
            SELECT genesis_hash INTO v_prev FROM customer_reviews WHERE review_id = v.review_id;
        ELSE
            SELECT entry_hash INTO v_prev FROM customer_review_revisions
                WHERE review_id = v.review_id AND revision = v.revision - 1;
        END IF;
        IF v_prev IS NULL THEN
            RAISE EXCEPTION 'backfill: review % has a gap before revision %', v.review_id, v.revision;
        END IF;
        UPDATE customer_review_revisions SET prev_hash = v_prev,
            entry_hash = customer_review_revision_digest(v_prev, v.review_id, v.revision, v.action, v.actor_type,
                v.actor_public_id, v.admin_reason_code, v.previous_rating, v.new_rating, v.previous_body,
                v.new_body, v.revised_at)
            WHERE revision_id = v.revision_id;
    END LOOP;
END
$backfill$;
--> statement-breakpoint
ALTER TABLE customer_reviews ALTER COLUMN genesis_hash SET NOT NULL;
--> statement-breakpoint
ALTER TABLE customer_review_revisions ALTER COLUMN prev_hash SET NOT NULL;
--> statement-breakpoint
ALTER TABLE customer_review_revisions ALTER COLUMN entry_hash SET NOT NULL;
--> statement-breakpoint
-- One trigger per event: each catalog row then has its own name (deterministic parity order).
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_insert ON customer_reviews;
--> statement-breakpoint
CREATE TRIGGER trg_customer_reviews_seal_insert
    BEFORE INSERT ON customer_reviews
    FOR EACH ROW EXECUTE FUNCTION customer_reviews_seal();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_update ON customer_reviews;
--> statement-breakpoint
CREATE TRIGGER trg_customer_reviews_seal_update
    BEFORE UPDATE ON customer_reviews
    FOR EACH ROW EXECUTE FUNCTION customer_reviews_seal();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_reviews_seal_delete ON customer_reviews;
--> statement-breakpoint
CREATE TRIGGER trg_customer_reviews_seal_delete
    BEFORE DELETE ON customer_reviews
    FOR EACH ROW EXECUTE FUNCTION customer_reviews_seal();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_insert ON customer_review_revisions;
--> statement-breakpoint
CREATE TRIGGER trg_customer_review_revisions_chain_insert
    BEFORE INSERT ON customer_review_revisions
    FOR EACH ROW EXECUTE FUNCTION customer_review_revisions_chain();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_update ON customer_review_revisions;
--> statement-breakpoint
CREATE TRIGGER trg_customer_review_revisions_chain_update
    BEFORE UPDATE ON customer_review_revisions
    FOR EACH ROW EXECUTE FUNCTION customer_review_revisions_chain();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_customer_review_revisions_chain_delete ON customer_review_revisions;
--> statement-breakpoint
CREATE TRIGGER trg_customer_review_revisions_chain_delete
    BEFORE DELETE ON customer_review_revisions
    FOR EACH ROW EXECUTE FUNCTION customer_review_revisions_chain();
