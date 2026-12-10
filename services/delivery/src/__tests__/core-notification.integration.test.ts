/**
 * Market → CORE notification requests on real PostgreSQL (CLM-0741 · wasla-core ADR 0026).
 *
 * Measured here, not assumed:
 *  - enqueue validates against the contract before writing: a request CORE's
 *    edge would refuse (free-text template, non-uuid recipient, nested data)
 *    never reaches the outbox;
 *  - enqueue is idempotent on `request_id`, and commits or rolls back with the
 *    caller's transaction;
 *  - the relay submits `market.notification.requested` v1 with exactly the
 *    seven contract fields and the row's stable event id; retries with backoff
 *    while CORE is unavailable; dead-letters a 4xx refusal; replay requeues;
 *  - two relays racing never submit one row twice;
 *  - the relay log carries no recipient, address or data.
 *
 * Against a real CORE the same path is exercised end to end in
 * core-cross-system.integration.test.ts (CORE accepts, checks eligibility,
 * records one notification, and de-duplicates a repeat).
 */
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CoreRequestError, CoreUnavailableError, EnvelopeValidationError, type CoreEventEnvelope } from "@wasla/core-client";

import { PG_ENABLED, resetData, setupPostgres } from "./pg-harness.js";
import type { CoreEventSubmitter } from "../core-bridge/relay.js";
import { CoreNotificationRelay, enqueueCoreNotification, type NotificationRequestInput } from "../core-bridge/notification-relay.js";

const ORG = "d79d9032-5669-4806-962b-d1d109b0f287";
const RECIPIENT = "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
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

function request(overrides: Partial<NotificationRequestInput> = {}): NotificationRequestInput {
  const ref = overrides.entity_id ?? `WS-${Math.floor(Math.random() * 1e10).toString().padStart(10, "0")}`;
  return {
    request_id: `order_confirmed:${ref}`,
    organization_id: ORG,
    recipient_identity_id: RECIPIENT,
    channel: "telegram",
    template_key: "order_confirmed",
    data: { order_reference: ref, store_name: "Noura Coffee" },
    requested_at: "2026-12-10T09:00:00.000Z",
    entity_type: "commercial_order",
    entity_id: ref,
    correlation_id: `corr-${ref}`,
    ...overrides,
  };
}

describe.skipIf(!PG_ENABLED)("Market → CORE notification requests — PostgreSQL", () => {
  let pool: Pool;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const fixture = await setupPostgres();
    pool = fixture.pool;
    close = fixture.close;
  });
  afterAll(async () => close());
  beforeEach(async () => resetData(pool));

  const count = async (where = "TRUE") =>
    (await pool.query(`SELECT count(*)::int AS n FROM delivery_core_notification_requests WHERE ${where}`)).rows[0].n as number;

  it("refuses at enqueue what CORE's edge would refuse — nothing is stored", async () => {
    const bad: Partial<NotificationRequestInput>[] = [
      { template_key: "free_text" as never },
      { recipient_identity_id: "WS-0000000001" },
      { channel: "sms" as never },
      { data: { order_reference: "r", store_name: "s", nested: { a: 1 } as never } },
      { data: { store_name: "s" } },
    ];
    for (const patch of bad) {
      await expect(enqueueCoreNotification(pool, request(patch))).rejects.toBeInstanceOf(EnvelopeValidationError);
    }
    expect(await count()).toBe(0);
  });

  it("is idempotent on request_id and follows the caller's transaction", async () => {
    const r = request();
    expect(await enqueueCoreNotification(pool, r)).toBe(true);
    expect(await enqueueCoreNotification(pool, r)).toBe(false);
    expect(await count()).toBe(1);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      expect(await enqueueCoreNotification(client, request())).toBe(true);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(await count()).toBe(1);
  });

  it("submits exactly the contract fields with the stable event id and marks the row submitted", async () => {
    const r = request();
    await enqueueCoreNotification(pool, r);
    const core = new RecordingSubmitter();
    const relay = new CoreNotificationRelay(pool, core, { log: silent });
    expect(await relay.drainOnce()).toEqual({ submitted: 1, retried: 0, deadLettered: 0 });
    expect(await relay.drainOnce()).toEqual({ submitted: 0, retried: 0, deadLettered: 0 });
    const row = (await pool.query(`SELECT * FROM delivery_core_notification_requests`)).rows[0];
    const env = core.sent[0]!;
    expect(env).toMatchObject({
      event_type: "market.notification.requested",
      version: 1,
      producer: "wasla-market",
      event_id: row.event_id,
      correlation_id: r.correlation_id,
      entity_type: "commercial_order",
      entity_id: r.entity_id,
    });
    expect(env.payload).toEqual({
      request_id: r.request_id,
      organization_id: ORG,
      recipient_identity_id: RECIPIENT,
      channel: "telegram",
      template_key: "order_confirmed",
      data: r.data,
      requested_at: r.requested_at,
    });
    expect(row).toMatchObject({ status: "submitted", attempts: 1, last_error: null });
    expect(row.submitted_at).not.toBeNull();
  });

  it("CORE unavailable → retried with backoff and the same event id next time", async () => {
    await enqueueCoreNotification(pool, request());
    const core = new RecordingSubmitter();
    core.failWith = new CoreUnavailableError("down", "c");
    const relay = new CoreNotificationRelay(pool, core, { log: silent, baseBackoffMs: 1 });
    expect(await relay.drainOnce()).toMatchObject({ retried: 1 });
    let row = (await pool.query(`SELECT * FROM delivery_core_notification_requests`)).rows[0];
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(row.last_error).toContain("down");
    expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(Date.now() - 5_000);
    core.failWith = null;
    await new Promise((r) => setTimeout(r, 20));
    expect(await relay.drainOnce()).toMatchObject({ submitted: 1 });
    row = (await pool.query(`SELECT * FROM delivery_core_notification_requests`)).rows[0];
    expect(core.sent[0]!.event_id).toBe(row.event_id);
    expect(row).toMatchObject({ status: "submitted", attempts: 2, last_error: null });
  });

  it("a 4xx refusal dead-letters at once; exhausted retries dead-letter; replay requeues", async () => {
    await enqueueCoreNotification(pool, request());
    await enqueueCoreNotification(pool, request());
    const core = new RecordingSubmitter();
    core.failWith = new CoreRequestError(422, "validation_failed", "bad", "c");
    const relay = new CoreNotificationRelay(pool, core, { log: silent, maxAttempts: 2, baseBackoffMs: 0 });
    expect(await relay.drainOnce()).toMatchObject({ deadLettered: 2 });
    expect(await count("status = 'dead_lettered'")).toBe(2);
    expect(await relay.replayDeadLetters()).toBe(2);
    core.failWith = new CoreUnavailableError("down", "c");
    await relay.drainOnce(); // attempt 1 → retried
    await relay.drainOnce(); // attempt 2 → exhausted → dead letter
    expect((await relay.stats()).byStatus.dead_lettered).toBe(2);
  });

  it("a row written around enqueue with a channel outside CORE's set is never submitted — dead-lettered at once", async () => {
    // The table checks only the channel's length (ADR-001 §2.6 forbids the channel words in schema code),
    // so the set is enforced in code twice: at enqueue (above) and here, before anything leaves Market.
    await enqueueCoreNotification(pool, request());
    await pool.query(`UPDATE delivery_core_notification_requests SET channel = 'sms'`);
    const core = new RecordingSubmitter();
    const relay = new CoreNotificationRelay(pool, core, { log: silent, maxAttempts: 5, baseBackoffMs: 0 });
    expect(await relay.drainOnce()).toMatchObject({ deadLettered: 1 });
    expect(core.sent).toHaveLength(0);
    const row = (await pool.query(`SELECT status, attempts, last_error FROM delivery_core_notification_requests`)).rows[0];
    expect(row).toMatchObject({ status: "dead_lettered", attempts: 1 });
  });

  it("two relays racing never submit the same row twice", async () => {
    for (let i = 0; i < 6; i++) await enqueueCoreNotification(pool, request());
    const core = new RecordingSubmitter();
    const a = new CoreNotificationRelay(pool, core, { log: silent });
    const b = new CoreNotificationRelay(pool, core, { log: silent });
    const [ra, rb] = await Promise.all([a.drainOnce(), b.drainOnce()]);
    expect(ra.submitted + rb.submitted).toBe(6);
    expect(new Set(core.sent.map((e) => e.event_id)).size).toBe(6);
  });

  it("the relay log names the request, never the person or the facts", async () => {
    const r = request();
    await enqueueCoreNotification(pool, r);
    const lines: Record<string, unknown>[] = [];
    await new CoreNotificationRelay(pool, new RecordingSubmitter(), { log: (l) => lines.push(l) }).drainOnce();
    expect(lines).toHaveLength(1);
    const text = JSON.stringify(lines[0]);
    expect(text).toContain(r.request_id);
    expect(text).not.toContain(RECIPIENT);
    expect(text).not.toContain("Noura Coffee");
    expect(Object.keys(lines[0]!)).not.toEqual(expect.arrayContaining(["recipient_identity_id", "data", "channel"]));
  });
});
