/**
 * Core notification relay (CLM-0741 · wasla-core ADR 0026) — Market → WASLA CORE.
 *
 * Market asks; CORE decides and speaks. A row in
 * `delivery_core_notification_requests` is a request that one CORE identity be
 * told one CORE-templated fact (`order_confirmed` / `order_ready`). The relay
 * submits it as `market.notification.requested` v1 to CORE `POST /v1/events`.
 * CORE then checks the recipient (identity, verified channel link, active
 * preference), renders its own template, queues, sends, retries and logs.
 * Market holds no subject, body, address or channel credential.
 *
 * Guarantees (the same as the fulfillment relay, on purpose):
 *  - enqueue is idempotent on `request_id` (`ON CONFLICT DO NOTHING`): a
 *    repeated business step does not create a second request;
 *  - at-least-once to CORE with a stable `event_id` per row; CORE also
 *    de-duplicates on `wasla-market:<request_id>`, so a retried submit with a new
 *    event id would still produce one message;
 *  - one sender per row (`FOR UPDATE SKIP LOCKED`, one short transaction);
 *  - retry with exponential backoff on network / 5xx / 408 / 429;
 *  - dead letter on a 4xx contract refusal or `maxAttempts`; operator replay.
 *
 * What CORE answers with 202 is "accepted", not "delivered": a recipient who
 * is not eligible is refused and audited inside CORE, and delivery outcome is
 * CORE's notification log (`GET /v1/notifications`), not this table.
 *
 * Status: Active
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  CoreRequestError,
  marketNotificationRequested,
  type MarketNotificationRequestedV1,
} from "@wasla/core-client";

import type { CoreEventSubmitter, DrainReport } from "./relay.js";

export interface NotificationRequestInput extends MarketNotificationRequestedV1 {
  readonly entity_type: string;
  readonly entity_id: string;
  readonly correlation_id: string;
}

type Queryable = Pick<pg.Pool, "query"> | Pick<pg.PoolClient, "query">;

/**
 * Write a notification request into the outbox — inside the caller's
 * transaction when given a client, so the request commits with the business
 * fact that caused it. Validates against the contract first: a request CORE
 * would refuse is never stored. Returns `false` when `request_id` already exists.
 */
export async function enqueueCoreNotification(db: Queryable, input: NotificationRequestInput): Promise<boolean> {
  // Throws EnvelopeValidationError on anything CORE's edge would refuse.
  marketNotificationRequested(input, { type: input.entity_type, id: input.entity_id }, { correlation_id: input.correlation_id });
  const { rowCount } = await db.query(
    `INSERT INTO delivery_core_notification_requests
       (request_id, event_id, organization_id, recipient_identity_id, channel, template_key,
        data, requested_at, entity_type, entity_id, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
     ON CONFLICT (request_id) DO NOTHING`,
    [
      input.request_id,
      randomUUID(),
      input.organization_id,
      input.recipient_identity_id,
      input.channel,
      input.template_key,
      JSON.stringify(input.data),
      input.requested_at,
      input.entity_type,
      input.entity_id,
      input.correlation_id,
    ],
  );
  return (rowCount ?? 0) === 1;
}

export interface CoreNotificationRelayOptions {
  readonly maxAttempts?: number;
  readonly batchSize?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly log?: (line: Record<string, unknown>) => void;
}

interface ClaimedRow {
  request_id: string;
  event_id: string;
  organization_id: string;
  recipient_identity_id: string;
  channel: MarketNotificationRequestedV1["channel"];
  template_key: MarketNotificationRequestedV1["template_key"];
  data: Record<string, string | number | boolean>;
  requested_at: Date;
  entity_type: string;
  entity_id: string;
  correlation_id: string;
  attempts: number;
  created_at: Date;
}

export class CoreNotificationRelay {
  private readonly maxAttempts: number;
  private readonly batchSize: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly log: (line: Record<string, unknown>) => void;

  constructor(
    private readonly pool: pg.Pool,
    private readonly core: CoreEventSubmitter,
    options: CoreNotificationRelayOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 12;
    this.batchSize = options.batchSize ?? 25;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 300_000;
    this.log = options.log ?? ((line) => process.stdout.write(`${JSON.stringify(line)}\n`));
  }

  async drainOnce(): Promise<DrainReport> {
    let submitted = 0;
    let retried = 0;
    let deadLettered = 0;
    const seen: string[] = [];
    for (let i = 0; i < this.batchSize; i++) {
      const outcome = await this.processOne(seen);
      if (outcome === "empty") break;
      if (outcome === "submitted") submitted++;
      else if (outcome === "retried") retried++;
      else deadLettered++;
    }
    return { submitted, retried, deadLettered };
  }

  private async processOne(seen: string[]): Promise<"empty" | "submitted" | "retried" | "dead_lettered"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<ClaimedRow>(
        `SELECT request_id, event_id, organization_id, recipient_identity_id, channel, template_key,
                data, requested_at, entity_type, entity_id, correlation_id, attempts, created_at
           FROM delivery_core_notification_requests
          WHERE status = 'pending' AND next_attempt_at <= now()
            AND NOT (request_id = ANY($1::text[]))
          ORDER BY next_attempt_at, request_id
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
        [seen],
      );
      const row = rows[0];
      if (!row) {
        await client.query("COMMIT");
        return "empty";
      }
      seen.push(row.request_id);

      let outcome: "submitted" | "retried" | "dead_lettered";
      let error: string | null = null;
      try {
        const envelope = marketNotificationRequested(
          {
            request_id: row.request_id,
            organization_id: row.organization_id,
            recipient_identity_id: row.recipient_identity_id,
            channel: row.channel,
            template_key: row.template_key,
            data: row.data,
            requested_at: new Date(row.requested_at).toISOString(),
          },
          { type: row.entity_type, id: row.entity_id },
          { event_id: row.event_id, occurred_at: new Date(row.created_at).toISOString(), correlation_id: row.correlation_id },
        );
        await this.core.submitEvent(envelope, { correlationId: row.correlation_id });
        outcome = "submitted";
      } catch (e) {
        error = describe(e);
        const permanent =
          (e instanceof CoreRequestError && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408) ||
          (e instanceof Error && e.name === "EnvelopeValidationError");
        outcome = permanent || row.attempts + 1 >= this.maxAttempts ? "dead_lettered" : "retried";
      }

      if (outcome === "submitted") {
        await client.query(
          `UPDATE delivery_core_notification_requests
              SET status = 'submitted', submitted_at = now(), attempts = attempts + 1,
                  last_error = NULL, updated_at = now()
            WHERE request_id = $1`,
          [row.request_id],
        );
      } else if (outcome === "retried") {
        const delay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** row.attempts);
        await client.query(
          `UPDATE delivery_core_notification_requests
              SET attempts = attempts + 1, last_error = $2,
                  next_attempt_at = now() + ($3::int * interval '1 millisecond'), updated_at = now()
            WHERE request_id = $1`,
          [row.request_id, error, delay],
        );
      } else {
        await client.query(
          `UPDATE delivery_core_notification_requests
              SET status = 'dead_lettered', attempts = attempts + 1, last_error = $2, updated_at = now()
            WHERE request_id = $1`,
          [row.request_id, error],
        );
      }
      await client.query("COMMIT");
      // No recipient, address or data in the log: the request id and template
      // are enough to find the row, and the person is CORE's to name.
      this.log({
        msg: "core_notification_request",
        outcome,
        request_id: row.request_id,
        template_key: row.template_key,
        event_id: row.event_id,
        correlation_id: row.correlation_id,
        attempt: row.attempts + 1,
        ...(error ? { error } : {}),
      });
      return outcome;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async replayDeadLetters(requestIds?: readonly string[]): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE delivery_core_notification_requests
          SET status = 'pending', attempts = 0, next_attempt_at = now(), updated_at = now()
        WHERE status = 'dead_lettered' AND ($1::text[] IS NULL OR request_id = ANY($1::text[]))`,
      [requestIds && requestIds.length > 0 ? requestIds : null],
    );
    return rowCount ?? 0;
  }

  async stats(): Promise<{ readonly byStatus: Record<string, number>; readonly oldestPendingSeconds: number | null }> {
    const { rows } = await this.pool.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM delivery_core_notification_requests GROUP BY status`,
    );
    const oldest = await this.pool.query<{ age: number | null }>(
      `SELECT extract(epoch FROM now() - min(created_at))::int AS age
         FROM delivery_core_notification_requests WHERE status = 'pending'`,
    );
    return {
      byStatus: Object.fromEntries(rows.map((r) => [r.status, r.n])),
      oldestPendingSeconds: oldest.rows[0]?.age ?? null,
    };
  }
}

function describe(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return text.slice(0, 512);
}
