/**
 * Receiving core.* events Core delivers to Market (at-least-once).
 *
 * Order of checks, each before the next is trusted:
 *  1. HMAC-SHA256 over the exact raw bytes (`x-wasla-signature: sha256=<hex>`),
 *     constant-time compared. A bad signature is 401 and touches nothing.
 *  2. Envelope shape; producer must be `wasla-core`; event_id header must
 *     equal the body's event_id.
 *  3. Only event types Market subscribed to are accepted (others 422, which
 *     Core treats as permanent — no retry storm).
 *  4. Inbox dedupe by event_id **in the same transaction as the handler's
 *     effect** (the InboxStore runs both). A redelivery answers 200 and has
 *     no effect; a handler failure rolls back the inbox row, answers 500, and
 *     Core retries — then dead-letters after its budget, replayable by an
 *     operator (`events.replay`).
 *
 * Status: Active
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { CoreEventEnvelope } from "./envelopes.js";
import { UUID_RE } from "./envelopes.js";

export const SIGNATURE_HEADER = "x-wasla-signature";
export const EVENT_ID_HEADER = "x-wasla-event-id";
export const CORE_PRODUCER = "wasla-core";

export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function verifySignature(secret: string, body: string, signature: string | null | undefined): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signBody(secret, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Durable inbox. `runOnce` must, in ONE transaction: insert the event id
 * (unique), and if the insert happened run `effect`; commit both or neither.
 * Returns `"duplicate"` when the id was already recorded.
 */
export interface InboxStore {
  runOnce(
    entry: { event_id: string; event_type: string; correlation_id: string },
    effect: (tx: unknown) => Promise<void>,
  ): Promise<"processed" | "duplicate">;
}

export type CoreEventHandler = (event: CoreEventEnvelope, tx: unknown) => Promise<void>;

export interface WebhookResult {
  readonly status: 200 | 400 | 401 | 422 | 500;
  readonly outcome: "processed" | "duplicate" | "bad_signature" | "invalid_envelope" | "unsupported_event" | "handler_failed";
  readonly event_id?: string;
  readonly detail?: string;
}

export interface CoreWebhookReceiverOptions {
  /** Signing secret registered with Core for this subscription (≥ 32 chars). */
  readonly secret: string;
  readonly inbox: InboxStore;
  /** key: `${event_type}.v${version}` e.g. `core.fulfillment.dispatched.v1`. */
  readonly handlers: Readonly<Record<string, CoreEventHandler>>;
}

export class CoreWebhookReceiver {
  constructor(private readonly options: CoreWebhookReceiverOptions) {
    if (!options.secret || options.secret.length < 32) {
      throw new Error("core webhook secret must be at least 32 characters");
    }
  }

  async receive(rawBody: string, headers: Readonly<Record<string, string | string[] | undefined>>): Promise<WebhookResult> {
    const sig = header(headers, SIGNATURE_HEADER);
    if (!verifySignature(this.options.secret, rawBody, sig)) {
      return { status: 401, outcome: "bad_signature" };
    }
    let event: CoreEventEnvelope;
    try {
      event = parseEnvelope(rawBody);
    } catch (e) {
      return { status: 400, outcome: "invalid_envelope", detail: (e as Error).message };
    }
    const headerId = header(headers, EVENT_ID_HEADER);
    if (headerId && headerId !== event.event_id) {
      return { status: 400, outcome: "invalid_envelope", event_id: event.event_id, detail: "event id header mismatch" };
    }
    const key = `${event.event_type}.v${event.version}`;
    const handler = this.options.handlers[key];
    if (!handler) return { status: 422, outcome: "unsupported_event", event_id: event.event_id, detail: key };
    try {
      const r = await this.options.inbox.runOnce(
        { event_id: event.event_id, event_type: key, correlation_id: event.correlation_id },
        (tx) => handler(event, tx),
      );
      return { status: 200, outcome: r, event_id: event.event_id };
    } catch (e) {
      return { status: 500, outcome: "handler_failed", event_id: event.event_id, detail: (e as Error).message };
    }
  }
}

function header(headers: Readonly<Record<string, string | string[] | undefined>>, name: string): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  const v = direct ?? Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
  return Array.isArray(v) ? undefined : v;
}

export function parseEnvelope(raw: string): CoreEventEnvelope {
  const e = JSON.parse(raw) as Record<string, unknown>;
  if (typeof e !== "object" || e === null) throw new Error("envelope must be an object");
  for (const f of ["event_id", "event_type", "producer", "occurred_at", "correlation_id", "entity_type", "entity_id"]) {
    if (typeof e[f] !== "string" || (e[f] as string).length === 0) throw new Error(`${f} missing`);
  }
  if (!UUID_RE.test(e.event_id as string)) throw new Error("event_id must be a uuid");
  if (!Number.isInteger(e.version) || (e.version as number) < 1) throw new Error("version invalid");
  if (e.producer !== CORE_PRODUCER) throw new Error("producer must be wasla-core");
  if (!(e.event_type as string).startsWith("core.")) throw new Error("only core.* events are delivered to Market");
  if (typeof e.payload !== "object" || e.payload === null) throw new Error("payload missing");
  return e as unknown as CoreEventEnvelope;
}
