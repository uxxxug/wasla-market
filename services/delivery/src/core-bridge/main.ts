/**
 * WASLA CORE bridge process (CLM-0704 · ADR-077) — `pnpm --filter @wasla/delivery-service core-bridge`.
 *
 * One process, two directions, one database (Market's delivery DB only):
 *  - outbound: drains `delivery_core_fulfillment_requests` to CORE `POST /v1/events`
 *    (`market.order.created` v1) every WASLA_CORE_RELAY_INTERVAL_MS, and in the same
 *    tick `delivery_core_notification_requests` (`market.notification.requested` v1,
 *    CLM-0741 · wasla-core ADR 0026);
 *  - inbound: `POST /core/events` receives CORE's signed `core.fulfillment.*`
 *    webhooks (HMAC-SHA256 over the raw body) into `delivery_core_inbox`.
 *  - `GET /health` (liveness), `GET /ready` (DB reachable), `GET /metrics-lite`
 *    (request backlog by status — the relay/DLQ monitor; the notification
 *    backlog is under `notifications`, additive to the original shape).
 *
 * Environment (no secret has a default; missing → refuse to start):
 *   DATABASE_URL, WASLA_CORE_URL, WASLA_CORE_SERVICE_TOKEN, WASLA_CORE_WEBHOOK_SECRET,
 *   CORE_BRIDGE_PORT (default 8095), WASLA_CORE_RELAY_INTERVAL_MS (default 2000).
 *
 * Status: Active
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import pg from "pg";
import { readIntEnv, readPortEnv } from "@wasla/config";
import { guardPgPool, withPgPoolDefaults } from "@wasla/resilience";
import { CoreWebhookReceiver, coreClientFromEnv, coreWebhookSecretFromEnv } from "@wasla/core-client";

import { CoreFulfillmentRelay } from "./relay.js";
import { CoreNotificationRelay } from "./notification-relay.js";
import { PgCoreInbox } from "./inbox.js";
import { coreFulfillmentHandlers } from "./handlers.js";

export interface CoreBridgeHandle {
  readonly port: number;
  readonly relay: CoreFulfillmentRelay;
  readonly notifications: CoreNotificationRelay;
  close(): Promise<void>;
}

const MAX_BODY = 256 * 1024;

export async function startCoreBridge(env: NodeJS.ProcessEnv = process.env): Promise<CoreBridgeHandle> {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const core = coreClientFromEnv(env);
  const secret = coreWebhookSecretFromEnv(env);
  // TLS, connect/query timeouts and a circuit breaker like every production pool (RISK-0060).
  const pool = guardPgPool(new pg.Pool(withPgPoolDefaults({ connectionString, max: 4 }, env)), { name: "delivery-core-bridge" });
  const relay = new CoreFulfillmentRelay(pool, core);
  const notifications = new CoreNotificationRelay(pool, core);
  const receiver = new CoreWebhookReceiver({ secret, inbox: new PgCoreInbox(pool), handlers: coreFulfillmentHandlers });
  const log = (line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ svc: "delivery-core-bridge", ...line })}\n`);

  const server = createServer((req, res) => {
    void route(req, res).catch((e: unknown) => {
      log({ msg: "unhandled", error: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) send(res, 500, { error: "internal" });
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && url === "/health") return send(res, 200, { status: "ok" });
    if (req.method === "GET" && url === "/ready") {
      try {
        await pool.query("SELECT 1");
        return send(res, 200, { status: "ready" });
      } catch {
        return send(res, 503, { status: "database_unavailable" });
      }
    }
    if (req.method === "GET" && url === "/metrics-lite") return send(res, 200, { ...(await relay.stats()), notifications: await notifications.stats() });
    if (req.method === "POST" && url === "/core/events") {
      const raw = await readBody(req);
      if (raw === null) return send(res, 413, { error: "body_too_large" });
      const result = await receiver.receive(raw, req.headers as Record<string, string | string[] | undefined>);
      log({
        msg: "core_event_received",
        outcome: result.outcome,
        event_id: result.event_id,
        attempt: req.headers["x-wasla-delivery-attempt"],
        ...(result.detail ? { detail: result.detail } : {}),
      });
      return send(res, result.status, { outcome: result.outcome, event_id: result.event_id ?? null });
    }
    return send(res, 404, { error: "not_found" });
  }

  const port = readPortEnv(env, "CORE_BRIDGE_PORT", 8095);
  await new Promise<void>((resolve) => server.listen(port, "0.0.0.0", resolve));
  const boundPort = (server.address() as { port: number }).port;

  const interval = readIntEnv(env, "WASLA_CORE_RELAY_INTERVAL_MS", { min: 100, max: 600_000, fallback: 2000 });
  let stopped = false;
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (stopped || running) return;
    // Sequential on purpose: one pool of four, and neither queue may starve the
    // other — a failing fulfillment drain still lets notifications drain.
    running = relay
      .drainOnce()
      .then((r): void => {
        if (r.submitted + r.retried + r.deadLettered > 0) log({ msg: "relay_drain", ...r });
      })
      .catch((e: unknown): void => {
        log({ msg: "relay_drain_failed", error: e instanceof Error ? e.message : String(e) });
      })
      .then(() => notifications.drainOnce())
      .then((r): void => {
        if (r.submitted + r.retried + r.deadLettered > 0) log({ msg: "notification_relay_drain", ...r });
      })
      .catch((e: unknown): void => {
        log({ msg: "notification_relay_drain_failed", error: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        running = null;
      });
  }, interval);

  log({ msg: "listening", port: boundPort, relay_interval_ms: interval });
  return {
    port: boundPort,
    relay,
    notifications,
    async close() {
      stopped = true;
      clearInterval(timer);
      if (running) await running;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
