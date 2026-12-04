/**
 * Core fulfillment relay (CLM-0704 · ADR-077) — Market → WASLA CORE.
 *
 * Drains `delivery_core_fulfillment_requests` (the transactional outbox written
 * by the confirmation) and submits each row as `market.order.created` v1 to
 * CORE `POST /v1/events`. CORE coordinates field execution with WASLA MOVE;
 * Market never talks to MOVE.
 *
 * Guarantees:
 *  - at-least-once: a row is marked `submitted` only after CORE answered 202;
 *    the envelope `event_id` is the row's stable `event_id`, so a retry is the
 *    same event and CORE de-duplicates it (first_delivery=false).
 *  - one sender per row: `FOR UPDATE SKIP LOCKED`, one short transaction per row,
 *    so several relay replicas never submit the same row concurrently.
 *  - retry with exponential backoff on CORE unavailability (network, 5xx, 429);
 *  - dead letter: a 4xx refusal (contract error) or `maxAttempts` exhausted moves
 *    the row to `dead_lettered`; `replayDeadLetters()` puts it back to `pending`.
 *  - correlation: the request's `correlation_id` travels in the envelope and the
 *    `x-correlation-id` header.
 *
 * Status: Active
 */
import type pg from "pg";
import {
  CoreRequestError,
  marketOrderCreated,
  type CoreEventEnvelope,
  type EventAccepted,
} from "@wasla/core-client";

export interface CoreEventSubmitter {
  submitEvent(envelope: CoreEventEnvelope, ctx?: { correlationId?: string }): Promise<EventAccepted>;
}

export interface CoreFulfillmentRelayOptions {
  readonly maxAttempts?: number;
  readonly batchSize?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly log?: (line: Record<string, unknown>) => void;
}

export interface DrainReport {
  readonly submitted: number;
  readonly retried: number;
  readonly deadLettered: number;
}

interface ClaimedRow {
  order_id: string;
  public_id: string;
  event_id: string;
  organization_id: string;
  requested_service: string;
  correlation_id: string;
  attempts: number;
  created_at: Date;
}

export class CoreFulfillmentRelay {
  private readonly maxAttempts: number;
  private readonly batchSize: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly log: (line: Record<string, unknown>) => void;

  constructor(
    private readonly pool: pg.Pool,
    private readonly core: CoreEventSubmitter,
    options: CoreFulfillmentRelayOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 12;
    this.batchSize = options.batchSize ?? 25;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 300_000;
    this.log = options.log ?? ((line) => process.stdout.write(`${JSON.stringify(line)}\n`));
  }

  /** Submit every due pending row once. Safe to run concurrently. */
  async drainOnce(): Promise<DrainReport> {
    let submitted = 0;
    let retried = 0;
    let deadLettered = 0;
    // A row handled in this drain is not claimed again in the same drain, even
    // if its backoff already elapsed: one attempt per row per drain.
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
        `SELECT r.order_id, o.public_id, r.event_id, r.organization_id, r.requested_service,
                r.correlation_id, r.attempts, r.created_at
           FROM delivery_core_fulfillment_requests r
           JOIN store_orders o ON o.order_id = r.order_id
          WHERE r.status = 'pending' AND r.next_attempt_at <= now()
            AND NOT (r.order_id = ANY($1::uuid[]))
          ORDER BY r.next_attempt_at, r.order_id
          LIMIT 1
          FOR UPDATE OF r SKIP LOCKED`,
        [seen],
      );
      const row = rows[0];
      if (!row) {
        await client.query("COMMIT");
        return "empty";
      }
      seen.push(row.order_id);

      const envelope = marketOrderCreated(
        {
          // CORE's `order_reference` is Market's public order id (`WS-…`): stable,
          // already public, and never reissued (Phase 6 — no WSL-/WS- rewrite).
          order_id: row.public_id,
          organization_id: row.organization_id,
          requested_service: row.requested_service,
        },
        {
          event_id: row.event_id,
          occurred_at: new Date(row.created_at).toISOString(),
          correlation_id: row.correlation_id,
        },
      );

      let outcome: "submitted" | "retried" | "dead_lettered";
      let error: string | null = null;
      try {
        await this.core.submitEvent(envelope, { correlationId: row.correlation_id });
        outcome = "submitted";
      } catch (e) {
        error = describe(e);
        const permanent = e instanceof CoreRequestError && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408;
        outcome = permanent || row.attempts + 1 >= this.maxAttempts ? "dead_lettered" : "retried";
      }

      if (outcome === "submitted") {
        await client.query(
          `UPDATE delivery_core_fulfillment_requests
              SET status = 'submitted', submitted_at = now(), attempts = attempts + 1,
                  last_error = NULL, updated_at = now()
            WHERE order_id = $1`,
          [row.order_id],
        );
      } else if (outcome === "retried") {
        const delay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** row.attempts);
        await client.query(
          `UPDATE delivery_core_fulfillment_requests
              SET attempts = attempts + 1, last_error = $2,
                  next_attempt_at = now() + ($3::int * interval '1 millisecond'), updated_at = now()
            WHERE order_id = $1`,
          [row.order_id, error, delay],
        );
      } else {
        await client.query(
          `UPDATE delivery_core_fulfillment_requests
              SET status = 'dead_lettered', attempts = attempts + 1, last_error = $2, updated_at = now()
            WHERE order_id = $1`,
          [row.order_id, error],
        );
      }
      await client.query("COMMIT");
      this.log({
        msg: "core_fulfillment_request",
        outcome,
        order_reference: row.public_id,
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

  /** Operator replay: dead-lettered rows go back to `pending` (attempts reset). */
  async replayDeadLetters(orderIds?: readonly string[]): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE delivery_core_fulfillment_requests
          SET status = 'pending', attempts = 0, next_attempt_at = now(), updated_at = now()
        WHERE status = 'dead_lettered' AND ($1::uuid[] IS NULL OR order_id = ANY($1::uuid[]))`,
      [orderIds && orderIds.length > 0 ? orderIds : null],
    );
    return rowCount ?? 0;
  }

  /** Monitoring snapshot: backlog by status and the oldest due pending age. */
  async stats(): Promise<{ readonly byStatus: Record<string, number>; readonly oldestPendingSeconds: number | null }> {
    const { rows } = await this.pool.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM delivery_core_fulfillment_requests GROUP BY status`,
    );
    const oldest = await this.pool.query<{ age: number | null }>(
      `SELECT extract(epoch FROM now() - min(created_at))::int AS age
         FROM delivery_core_fulfillment_requests WHERE status = 'pending'`,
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
