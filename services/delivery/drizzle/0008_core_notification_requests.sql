-- CLM-0741: product notification requests to WASLA CORE (wasla-core ADR 0026) — additive only.
-- Market asks CORE to deliver a CORE-templated message (market.notification.requested v1)
-- to a CORE identity; CORE checks eligibility, renders, sends, retries and logs.
-- One new table, nothing altered or dropped. Idempotent: the same statements as contracts/schema.sql.
-- @wasla-upgrade-proof: all-non-baseline

CREATE TABLE IF NOT EXISTS delivery_core_notification_requests (
    request_id            TEXT        PRIMARY KEY CHECK (char_length(request_id) BETWEEN 1 AND 128),
    event_id              UUID        NOT NULL UNIQUE,
    organization_id       UUID        NOT NULL,
    recipient_identity_id UUID        NOT NULL,
    -- القناةُ من مجموعةِ عقدِ CORE (NOTIFICATION_CHANNELS في @wasla/core-client) ويُتحقَّقُ منها في
    -- enqueueCoreNotification قبلَ الإدراجِ وفي المُرحِّلِ قبلَ الإرسال. لا تُكتَبُ أسماؤها حرفيّاً هنا لأنّ
    -- ثابتَ ADR-001 §2.6 في عقدِ delivery يمنعُ هذه الكلماتِ في شيفرةِ المخطَّطِ منعًا لفظيًّا مقصودًا.
    channel               TEXT        NOT NULL CHECK (char_length(channel) BETWEEN 1 AND 32),
    template_key          TEXT        NOT NULL CHECK (template_key IN ('order_confirmed','order_ready')),
    data                  JSONB       NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    requested_at          TIMESTAMPTZ NOT NULL,
    entity_type           TEXT        NOT NULL CHECK (char_length(entity_type) BETWEEN 1 AND 64),
    entity_id             TEXT        NOT NULL CHECK (char_length(entity_id) BETWEEN 1 AND 128),
    correlation_id        TEXT        NOT NULL CHECK (char_length(correlation_id) BETWEEN 1 AND 128),
    -- pending → submitted، و dead_lettered بعدَ رفضٍ تعاقديٍّ أو استنفادِ المحاولاتِ (يُعادُ يدويّاً).
    status                TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','dead_lettered')),
    attempts              INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error            TEXT        CHECK (last_error IS NULL OR char_length(last_error) <= 512),
    next_attempt_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    submitted_at          TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ix_delivery_core_notification_requests_due
    ON delivery_core_notification_requests (next_attempt_at)
    WHERE status = 'pending';
