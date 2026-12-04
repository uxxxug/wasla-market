/**
 * Outbox → Core. Implements @wasla/outbox's EventSinkPort so a service's
 * existing transactional outbox drains to POST /v1/events (at-least-once:
 * the row is marked published only after Core answers 202; a redelivery of the
 * same event_id is answered first_delivery=false and is harmless).
 *
 * Only mapped event types leave Market. An unmapped type throws, so the drain
 * records the failure instead of silently dropping it.
 *
 * Status: Active
 */
import type { CoreClient } from "./client.js";
import type { CoreEventEnvelope } from "./envelopes.js";

export interface OutboxRecordLike {
  readonly id: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly payload: unknown;
  readonly occurredAt: string;
  readonly traceId: string | null;
}

export type EnvelopeMapper = (record: OutboxRecordLike) => CoreEventEnvelope;

export class UnmappedOutboxEventError extends Error {
  constructor(eventType: string) {
    super(`no Core mapping for outbox event type ${eventType}`);
    this.name = "UnmappedOutboxEventError";
  }
}

export class CoreEventSink {
  constructor(
    private readonly core: CoreClient,
    private readonly mappers: Readonly<Record<string, EnvelopeMapper>>,
  ) {}

  async deliver(record: OutboxRecordLike): Promise<void> {
    const map = this.mappers[record.eventType];
    if (!map) throw new UnmappedOutboxEventError(record.eventType);
    const envelope = map(record);
    const accepted = await this.core.submitEvent(envelope, { correlationId: envelope.correlation_id });
    if (!accepted.accepted) throw new Error(`core did not accept event ${envelope.event_id}`);
  }
}
