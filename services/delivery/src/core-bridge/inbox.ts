/**
 * Core → Market inbox (CLM-0704 · ADR-077).
 *
 * `runOnce` records the event id in `delivery_core_inbox` and applies the effect
 * in ONE transaction: a redelivery (CORE is at-least-once) is a no-op, and an
 * effect that throws rolls the id back so CORE's next attempt re-applies it.
 *
 * Status: Active
 */
import type pg from "pg";
import type { InboxStore } from "@wasla/core-client";

export class PgCoreInbox implements InboxStore {
  constructor(private readonly pool: pg.Pool) {}

  async runOnce(
    entry: { event_id: string; event_type: string; correlation_id: string },
    effect: (tx: unknown) => Promise<void>,
  ): Promise<"processed" | "duplicate"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO delivery_core_inbox (event_id, event_type, correlation_id)
         VALUES ($1,$2,$3) ON CONFLICT (event_id) DO NOTHING`,
        [entry.event_id, entry.event_type, entry.correlation_id.slice(0, 128)],
      );
      if (inserted.rowCount === 0) {
        await client.query("ROLLBACK");
        return "duplicate";
      }
      await effect(client);
      await client.query("COMMIT");
      return "processed";
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
