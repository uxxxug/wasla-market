/**
 * Cross-system test: WASLA MARKET ⇄ WASLA CORE ⇄ (MOVE simulator), three separate
 * databases, no shared table, no Market ⇄ Move connection (CLM-0705 · ADR-076/077).
 *
 * What runs for real:
 *  - MARKET: this service's store-order use cases on its own PostgreSQL database,
 *    and the real `startCoreBridge` process (outbox relay + signed inbox).
 *  - CORE: a real WASLA CORE API and its relay process on CORE's own database.
 *  - MOVE: a simulator that only ever receives CORE-signed `core.fulfillment.created`
 *    and only ever answers CORE (`move.job.*` with a `wasla-move` service
 *    credential). It has no address for MARKET and MARKET has none for it.
 *
 * CORE delivers only to https endpoints, so both receivers sit behind TLS with a
 * local CA (CORE's relay must start with NODE_EXTRA_CA_CERTS pointing at it).
 *
 * Skipped unless every WASLA_CORE_E2E_* variable is set, EXCEPT in the `core-e2e`
 * CI job, which sets WASLA_CORE_E2E_REQUIRED=1 so a missing variable fails — see
 * docs/12-testing/CROSS_SYSTEM_E2E.md for the exact local recipe. No secret is
 * stored in the repository: tokens and signing secrets come from the environment.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readPortEnv } from "@wasla/config";
import { CoreClient, signBody, verifySignature, type CoreEventEnvelope } from "@wasla/core-client";

import { PG_ENABLED, setupPostgres } from "./pg-harness.js";
import { StoreOrderStore } from "../infrastructure/store-order-store.js";
import { CUSTOMER_REF, FakeCatalog, FakeReservationPort, FakeReservationStore, PRODUCT_A, STORE_SLUG } from "./store-order-fakes.js";
import { placeStoreOrder } from "../use-cases/place-store-order.js";
import { mirrorPayment } from "../use-cases/mirror-payment.js";
import { confirmStoreOrder } from "../use-cases/confirm-store-order.js";
import { startCoreBridge, type CoreBridgeHandle } from "../core-bridge/main.js";
import { enqueueCoreNotification } from "../core-bridge/notification-relay.js";

const E = process.env;
const CORE_URL = E.WASLA_CORE_E2E_URL;
const ORG = E.WASLA_CORE_E2E_ORG;
const MARKET_TOKEN = E.WASLA_CORE_E2E_MARKET_TOKEN;
const MOVE_TOKEN = E.WASLA_CORE_E2E_MOVE_TOKEN;
const OPERATOR_TOKEN = E.WASLA_CORE_E2E_OPERATOR_TOKEN;
const MARKET_SECRET = E.WASLA_CORE_E2E_MARKET_SECRET;
const MOVE_SECRET = E.WASLA_CORE_E2E_MOVE_SECRET;
const TLS_CERT = E.WASLA_CORE_E2E_TLS_CERT;
const TLS_KEY = E.WASLA_CORE_E2E_TLS_KEY;
const MARKET_PORT = readPortEnv(E, "WASLA_CORE_E2E_MARKET_PORT", 19443);
const MOVE_PORT = readPortEnv(E, "WASLA_CORE_E2E_MOVE_PORT", 19444);
/** CORE's relay is started with TELEGRAM_API_BASE=https://127.0.0.1:<this> (up.sh, CLM-0741). */
const TELEGRAM_PORT = readPortEnv(E, "WASLA_CORE_E2E_TELEGRAM_PORT", 19445);
/** An unused loopback port (CORE_BRIDGE_PORT must be a real TCP port, 1–65535). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

const ENABLED =
  PG_ENABLED &&
  [CORE_URL, ORG, MARKET_TOKEN, MOVE_TOKEN, OPERATOR_TOKEN, MARKET_SECRET, MOVE_SECRET, TLS_CERT, TLS_KEY].every(Boolean);

// The `core-e2e` CI job (CLM-0709) sets WASLA_CORE_E2E_REQUIRED=1: there a skip
// would be a silent pass, so an incomplete environment fails the file instead.
if (E.WASLA_CORE_E2E_REQUIRED === "1" && !ENABLED) {
  const missing = Object.entries({
    DATABASE_URL: E.DATABASE_URL,
    WASLA_CORE_E2E_URL: CORE_URL,
    WASLA_CORE_E2E_ORG: ORG,
    WASLA_CORE_E2E_MARKET_TOKEN: MARKET_TOKEN,
    WASLA_CORE_E2E_MOVE_TOKEN: MOVE_TOKEN,
    WASLA_CORE_E2E_OPERATOR_TOKEN: OPERATOR_TOKEN,
    WASLA_CORE_E2E_MARKET_SECRET: MARKET_SECRET,
    WASLA_CORE_E2E_MOVE_SECRET: MOVE_SECRET,
    WASLA_CORE_E2E_TLS_CERT: TLS_CERT,
    WASLA_CORE_E2E_TLS_KEY: TLS_KEY,
  })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  throw new Error(`WASLA_CORE_E2E_REQUIRED=1 but the cross-system environment is incomplete (missing: ${missing.join(", ")}) — refusing to skip`);
}

const MARKET_TYPES = [
  "core.fulfillment.created",
  "core.fulfillment.dispatched",
  "core.fulfillment.completed",
  "core.fulfillment.cancelled",
  "core.fulfillment.executed_after_cancellation",
];

/**
 * A Telegram Bot API simulator for CORE's real Telegram adapter (CLM-0741).
 * It answers `sendMessage` the way the Bot API does, records every call, and
 * fails the first call for a chat when told to — so CORE's retry is measured,
 * not assumed. It is reachable only by CORE; MARKET never addresses it.
 */
interface TelegramSim {
  server: Server;
  calls: { chatId: string; text: string; status: number }[];
  failFirst: Set<string>;
}

interface MoveSim {
  server: Server;
  received: CoreEventEnvelope[];
  rejectedSignatures: number;
  /** what the simulator does on `core.fulfillment.created`: accept+complete, reject, or nothing. */
  behaviour: Map<string, "complete" | "reject" | "hold">;
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 30_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function coreJson(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${CORE_URL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-correlation-id": `e2e-${randomUUID()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function subscribe(subscriber: string, eventType: string, endpoint: string, secret: string): Promise<void> {
  const r = await coreJson("POST", "/v1/event-subscriptions", OPERATOR_TOKEN!, {
    subscriber,
    event_type: eventType,
    endpoint_url: endpoint,
    signing_secret: secret,
  });
  if (r.status !== 201 && r.status !== 200) throw new Error(`subscribe ${eventType}: ${r.status} ${JSON.stringify(r.body)}`);
  if (r.body?.endpoint_url && r.body.endpoint_url !== endpoint) {
    throw new Error(`subscription ${subscriber}/${eventType} already points at ${r.body.endpoint_url}`);
  }
}

function moveEvent(type: string, payload: Record<string, unknown>, causation: CoreEventEnvelope): CoreEventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: type,
    version: 1,
    producer: "wasla-move",
    occurred_at: new Date().toISOString(),
    correlation_id: causation.correlation_id,
    causation_id: causation.event_id,
    entity_type: "job",
    entity_id: String(payload.job_id),
    payload,
  };
}

/** Forward a TLS request body verbatim to the bridge's plain-HTTP listener. */
function forward(port: number, path: string, headers: Record<string, string | string[] | undefined>, body: Buffer): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers: { ...headers, host: `127.0.0.1:${port}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function readAll(req: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

describe.skipIf(!ENABLED)("MARKET ⇄ CORE ⇄ MOVE simulator — separate databases, real processes", () => {
  let pool: Pool;
  let close: () => Promise<void>;
  let store: StoreOrderStore;
  let bridge: CoreBridgeHandle;
  let marketTls: Server;
  let move: MoveSim;
  let telegram: TelegramSim;
  const marketDeliveries: { eventType: string; status: number }[] = [];
  const coreForMove = () => new CoreClient({ baseUrl: CORE_URL!, serviceToken: MOVE_TOKEN!, allowInsecureHttp: true });

  beforeAll(async () => {
    const fixture = await setupPostgres();
    pool = fixture.pool;
    close = fixture.close;
    store = new StoreOrderStore(pool);
    await pool.query(`TRUNCATE delivery_core_fulfillment_requests, delivery_core_inbox, delivery_core_notification_requests`);

    bridge = await startCoreBridge({
      NODE_ENV: "test",
      DATABASE_URL: E.DATABASE_URL,
      WASLA_CORE_URL: CORE_URL,
      WASLA_CORE_SERVICE_TOKEN: MARKET_TOKEN,
      WASLA_CORE_WEBHOOK_SECRET: MARKET_SECRET,
      WASLA_CORE_ALLOW_INSECURE_HTTP: "1", // loopback CORE in this test only; refused when NODE_ENV=production
      CORE_BRIDGE_PORT: String(await freePort()),
      WASLA_CORE_RELAY_INTERVAL_MS: "200",
    });

    const tls = { cert: readFileSync(TLS_CERT!), key: readFileSync(TLS_KEY!) };
    marketTls = createHttpsServer(tls, async (req, res) => {
      const body = await readAll(req);
      let out: { status: number; body: string };
      try {
        out = await forward(bridge.port, req.url ?? "/", req.headers, body);
      } catch {
        out = { status: 503, body: "{}" };
      }
      marketDeliveries.push({ eventType: String(JSON.parse(body.toString("utf8") || "{}").event_type), status: out.status });
      res.writeHead(out.status, { "content-type": "application/json" }).end(out.body);
    });
    await new Promise<void>((r) => marketTls.listen(MARKET_PORT, "127.0.0.1", r));

    move = { server: null as never, received: [], rejectedSignatures: 0, behaviour: new Map() };
    move.server = createHttpsServer(tls, async (req, res) => {
      const raw = (await readAll(req)).toString("utf8");
      if (!verifySignature(MOVE_SECRET!, raw, req.headers["x-wasla-signature"] as string | undefined)) {
        move.rejectedSignatures += 1;
        res.writeHead(401).end();
        return;
      }
      const event = JSON.parse(raw) as CoreEventEnvelope<Record<string, unknown>>;
      res.writeHead(204).end();
      if (move.received.some((e) => e.event_id === event.event_id)) return; // inbox: once per event id
      move.received.push(event);
      if (event.event_type !== "core.fulfillment.created") return;
      const fulfillmentId = String(event.payload.fulfillment_id);
      const plan = move.behaviour.get(String(event.payload.order_reference)) ?? "complete";
      if (plan === "hold") return;
      const jobId = randomUUID();
      const core = coreForMove();
      if (plan === "reject") {
        await core.submitEvent({ ...moveEvent("move.job.rejected", { fulfillment_id: fulfillmentId, rejected_at: new Date().toISOString(), reason: "no_driver" }, event), entity_id: jobId });
        return;
      }
      await core.submitEvent(moveEvent("move.job.accepted", { fulfillment_id: fulfillmentId, job_id: jobId, accepted_at: new Date().toISOString() }, event));
      await core.submitEvent(moveEvent("move.job.completed", { fulfillment_id: fulfillmentId, job_id: jobId, outcome: "completed", completed_at: new Date().toISOString() }, event));
    });
    await new Promise<void>((r) => move.server.listen(MOVE_PORT, "127.0.0.1", r));

    telegram = { server: null as never, calls: [], failFirst: new Set() };
    telegram.server = createHttpsServer(tls, async (req, res) => {
      const raw = (await readAll(req)).toString("utf8");
      if (req.method !== "POST" || !/^\/bot[0-9]+:[A-Za-z0-9_-]{20,}\/sendMessage$/.test(req.url ?? "")) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, description: "Not Found" }));
        return;
      }
      const body = JSON.parse(raw) as { chat_id: string; text: string };
      const chatId = String(body.chat_id);
      if (telegram.failFirst.delete(chatId)) {
        telegram.calls.push({ chatId, text: body.text, status: 502 });
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, description: "Bad Gateway" }));
        return;
      }
      telegram.calls.push({ chatId, text: body.text, status: 200 });
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, result: { message_id: telegram.calls.length, chat: { id: chatId }, text: body.text } }));
    });
    await new Promise<void>((r) => telegram.server.listen(TELEGRAM_PORT, "127.0.0.1", r));

    for (const type of MARKET_TYPES) await subscribe("wasla-market", type, `https://127.0.0.1:${MARKET_PORT}/core/events`, MARKET_SECRET!);
    for (const type of ["core.fulfillment.created", "core.fulfillment.cancelled"]) {
      await subscribe("wasla-move", type, `https://127.0.0.1:${MOVE_PORT}/move/core-events`, MOVE_SECRET!);
    }
  }, 60_000);

  afterAll(async () => {
    await bridge?.close();
    if (marketTls) await new Promise((r) => marketTls.close(r));
    if (move?.server) await new Promise((r) => move.server.close(r));
    if (telegram?.server) await new Promise((r) => telegram.server.close(r));
    await close?.();
  });

  const deps = () => ({
    catalogPort: new FakeCatalog(),
    writePort: store,
    readPort: store,
    reservationPort: new FakeReservationPort(),
    reservationStore: new FakeReservationStore(),
    newUuid: () => randomUUID(),
    now: () => new Date().toISOString(),
    coreFulfillment: { organizationId: ORG!, requestedService: "delivery" },
  });

  async function confirmedOrder(plan?: "complete" | "reject" | "hold"): Promise<string> {
    const placed = await placeStoreOrder(
      deps(),
      { customer_ref: CUSTOMER_REF, store_slug: STORE_SLUG, items: [{ product_id: PRODUCT_A, quantity: 1 }], delivery_fee_minor_units: 500 },
      null,
    );
    if (placed.kind !== "applied") throw new Error("placement replayed");
    if (plan) move.behaviour.set(placed.order.publicId, plan);
    const paid = await mirrorPayment(deps(), placed.order.publicId, { paymentState: "authorized", reasonCode: "AUTHORIZATION_SUCCEEDED", paymentRef: `pay_${randomUUID()}` } as never, null);
    if (paid.kind !== "applied") throw new Error("payment replayed");
    const confirmed = await confirmStoreOrder(deps(), placed.order.publicId, `trace-${randomUUID()}`);
    if (confirmed.kind !== "applied") throw new Error("confirmation replayed");
    return confirmed.order.orderId;
  }

  async function requestRow(orderId: string) {
    const { rows } = await pool.query(`SELECT * FROM delivery_core_fulfillment_requests WHERE order_id = $1`, [orderId]);
    return rows[0] as Record<string, any> | undefined;
  }

  it("commercial order → CORE fulfillment → MOVE executes → status returns to MARKET by signed events", async () => {
    const startedAt = new Date(Date.now() - 1000);
    const tasksBefore = Number((await pool.query(`SELECT count(*)::int AS n FROM delivery_tasks`)).rows[0].n);
    const orderId = await confirmedOrder();

    const done = await waitFor("completed status in MARKET", async () => {
      const row = await requestRow(orderId);
      return row?.status === "completed" ? row : undefined;
    });
    expect(done.core_fulfillment_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(done.attempts).toBeGreaterThanOrEqual(1);

    // CORE's own view agrees, read with MARKET's credential through CORE's API.
    const fromCore = await coreJson("GET", `/v1/fulfillments/${done.core_fulfillment_id}`, MARKET_TOKEN!);
    expect(fromCore.status).toBe(200);
    expect(fromCore.body).toMatchObject({ status: "completed" });

    // MARKET recorded the lifecycle once per CORE event, and kept no MOVE data.
    const inbox = await pool.query(`SELECT event_type FROM delivery_core_inbox WHERE received_at >= $1 ORDER BY received_at`, [startedAt]);
    const types = inbox.rows.map((r: { event_type: string }) => r.event_type.replace(/\.v\d+$/, ""));
    expect(types).toEqual(expect.arrayContaining(["core.fulfillment.created", "core.fulfillment.dispatched", "core.fulfillment.completed"]));
    expect(Object.keys(done)).not.toEqual(expect.arrayContaining(["job_id", "driver_id"]));

    // Frozen courier-task path wrote nothing.
    const tasksAfter = Number((await pool.query(`SELECT count(*)::int AS n FROM delivery_tasks`)).rows[0].n);
    expect(tasksAfter).toBe(tasksBefore);

    // MOVE heard only from CORE, and only CORE-signed events.
    expect(move.received.length).toBeGreaterThan(0);
    expect(move.received.every((e) => e.producer === "wasla-core")).toBe(true);
    expect(move.rejectedSignatures).toBe(0);
  }, 60_000);

  it("MOVE rejection comes back to MARKET as a failed completion, not a regression", async () => {
    const orderId = await confirmedOrder("reject");
    const row = await waitFor("terminal status in MARKET", async () => {
      const r = await requestRow(orderId);
      return r && ["completed", "cancelled"].includes(r.status) ? r : undefined;
    });
    const fromCore = await coreJson("GET", `/v1/fulfillments/${row.core_fulfillment_id}`, MARKET_TOKEN!);
    expect(["failed", "completed"]).toContain(fromCore.body.status);
  }, 60_000);

  it("a redelivered CORE event is acknowledged and applied once", async () => {
    const latest = await pool.query(`SELECT order_id, last_core_event_id FROM delivery_core_fulfillment_requests WHERE status = 'completed' LIMIT 1`);
    expect(latest.rows.length).toBe(1);
    const before = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`);
    const fake = {
      event_id: latest.rows[0].last_core_event_id,
      event_type: "core.fulfillment.completed",
      version: 1,
      producer: "wasla-core",
      occurred_at: new Date().toISOString(),
      correlation_id: "e2e-redelivery",
      causation_id: null,
      entity_type: "fulfillment",
      entity_id: randomUUID(),
      payload: { fulfillment_id: randomUUID(), organization_id: ORG, order_reference: "x", outcome: "completed", completed_at: new Date().toISOString() },
    };
    const body = JSON.stringify(fake);
    const res = await forward(bridge.port, "/core/events", { "content-type": "application/json", "x-wasla-signature": signBody(MARKET_SECRET!, body), "x-wasla-event-id": fake.event_id }, Buffer.from(body));
    expect(res.status).toBeLessThan(300);
    const after = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("an unsigned or wrongly signed delivery is refused and changes nothing", async () => {
    const before = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`);
    const body = JSON.stringify({ event_id: randomUUID(), event_type: "core.fulfillment.completed" });
    const res = await forward(bridge.port, "/core/events", { "content-type": "application/json", "x-wasla-signature": signBody("wrong-secret-0123456789abcdef0123", body) }, Buffer.from(body));
    expect(res.status).toBe(401);
    const after = await pool.query(`SELECT count(*)::int AS n FROM delivery_core_inbox`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("MARKET's credential cannot assert MOVE facts, and MOVE's cannot assert MARKET facts", async () => {
    const asMarket = new CoreClient({ baseUrl: CORE_URL!, serviceToken: MARKET_TOKEN!, allowInsecureHttp: true });
    const fakeMove = moveEvent("move.job.completed", { fulfillment_id: randomUUID(), job_id: randomUUID(), outcome: "completed", completed_at: new Date().toISOString() }, {
      event_id: randomUUID(),
      correlation_id: "e2e-spoof",
    } as CoreEventEnvelope);
    await expect(asMarket.submitEvent({ ...fakeMove, producer: "wasla-market" })).rejects.toMatchObject({ status: 403 });
    const asMove = coreForMove();
    await expect(
      asMove.submitEvent({ ...fakeMove, event_type: "market.order.created", producer: "wasla-move", payload: {} }),
    ).rejects.toMatchObject({ status: 403 });
  });

  // ── Notification journey (CLM-0741 · wasla-core ADR 0026) ─────────────────
  // MARKET request → MARKET outbox → CORE /v1/events → contract validation →
  // eligibility (identity, verified link, preference) → CORE template → one
  // notification row → CORE's real Telegram adapter → provider (simulated) →
  // retry on a provider failure → de-duplicated repeat → CORE's delivery log.

  async function coreIdentity(): Promise<{ identityId: string; chatId: string }> {
    const chatId = `${Math.floor(Math.random() * 9e9) + 1e9}`;
    const res = await fetch(`${CORE_URL}/v1/identities`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-correlation-id": `e2e-${randomUUID()}` },
      body: JSON.stringify({ channel_type: "telegram", external_id: chatId, display_name: "E2E recipient" }),
    });
    const body = (await res.json()) as { identity_id: string };
    if (res.status !== 201) throw new Error(`identity: ${res.status} ${JSON.stringify(body)}`);
    return { identityId: body.identity_id, chatId };
  }

  async function notificationsFor(requestId: string): Promise<any[]> {
    const r = await coreJson("GET", `/v1/notifications?organization_id=${ORG}&limit=500`, OPERATOR_TOKEN!);
    if (r.status !== 200) throw new Error(`notifications: ${r.status} ${JSON.stringify(r.body)}`);
    return (r.body.items as any[]).filter((n) => n.idempotency_key === `wasla-market:${requestId}`);
  }

  function notificationRequest(identityId: string, ref: string) {
    return {
      request_id: `order_confirmed:${ref}`,
      organization_id: ORG!,
      recipient_identity_id: identityId,
      channel: "telegram" as const,
      template_key: "order_confirmed" as const,
      data: { order_reference: ref, store_name: "Noura Coffee" },
      requested_at: new Date().toISOString(),
      entity_type: "commercial_order",
      entity_id: ref,
      correlation_id: `e2e-notify-${ref}`,
    };
  }

  async function marketNotificationRow(requestId: string) {
    const { rows } = await pool.query(`SELECT * FROM delivery_core_notification_requests WHERE request_id = $1`, [requestId]);
    return rows[0] as Record<string, any> | undefined;
  }

  it("notification request → CORE checks, renders and sends through its Telegram adapter, retries a provider failure, and sends once", async () => {
    const { identityId, chatId } = await coreIdentity();
    const pref = await coreJson("POST", "/v1/notification-recipients", OPERATOR_TOKEN!, {
      organization_id: null,
      event_type: "core.notification.requested",
      identity_id: identityId,
      channel: "telegram",
      correlation_id: `e2e-${randomUUID()}`,
    });
    expect([200, 201]).toContain(pref.status);
    telegram.failFirst.add(chatId);

    const ref = `WS-${Date.now()}`;
    const req = notificationRequest(identityId, ref);
    expect(await enqueueCoreNotification(pool, req)).toBe(true);
    expect(await enqueueCoreNotification(pool, req)).toBe(false); // the same business step twice

    const submitted = await waitFor("MARKET row submitted", async () => {
      const r = await marketNotificationRow(req.request_id);
      return r?.status === "submitted" ? r : undefined;
    });
    expect(submitted.attempts).toBe(1);

    const accepted = await waitFor("CORE notification accepted by the provider", async () => {
      const rows = await notificationsFor(req.request_id);
      return rows.length === 1 && rows[0].status === "accepted" ? rows[0] : undefined;
    }, 45_000);
    // CORE's record: its own template, the address from the verified link (the
    // request carried none), a provider id, and the retry it took to get there.
    expect(accepted).toMatchObject({ template: "order_confirmed", channel: "telegram", address: chatId });
    expect(accepted.attempts).toBe(2);
    expect(accepted.provider_message_id).toBeTruthy();
    expect(accepted.body).toContain(ref);
    expect(accepted.body).toContain("Noura Coffee");

    const toChat = () => telegram.calls.filter((c) => c.chatId === chatId);
    expect(toChat().map((c) => c.status)).toEqual([502, 200]);
    expect(toChat()[1]!.text).toContain(ref);

    // A retried submit with a NEW event id (what a producer crash-and-retry
    // looks like): CORE de-duplicates on wasla-market:<request_id>.
    const again = await new CoreClient({ baseUrl: CORE_URL!, serviceToken: MARKET_TOKEN!, allowInsecureHttp: true }).submitEvent({
      event_id: randomUUID(),
      event_type: "market.notification.requested",
      version: 1,
      producer: "wasla-market",
      occurred_at: new Date().toISOString(),
      correlation_id: req.correlation_id,
      causation_id: null,
      entity_type: req.entity_type,
      entity_id: req.entity_id,
      payload: {
        request_id: req.request_id,
        organization_id: req.organization_id,
        recipient_identity_id: req.recipient_identity_id,
        channel: req.channel,
        template_key: req.template_key,
        data: req.data,
        requested_at: req.requested_at,
      },
    });
    expect(again.accepted).toBe(true);
    await new Promise((r) => setTimeout(r, 2_000)); // several CORE inbound + dispatch passes at 200 ms
    expect(await notificationsFor(req.request_id)).toHaveLength(1);
    expect(toChat()).toHaveLength(2);
  }, 90_000);

  it("a recipient with no preference is accepted at the edge and never messaged", async () => {
    const { identityId, chatId } = await coreIdentity(); // verified link, but no preference row
    const ref = `WS-${Date.now()}-np`;
    const req = notificationRequest(identityId, ref);
    await enqueueCoreNotification(pool, req);
    await waitFor("MARKET row submitted", async () => {
      const r = await marketNotificationRow(req.request_id);
      return r?.status === "submitted" ? r : undefined;
    });
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await notificationsFor(req.request_id)).toHaveLength(0);
    expect(telegram.calls.filter((c) => c.chatId === chatId)).toHaveLength(0);
  }, 60_000);

  it("CORE outage: the request waits in MARKET's outbox and is delivered after reconnect", async () => {
    await bridge.close();
    const orderId = await confirmedOrder();
    // the bridge is down; nothing leaves the outbox
    await new Promise((r) => setTimeout(r, 800));
    expect((await requestRow(orderId))?.status).toBe("pending");
    // a bridge whose CORE address is unreachable retries and keeps the row
    const down = await startCoreBridge({
      NODE_ENV: "test",
      DATABASE_URL: E.DATABASE_URL,
      WASLA_CORE_URL: "http://127.0.0.1:9",
      WASLA_CORE_SERVICE_TOKEN: MARKET_TOKEN,
      WASLA_CORE_WEBHOOK_SECRET: MARKET_SECRET,
      WASLA_CORE_ALLOW_INSECURE_HTTP: "1", // loopback CORE in this test only; refused when NODE_ENV=production
      CORE_BRIDGE_PORT: String(await freePort()),
      WASLA_CORE_RELAY_INTERVAL_MS: "200",
    });
    const retried = await waitFor("a retry", async () => {
      const r = await requestRow(orderId);
      return r && r.attempts >= 1 && r.status === "pending" ? r : undefined;
    });
    expect(retried.last_error).toBeTruthy();
    await down.close();
    await pool.query(`UPDATE delivery_core_fulfillment_requests SET next_attempt_at = now() WHERE order_id = $1`, [orderId]);
    bridge = await startCoreBridge({
      NODE_ENV: "test",
      DATABASE_URL: E.DATABASE_URL,
      WASLA_CORE_URL: CORE_URL,
      WASLA_CORE_SERVICE_TOKEN: MARKET_TOKEN,
      WASLA_CORE_WEBHOOK_SECRET: MARKET_SECRET,
      WASLA_CORE_ALLOW_INSECURE_HTTP: "1", // loopback CORE in this test only; refused when NODE_ENV=production
      CORE_BRIDGE_PORT: String(await freePort()),
      WASLA_CORE_RELAY_INTERVAL_MS: "200",
    });
    const done = await waitFor("completion after reconnect", async () => {
      const r = await requestRow(orderId);
      return r?.status === "completed" ? r : undefined;
    }, 45_000);
    expect(done.core_fulfillment_id).toBeTruthy();
  }, 90_000);
});
