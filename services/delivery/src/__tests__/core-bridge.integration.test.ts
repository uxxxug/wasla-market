/**
 * WASLA CORE bridge on real PostgreSQL (CLM-0704 · ADR-077).
 *
 * Measured here, not assumed:
 *  - a confirmation writes exactly one Core request in its own transaction,
 *    and placement writes NO courier task (frozen);
 *  - the relay submits `market.order.created` v1 with the row's stable event id,
 *    retries with backoff while CORE is unavailable, dead-letters a 4xx refusal,
 *    and an operator replay puts it back;
 *  - two relays racing never submit one row twice;
 *  - the inbox drops a redelivered event, rolls back a failed effect (so CORE's
 *    retry re-applies it), never regresses status on out-of-order events, and
 *    ignores an order reference that is not ours;
 *  - against a REAL Core (when WASLA_CORE_IT_* is set): CORE accepts the event
 *    and answers the redelivery as a duplicate.
 *
 * Local run:
 *   DATABASE_URL=postgres://…/delivery_it npx vitest run --config vitest.integration.config.ts src/__tests__/core-bridge.integration.test.ts
 */
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CoreClient,
  CoreRequestError,
  CoreUnavailableError,
  CoreWebhookReceiver,
  signBody,
  type CoreEventEnvelope,
} from "@wasla/core-client";

import { PG_ENABLED, resetData, setupPostgres } from "./pg-harness.js";
import { StoreOrderStore } from "../infrastructure/store-order-store.js";
import { CUSTOMER_REF, FakeCatalog, FakeReservationPort, FakeReservationStore, PRODUCT_A, STORE_SLUG } from "./store-order-fakes.js";
import { placeStoreOrder } from "../use-cases/place-store-order.js";
import { mirrorPayment } from "../use-cases/mirror-payment.js";
import { confirmStoreOrder } from "../use-cases/confirm-store-order.js";
import { CoreFulfillmentRelay, type CoreEventSubmitter } from "../core-bridge/relay.js";
import { PgCoreInbox } from "../core-bridge/inbox.js";
import { coreFulfillmentHandlers } from "../core-bridge/handlers.js";
import type { StoreOrder } from "../domain/model.js";

const ORG = "d79d9032-5669-4806-962b-d1d109b0f287";
const SECRET = "it-secret-0123456789abcdef0123456789abcdef";
const NOW = "2026-12-04T10:00:00.000Z";
const silent = () => undefined;

class RecordingSubmitter implements CoreEventSubmitter {
  readonly sent: CoreEventEnvelope[] = [];
  failWith: Error | null = null;
  async submitEvent(envelope: CoreEventEnvelope) {
    if (this.failWith) throw this.failWith;
    this.sent.push(envelope);
    return { accepted: true, event_id: envelope.event_id, first_delivery: true } as never;
  }
}

function coreEvent(type: string, payload: Record<string, unknown>, id = randomUUID()): string {
  return JSON.stringify({
    event_id: id,
    event_type: type,
    version: 1,
    producer: "wasla-core",
    occurred_at: NOW,
    correlation_id: `corr-${id}`,
    causation_id: null,
    entity_type: "fulfillment",
    entity_id: String(payload.fulfillment_id),
    payload,
  });
}

describe.skipIf(!PG_ENABLED)("WASLA CORE bridge — PostgreSQL", () => {
  let pool: Pool;
  let close: () => Promise<void>;
  let store: StoreOrderStore;

  beforeAll(async () => {
    const fixture = await setupPostgres();
    pool = fixture.pool;
    close = fixture.close;
    store = new StoreOrderStore(pool);
  });
  afterAll(async () => close());
  beforeEach(async () => resetData(pool));

  const deps = () => ({
    catalogPort: new FakeCatalog(),
    writePort: store,
    readPort: store,
    reservationPort: new FakeReservationPort(),
    reservationStore: new FakeReservationStore(),
    newUuid: () => randomUUID(),
    now: () => NOW,
    coreFulfillment: { organizationId: ORG, requestedService: "delivery" },
  });

  async function confirmedOrder(): Promise<StoreOrder> {
    const placed = await placeStoreOrder(
      deps(),
      { customer_ref: CUSTOMER_REF, store_slug: STORE_SLUG, items: [{ product_id: PRODUCT_A, quantity: 1 }], delivery_fee_minor_units: 500 },
      null,
    );
    if (placed.kind !== "applied") throw new Error("replay");
    const paid = await mirrorPayment(deps(), placed.order.publicId, { paymentState: "authorized", reasonCode: "AUTHORIZATION_SUCCEEDED", paymentRef: "pay_it_1" } as never, null);
    if (paid.kind !== "applied") throw new Error("replay");
    const confirmed = await confirmStoreOrder(deps(), placed.order.publicId, "trace-it-1");
    if (confirmed.kind !== "applied") throw new Error("replay");
    return confirmed.order;
  }

  it("placement writes no courier task; confirmation writes one Core request in its transaction", async () => {
    const order = await confirmedOrder();
    const tasks = await pool.query(`SELECT count(*)::int AS n FROM delivery_tasks`);
    expect(tasks.rows[0].n).toBe(0);
    const outbox = await pool.query(`SELECT event_type FROM delivery_outbox ORDER BY outbox_id`);
    expect(outbox.rows.map((r) => r.event_type)).not.toContain("delivery.task_created");
    const req = await pool.query(`SELECT * FROM delivery_core_fulfillment_requests WHERE order_id = $1`, [order.orderId]);
    expect(req.rows).toHaveLength(1);
    expect(req.rows[0]).toMatchObject({ status: "pending", organization_id: ORG, requested_service: "delivery", correlation_id: "trace-it-1", attempts: 0 });
  });

  it("relay submits market.order.created v1 with the stable event id and marks it submitted", async () => {
    const order = await confirmedOrder();
    const core = new RecordingSubmitter();
    const relay = new CoreFulfillmentRelay(pool, core, { log: silent });
    expect(await relay.drainOnce()).toEqual({ submitted: 1, retried: 0, deadLettered: 0 });
    expect(await relay.drainOnce()).toEqual({ submitted: 0, retried: 0, deadLettered: 0 });
    const row = (await pool.query(`SELECT * FROM delivery_core_fulfillment_requests`)).rows[0];
    expect(core.sent).toHaveLength(1);
    const env = core.sent[0]!;
    expect(env).toMatchObject({ event_type: "market.order.created", version: 1, producer: "wasla-market", event_id: row.event_id, correlation_id: "trace-it-1" });
    expect(env.payload).toEqual({ order_id: order.publicId, organization_id: ORG, requested_service: "delivery" });
    expect(row.status).toBe("submitted");
    expect(row.submitted_at).not.toBeNull();
  });

  it("CORE unavailable → retried with backoff, same event id on the next attempt", async () => {
    await confirmedOrder();
    const core = new RecordingSubmitter();
    core.failWith = new CoreUnavailableError("down", "c");
    const relay = new CoreFulfillmentRelay(pool, core, { log: silent, baseBackoffMs: 1 });
    expect(await relay.drainOnce()).toMatchObject({ retried: 1 });
    let row = (await pool.query(`SELECT * FROM delivery_core_fulfillment_requests`)).rows[0];
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(row.last_error).toContain("down");
    core.failWith = null;
    await new Promise((r) => setTimeout(r, 20));
    expect(await relay.drainOnce()).toMatchObject({ submitted: 1 });
    row = (await pool.query(`SELECT * FROM delivery_core_fulfillment_requests`)).rows[0];
    expect(core.sent[0]!.event_id).toBe(row.event_id);
    expect(row).toMatchObject({ status: "submitted", attempts: 2, last_error: null });
  });

  it("a 4xx refusal dead-letters at once; exhausted retries dead-letter; replay requeues", async () => {
    await confirmedOrder();
    await confirmedOrder();
    const core = new RecordingSubmitter();
    core.failWith = new CoreRequestError(422, "validation_failed", "bad", "c");
    const relay = new CoreFulfillmentRelay(pool, core, { log: silent, maxAttempts: 2, baseBackoffMs: 0 });
    expect(await relay.drainOnce()).toMatchObject({ deadLettered: 2 });
    const dead = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_fulfillment_requests WHERE status = 'dead_lettered'`);
    expect(dead.rows[0].n).toBe(2);
    expect(await relay.replayDeadLetters()).toBe(2);
    core.failWith = new CoreUnavailableError("down", "c");
    await relay.drainOnce(); // attempt 1 → retried
    await relay.drainOnce(); // attempt 2 → exhausted → dead letter
    const stats = await relay.stats();
    expect(stats.byStatus.dead_lettered).toBe(2);
  });

  it("two relays racing never submit the same row twice", async () => {
    for (let i = 0; i < 6; i++) await confirmedOrder();
    const core = new RecordingSubmitter();
    const a = new CoreFulfillmentRelay(pool, core, { log: silent });
    const b = new CoreFulfillmentRelay(pool, core, { log: silent });
    const [ra, rb] = await Promise.all([a.drainOnce(), b.drainOnce()]);
    expect(ra.submitted + rb.submitted).toBe(6);
    expect(new Set(core.sent.map((e) => e.event_id)).size).toBe(6);
  });

  describe("inbound core.fulfillment.* (signed webhook → inbox)", () => {
    const receiver = () => new CoreWebhookReceiver({ secret: SECRET, inbox: new PgCoreInbox(pool), handlers: coreFulfillmentHandlers });
    const send = (raw: string, sig = signBody(SECRET, raw)) => receiver().receive(raw, { "x-wasla-signature": sig });

    it("applies status forward, drops redelivery, never regresses, ignores foreign orders, rejects bad signatures", async () => {
      const order = await confirmedOrder();
      const fid = randomUUID();
      const base = { fulfillment_id: fid, organization_id: ORG, order_reference: order.publicId };

      const created = coreEvent("core.fulfillment.created", { ...base, requested_service: "delivery" });
      expect((await send(created)).outcome).toBe("processed");
      expect((await send(created)).outcome).toBe("duplicate");

      const completed = coreEvent("core.fulfillment.completed", { ...base, outcome: "completed", completed_at: NOW });
      expect((await send(completed)).outcome).toBe("processed");
      // late, out-of-order dispatched must not regress `completed`
      const late = coreEvent("core.fulfillment.dispatched", { ...base, job_reference: "job-opaque", dispatched_at: NOW });
      expect((await send(late)).outcome).toBe("processed");

      const row = (await pool.query(`SELECT * FROM delivery_core_fulfillment_requests WHERE order_id = $1`, [order.orderId])).rows[0];
      expect(row).toMatchObject({ status: "completed", core_fulfillment_id: fid, core_reason: "completed" });
      // the MOVE job reference is never stored by Market
      expect(JSON.stringify(row)).not.toContain("job-opaque");

      const foreign = coreEvent("core.fulfillment.created", { fulfillment_id: randomUUID(), organization_id: ORG, order_reference: "WS-9999999999", requested_service: "delivery" });
      expect((await send(foreign)).outcome).toBe("processed");

      expect((await send(created.replace("delivery", "x"), "sha256=00")).status).toBe(401);
      const inbox = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`);
      expect(inbox.rows[0].n).toBe(4);
    });

    it("a failing effect rolls the inbox row back, so CORE's redelivery re-applies it", async () => {
      const order = await confirmedOrder();
      const fid = randomUUID();
      const raw = coreEvent("core.fulfillment.cancelled", { fulfillment_id: fid, organization_id: ORG, order_reference: order.publicId, reason: "customer_cancelled", cancelled_at: NOW });
      const failing = new CoreWebhookReceiver({
        secret: SECRET,
        inbox: new PgCoreInbox(pool),
        handlers: { "core.fulfillment.cancelled.v1": async () => { throw new Error("consumer crashed after receipt"); } },
      });
      const first = await failing.receive(raw, { "x-wasla-signature": signBody(SECRET, raw) });
      expect(first).toMatchObject({ status: 500, outcome: "handler_failed" });
      expect((await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`)).rows[0].n).toBe(0);
      expect((await send(raw)).outcome).toBe("processed");
      const row = (await pool.query(`SELECT status, core_reason FROM delivery_core_fulfillment_requests WHERE order_id = $1`, [order.orderId])).rows[0];
      expect(row).toEqual({ status: "cancelled", core_reason: "customer_cancelled" });
    });
  });

  const IT_URL = process.env.WASLA_CORE_IT_URL;
  const IT_TOKEN = process.env.WASLA_CORE_IT_MARKET_TOKEN;
  const IT_ORG = process.env.WASLA_CORE_IT_ORG;
  describe.skipIf(!IT_URL || !IT_TOKEN || !IT_ORG)("against a REAL WASLA CORE", () => {
    it("CORE accepts market.order.created from the relay and answers a redelivery as duplicate", async () => {
      await pool.query(`TRUNCATE delivery_core_fulfillment_requests`);
      const client = new CoreClient({ baseUrl: IT_URL!, serviceToken: IT_TOKEN!, allowInsecureHttp: true });
      const order = await confirmedOrder();
      await pool.query(`UPDATE delivery_core_fulfillment_requests SET organization_id = $1`, [IT_ORG]);
      // a fresh public id per run so CORE's order_reference is new
      const sent: CoreEventEnvelope[] = [];
      const relay = new CoreFulfillmentRelay(pool, { submitEvent: async (e, ctx) => { sent.push(e); return client.submitEvent(e, ctx); } }, { log: silent });
      expect(await relay.drainOnce()).toMatchObject({ submitted: 1 });
      const again = await client.submitEvent(sent[0]!);
      expect(again).toMatchObject({ accepted: true, first_delivery: false });
      expect(sent[0]!.payload).toMatchObject({ order_id: order.publicId, organization_id: IT_ORG });
    });
  });
});
