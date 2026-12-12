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

export interface MarketReviewRetractedV1 {
  readonly review_reference: string;
  readonly organization_id: string;
  readonly reason: string;
  readonly retracted_at: string;
}

/**
 * Withdraws a rating Market reported earlier under the same `review_reference`
 * (wasla-core contracts/events/market.review.retracted.v1). Core marks the
 * signal retracted rather than deleting it, so the reason is required: a
 * withdrawal nobody can explain is a withdrawal nobody can review (ADR-078).
 */
export function marketReviewRetracted(
  payload: MarketReviewRetractedV1,
  meta: EnvelopeMeta = {},
): CoreEventEnvelope<MarketReviewRetractedV1> {
  requireString("review_reference", payload.review_reference);
  requireUuid("organization_id", payload.organization_id);
  if (typeof payload.reason !== "string" || payload.reason.trim().length === 0) {
    throw new EnvelopeValidationError("reason must be a non-empty string");
  }
  iso("retracted_at", payload.retracted_at);
  return envelope("market.review.retracted", "review", payload.review_reference, payload, meta);
}

export const NOTIFICATION_CHANNELS = ["telegram", "email", "phone"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export const NOTIFICATION_TEMPLATES = ["order_confirmed", "order_ready"] as const;
export type NotificationTemplateKey = (typeof NOTIFICATION_TEMPLATES)[number];

export interface MarketNotificationRequestedV1 {
  readonly request_id: string;
  readonly organization_id: string;
  readonly recipient_identity_id: string;
  readonly channel: NotificationChannel;
  readonly template_key: NotificationTemplateKey;
  readonly data: Readonly<Record<string, string | number | boolean>>;
  readonly requested_at: string;
}

const DATA_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * Ask CORE to deliver one CORE-templated message to one CORE identity
 * (wasla-core ADR 0026, contracts/events/market.notification.requested.v1).
 *
 * Market sends a template key and named facts, never a subject, body or
 * address: the words a person reads are CORE's. The rules below mirror CORE's
 * edge normaliser, so a request CORE would refuse fails here, before it is
 * written to the outbox. `request_id` is Market's idempotency key; CORE
 * de-duplicates on `wasla-market:<request_id>`.
 */
export function marketNotificationRequested(
  payload: MarketNotificationRequestedV1,
  entity: { readonly type: string; readonly id: string },
  meta: EnvelopeMeta = {},
): CoreEventEnvelope<MarketNotificationRequestedV1> {
  const requestId = requireString("request_id", payload.request_id);
  if (requestId.length > 128) throw new EnvelopeValidationError("request_id must be at most 128 characters");
  requireUuid("organization_id", payload.organization_id);
  requireUuid("recipient_identity_id", payload.recipient_identity_id);
  if (!(NOTIFICATION_CHANNELS as readonly string[]).includes(payload.channel)) {
    throw new EnvelopeValidationError(`channel must be one of ${NOTIFICATION_CHANNELS.join(", ")}`);
  }
  if (!(NOTIFICATION_TEMPLATES as readonly string[]).includes(payload.template_key)) {
    throw new EnvelopeValidationError(`template_key must be one of ${NOTIFICATION_TEMPLATES.join(", ")}`);
  }
  const data = payload.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new EnvelopeValidationError("data must be an object of scalar facts");
  }
  for (const [key, value] of Object.entries(data)) {
    if (!DATA_KEY_RE.test(key)) throw new EnvelopeValidationError("data keys must be lower-case identifiers");
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new EnvelopeValidationError("data values must be strings, numbers or booleans");
    }
    if (typeof value === "string" && value.length > 500) throw new EnvelopeValidationError("data string values are too long");
  }
  const reference = typeof data.order_reference === "string" ? data.order_reference.trim() : "";
  if (reference === "") throw new EnvelopeValidationError("data.order_reference is required by every template");
  if (payload.template_key === "order_confirmed") {
    const store = typeof data.store_name === "string" ? data.store_name.trim() : "";
    if (store === "") throw new EnvelopeValidationError("data.store_name is required by order_confirmed");
  }
  iso("requested_at", payload.requested_at);
  requireString("entity.type", entity.type);
  requireString("entity.id", entity.id);
  const exact: MarketNotificationRequestedV1 = {
    request_id: payload.request_id,
    organization_id: payload.organization_id,
    recipient_identity_id: payload.recipient_identity_id,
    channel: payload.channel,
    template_key: payload.template_key,
    data: { ...data },
    requested_at: payload.requested_at,
  };
  return envelope("market.notification.requested", entity.type, entity.id, exact, meta);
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
