/**
 * core.fulfillment.* handlers (CLM-0704 · ADR-077).
 *
 * CORE reports the field-execution outcome back by reference. Market stores
 * ONLY the CORE fulfillment id, its status and a closure reason/outcome on the request
 * row — never the MOVE job reference, a driver, a vehicle or a trip (those are
 * MOVE-owned and stay opaque behind CORE).
 *
 * Ordering: events may arrive out of order (redelivery, parallel workers). A
 * status only moves forward by rank, so a late `dispatched` never regresses a
 * `completed` row. `executed_after_cancellation` may follow `cancelled` — it is
 * the record that MOVE executed work CORE had already cancelled.
 *
 * An unknown `order_reference` is recorded in the inbox and has no effect: it
 * is not a Market order of this deployment, and retrying cannot make it one.
 *
 * Status: Active
 */
import type pg from "pg";
import type { CoreEventEnvelope, CoreEventHandler } from "@wasla/core-client";

const RANK: Readonly<Record<string, number>> = {
  pending: 0,
  submitted: 1,
  dead_lettered: 1,
  coordinating: 2,
  dispatched: 3,
  completed: 4,
  cancelled: 4,
  executed_after_cancellation: 5,
};

interface FulfillmentPayload {
  readonly fulfillment_id: string;
  readonly order_reference: string;
  readonly reason?: string;
  /** `core.fulfillment.completed` v1: `completed` | `failed`. */
  readonly outcome?: string;
}

function apply(status: keyof typeof RANK, reasonField: "reason" | "outcome" | null = null): CoreEventHandler {
  return async (event: CoreEventEnvelope, tx: unknown) => {
    const client = tx as pg.PoolClient;
    const p = event.payload as FulfillmentPayload;
    if (typeof p.order_reference !== "string" || typeof p.fulfillment_id !== "string") {
      throw new Error("fulfillment payload missing order_reference or fulfillment_id");
    }
    const allowedFrom = Object.entries(RANK)
      .filter(([, r]) => r < RANK[status]!)
      .map(([s]) => s);
    await client.query(
      `UPDATE delivery_core_fulfillment_requests r
          SET status = $2,
              core_fulfillment_id = COALESCE(r.core_fulfillment_id, $3::uuid),
              core_reason = CASE WHEN $4::text IS NULL THEN r.core_reason ELSE left($4::text, 256) END,
              last_core_event_id = $5::uuid,
              updated_at = now()
         FROM store_orders o
        WHERE o.order_id = r.order_id AND o.public_id = $1 AND r.status = ANY($6::text[])`,
      [p.order_reference, status, p.fulfillment_id, reasonField ? (p[reasonField] ?? null) : null, event.event_id, allowedFrom],
    );
  };
}

/** Handler table keyed `${event_type}.v${version}` for `CoreWebhookReceiver`. */
export const coreFulfillmentHandlers: Readonly<Record<string, CoreEventHandler>> = Object.freeze({
  "core.fulfillment.created.v1": apply("coordinating"),
  "core.fulfillment.dispatched.v1": apply("dispatched"),
  "core.fulfillment.completed.v1": apply("completed", "outcome"),
  "core.fulfillment.cancelled.v1": apply("cancelled", "reason"),
  "core.fulfillment.executed_after_cancellation.v1": apply("executed_after_cancellation"),
});
