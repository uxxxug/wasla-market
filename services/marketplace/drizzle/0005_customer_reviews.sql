-- ADR-078 · CLM-0760 (owner directive 2026-12-12): customer reviews of stores with
-- amendment/retraction inside a configurable window, an administrative path after it,
-- an append-only audit, and a transactional outbox of rating signals to WASLA CORE.
-- Additive: three new tables, no existing column changes.
-- @wasla-upgrade-proof: all-non-baseline

CREATE TABLE IF NOT EXISTS customer_reviews (
    review_id                   UUID        PRIMARY KEY,
    store_id                    UUID        NOT NULL,
    reviewer_public_id          TEXT        NOT NULL CHECK (reviewer_public_id ~ '^WS-[0-9]{10}$'),
    rating                      SMALLINT    NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body                        TEXT        CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
    status                      TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retracted')),
    revision                    INTEGER     NOT NULL DEFAULT 1 CHECK (revision >= 1),
    core_subject_identity_id    UUID,
    submitted_at                TIMESTAMPTZ NOT NULL,
    revised_at                  TIMESTAMPTZ,
    retracted_at                TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_customer_reviews_store FOREIGN KEY (store_id) REFERENCES stores (store_id),
    CONSTRAINT ck_customer_reviews_revision_shape CHECK ((revision = 1) = (revised_at IS NULL)),
    CONSTRAINT ck_customer_reviews_retraction_shape CHECK ((status = 'retracted') = (retracted_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_reviews_active_reviewer
    ON customer_reviews (store_id, reviewer_public_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_customer_reviews_store_submitted
    ON customer_reviews (store_id, submitted_at DESC, review_id DESC);

CREATE TABLE IF NOT EXISTS customer_review_revisions (
    revision_id                 UUID        PRIMARY KEY,
    review_id                   UUID        NOT NULL,
    revision                    INTEGER     NOT NULL CHECK (revision >= 2),
    action                      TEXT        NOT NULL CHECK (action IN ('amended', 'retracted')),
    actor_type                  TEXT        NOT NULL CHECK (actor_type IN ('reviewer', 'admin')),
    actor_public_id             TEXT        NOT NULL CHECK (actor_public_id ~ '^WS-[0-9]{10}$'),
    admin_reason_code           TEXT        CHECK (admin_reason_code IN ('reviewer_request_after_window', 'policy_violation', 'abusive_content', 'data_correction')),
    previous_rating             SMALLINT    NOT NULL CHECK (previous_rating BETWEEN 1 AND 5),
    new_rating                  SMALLINT    CHECK (new_rating BETWEEN 1 AND 5),
    previous_body               TEXT,
    new_body                    TEXT,
    revised_at                  TIMESTAMPTZ NOT NULL,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_customer_review_revisions_review FOREIGN KEY (review_id) REFERENCES customer_reviews (review_id),
    CONSTRAINT ck_customer_review_revisions_admin_reason
        CHECK ((actor_type = 'admin') = (admin_reason_code IS NOT NULL)),
    CONSTRAINT ck_customer_review_revisions_action_shape
        CHECK ((action = 'amended' AND new_rating IS NOT NULL) OR (action = 'retracted' AND new_rating IS NULL AND new_body IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_review_revisions_sequence
    ON customer_review_revisions (review_id, revision);

CREATE TABLE IF NOT EXISTS customer_review_core_signals (
    signal_sequence             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id                    UUID        NOT NULL,
    review_id                   UUID        NOT NULL,
    event_type                  TEXT        NOT NULL CHECK (event_type IN ('market.review.rated', 'market.review.retracted')),
    review_reference            TEXT        NOT NULL,
    organization_id             UUID        NOT NULL,
    payload                     JSONB       NOT NULL,
    occurred_at                 TIMESTAMPTZ NOT NULL,
    status                      TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'dead_lettered')),
    attempts                    INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    submitted_at                TIMESTAMPTZ,
    last_error                  TEXT,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT fk_customer_review_core_signals_review FOREIGN KEY (review_id) REFERENCES customer_reviews (review_id),
    CONSTRAINT ck_customer_review_core_signals_submitted CHECK ((status = 'submitted') = (submitted_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_review_core_signals_event ON customer_review_core_signals (event_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_review_core_signals_kind_reference
    ON customer_review_core_signals (event_type, review_reference);
CREATE INDEX IF NOT EXISTS ix_customer_review_core_signals_due
    ON customer_review_core_signals (next_attempt_at, signal_sequence) WHERE status = 'pending';

