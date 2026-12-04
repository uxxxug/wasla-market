-- CLM-0704 (ADR-077): Core fulfillment bridge — additive only.
-- A confirmed store order is handed to WASLA CORE (market.order.created v1); CORE
-- coordinates field execution with MOVE and answers with core.fulfillment.* events.
-- Two new tables, nothing altered or dropped. Idempotent: the same statements as contracts/schema.sql.
-- @wasla-upgrade-proof: all-non-baseline

CREATE TABLE IF NOT EXISTS delivery_core_fulfillment_requests (
    order_id            UUID        PRIMARY KEY REFERENCES store_orders (order_id),
    event_id            UUID        NOT NULL UNIQUE,
    organization_id     UUID        NOT NULL,
    requested_service   TEXT        NOT NULL CHECK (char_length(requested_service) BETWEEN 1 AND 64),
    correlation_id      TEXT        NOT NULL CHECK (char_length(correlation_id) BETWEEN 1 AND 128),
    -- pending → submitted → (coordinating|dispatched|completed|cancelled|executed_after_cancellation)
    -- و dead_lettered بعدَ استنفادِ المحاولاتِ — يُعادُ يدويّاً إلى pending (replay).
    status              TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN (
                                        'pending','submitted','dead_lettered','coordinating','dispatched',
                                        'completed','cancelled','executed_after_cancellation')),
    attempts            INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error          TEXT        CHECK (last_error IS NULL OR char_length(last_error) <= 512),
    next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    submitted_at        TIMESTAMPTZ,
    core_fulfillment_id UUID,
    core_reason         TEXT        CHECK (core_reason IS NULL OR char_length(core_reason) <= 256),
    last_core_event_id  UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_delivery_core_fulfillment_requests_due
    ON delivery_core_fulfillment_requests (next_attempt_at)
    WHERE status = 'pending';
--> statement-breakpoint
-- ─────────────────────────────────────────────────────────────────────
-- 16) delivery_core_inbox — صندوقُ واردِ أحداثِ Core (منعُ التكرارِ)
--     كلُّ حدثٍ `core.*` يُسجَّلُ بمعرِّفِهِ في معاملةِ أثرِهِ نفسِها: إعادةُ التسليمِ
--     (at-least-once) no-op، وفشلُ الأثرِ يُرجِعُ الصفَّ فيُعادُ التسليمُ.
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS delivery_core_inbox (
    event_id        UUID        PRIMARY KEY,
    event_type      TEXT        NOT NULL CHECK (char_length(event_type) BETWEEN 3 AND 128),
    correlation_id  TEXT        NOT NULL CHECK (char_length(correlation_id) BETWEEN 1 AND 128),
    received_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
