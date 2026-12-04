/**
 * Builders for the only events Market may submit to Core, validated against
 * Core's published schemas (contracts/events/*.v1.schema.json in wasla-core).
 *
 * Market never submits core.* or move.* events (Core refuses them anyway), and
 * never addresses Move: a commercial order that needs field execution becomes
 * `market.order.created` v1, and Core decides whether and how to dispatch.
 *
 * Status: Active
 */
import { randomUUID } from "node:crypto";

export const MARKET_PRODUCER = "wasla-market";
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CoreEventEnvelope<P = object> {
  readonly event_id: string;
  readonly event_type: string;
  readonly version: number;
  readonly producer: string;
  readonly occurred_at: string;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly entity_type: string;
  readonly entity_id: string;
  readonly payload: P;
}

export class EnvelopeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeValidationError";
  }
}

function requireString(name: string, v: unknown): string {
  if (typeof v !== "string" || v.length === 0) throw new EnvelopeValidationError(`${name} must be a non-empty string`);
  return v;
}

function requireUuid(name: string, v: unknown): string {
  const s = requireString(name, v);
  if (!UUID_RE.test(s)) throw new EnvelopeValidationError(`${name} must be a uuid`);
  return s;
}

function iso(name: string, v: unknown): string {
  const s = requireString(name, v);
  if (Number.isNaN(Date.parse(s))) throw new EnvelopeValidationError(`${name} must be an ISO date-time`);
  return s;
}

export interface EnvelopeMeta {
  /** Stable id: the outbox row's event id, so a retry is the same event. */
  readonly event_id?: string;
  readonly occurred_at?: string;
  readonly correlation_id?: string;
  readonly causation_id?: string | null;
}

export interface MarketOrderCreatedV1 {
  readonly order_id: string;
  readonly organization_id: string;
  readonly requested_service: string;
  readonly payment_authorization_id?: string | null;
}

/**
 * The fulfillment request. `order_id` is Market's own order reference; Core
 * answers with core.fulfillment.* events that carry it back as
 * `order_reference`. No driver, vehicle or trip data ever flows to Market.
 */
export function marketOrderCreated(payload: MarketOrderCreatedV1, meta: EnvelopeMeta = {}): CoreEventEnvelope<MarketOrderCreatedV1> {
  requireString("order_id", payload.order_id);
  requireUuid("organization_id", payload.organization_id);
  requireString("requested_service", payload.requested_service);
  if (payload.payment_authorization_id != null) requireString("payment_authorization_id", payload.payment_authorization_id);
  return envelope("market.order.created", "order", payload.order_id, payload, meta);
}

export interface MarketReviewRatedV1 {
  readonly review_reference: string;
  readonly organization_id: string;
  readonly subject_type: "identity" | "organization";
  readonly subject_id: string;
  readonly rating: number;
  readonly rated_at: string;
}

/**
 * A rating signal only. The review text stays in Market (Market owns review
 * content); Core owns the derived reputation (ADR-076 §trust).
 */
export function marketReviewRated(payload: MarketReviewRatedV1, meta: EnvelopeMeta = {}): CoreEventEnvelope<MarketReviewRatedV1> {
  requireString("review_reference", payload.review_reference);
  requireUuid("organization_id", payload.organization_id);
  if (payload.subject_type !== "identity" && payload.subject_type !== "organization") {
    throw new EnvelopeValidationError("subject_type must be identity|organization");
  }
  requireUuid("subject_id", payload.subject_id);
  if (!Number.isInteger(payload.rating) || payload.rating < 1 || payload.rating > 5) {
    throw new EnvelopeValidationError("rating must be an integer 1..5");
  }
  iso("rated_at", payload.rated_at);
  return envelope("market.review.rated", "review", payload.review_reference, payload, meta);
}

function envelope<P>(eventType: string, entityType: string, entityId: string, payload: P, meta: EnvelopeMeta): CoreEventEnvelope<P> {
  const eventId = meta.event_id ?? randomUUID();
  requireUuid("event_id", eventId);
  return {
    event_id: eventId,
    event_type: eventType,
    version: 1,
    producer: MARKET_PRODUCER,
    occurred_at: meta.occurred_at ? iso("occurred_at", meta.occurred_at) : new Date().toISOString(),
    correlation_id: meta.correlation_id ?? eventId,
    causation_id: meta.causation_id ?? null,
    entity_type: entityType,
    entity_id: entityId,
    payload,
  };
}
