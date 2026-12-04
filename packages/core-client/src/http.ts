/**
 * The only place Market opens a socket to WASLA CORE.
 *
 * - Every request carries `x-correlation-id` (generated when the caller has none).
 * - Every request has a deadline (AbortController).
 * - Only requests declared idempotent are retried, and only on outcomes Core's
 *   own delivery logic calls retryable: no response, 408, 429, 5xx. A 4xx is
 *   the receiver understanding and refusing — sending it again cannot help.
 * - A circuit breaker stops hammering a Core that is down; while open, calls
 *   fail fast with CoreUnavailableError so callers fail closed quickly.
 *
 * Status: Active
 */
import { randomUUID } from "node:crypto";
import { CoreClientConfigError, CoreRequestError, CoreUnauthenticatedError, CoreUnavailableError } from "./errors.js";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface Clock {
  now(): number;
}

export interface CoreHttpOptions {
  /** https base URL of Core, e.g. https://core.example. No trailing slash needed. */
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  /** Extra attempts for idempotent requests (total attempts = 1 + retries). */
  readonly retries?: number;
  readonly retryBaseDelayMs?: number;
  /** Consecutive failures that open the circuit. */
  readonly breakerThreshold?: number;
  /** How long the circuit stays open before one probe is let through. */
  readonly breakerCooldownMs?: number;
  readonly fetch?: FetchLike;
  readonly clock?: Clock;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Allow http:// (local tests only). Production must use https. */
  readonly allowInsecureHttp?: boolean;
}

export interface CoreRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
  /** Bearer token to present. Absent only for Core's public routes. */
  readonly token?: string;
  readonly correlationId?: string;
  /** Safe to repeat: GET, or a POST Core documents as idempotent. */
  readonly idempotent: boolean;
}

export interface CoreResponse<T> {
  readonly status: number;
  readonly body: T;
  readonly correlationId: string;
}

export function isRetryableStatus(status: number | null): boolean {
  if (status === null) return true;
  if (status === 408 || status === 429) return true;
  return status >= 500;
}

export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
    private readonly clock: Clock,
  ) {}

  /** True when a call may proceed (closed, or half-open probe). */
  allow(): boolean {
    if (this.openedAt === null) return true;
    return this.clock.now() - this.openedAt >= this.cooldownMs;
  }

  get state(): "closed" | "open" | "half-open" {
    if (this.openedAt === null) return "closed";
    return this.allow() ? "half-open" : "open";
  }

  success(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  failure(): void {
    this.failures += 1;
    if (this.failures >= this.threshold) this.openedAt = this.clock.now();
  }
}

export class CoreHttp {
  readonly baseUrl: string;
  readonly breaker: CircuitBreaker;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: CoreHttpOptions) {
    if (!options.baseUrl) throw new CoreClientConfigError("CORE base URL is required (WASLA_CORE_URL)");
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new CoreClientConfigError("CORE base URL is not a valid URL");
    }
    if (url.protocol !== "https:" && !(options.allowInsecureHttp && url.protocol === "http:")) {
      throw new CoreClientConfigError("CORE base URL must be https");
    }
    this.baseUrl = url.toString().replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.retries = Math.max(0, options.retries ?? 2);
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 200;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const clock = options.clock ?? { now: () => Date.now() };
    this.breaker = new CircuitBreaker(options.breakerThreshold ?? 5, options.breakerCooldownMs ?? 10_000, clock);
  }

  async request<T>(req: CoreRequest): Promise<CoreResponse<T>> {
    const correlationId = req.correlationId ?? randomUUID();
    const attempts = req.idempotent ? 1 + this.retries : 1;
    let lastCause: unknown = null;
    let lastStatus: number | null = null;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (!this.breaker.allow()) {
        throw new CoreUnavailableError("core circuit is open", correlationId);
      }
      let response: Response | null = null;
      try {
        response = await this.send(req, correlationId);
      } catch (cause) {
        lastCause = cause;
        lastStatus = null;
      }

      if (response !== null) {
        lastStatus = response.status;
        if (!isRetryableStatus(response.status)) {
          this.breaker.success();
          return this.decode<T>(response, correlationId);
        }
        lastCause = new Error(`core answered ${response.status}`);
        await response.body?.cancel().catch(() => undefined);
      }
      this.breaker.failure();
      if (attempt < attempts) await this.sleep(this.retryBaseDelayMs * 2 ** (attempt - 1));
    }
    throw new CoreUnavailableError(
      `core unavailable after ${attempts} attempt(s) (last status ${lastStatus ?? "none"})`,
      correlationId,
      lastCause,
    );
  }

  private async send(req: CoreRequest, correlationId: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-correlation-id": correlationId,
    };
    if (req.token) headers.authorization = `Bearer ${req.token}`;
    if (req.body !== undefined) headers["content-type"] = "application/json";
    try {
      return await this.fetchImpl(`${this.baseUrl}${req.path}`, {
        method: req.method,
        headers,
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async decode<T>(response: Response, correlationId: string): Promise<CoreResponse<T>> {
    const echoed = response.headers.get("x-correlation-id") ?? correlationId;
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (response.status === 401) throw new CoreUnauthenticatedError(echoed);
    if (response.status >= 400) {
      const err = (parsed ?? {}) as { error?: { code?: string; message?: string }; code?: string; message?: string };
      const code = err.error?.code ?? err.code ?? "unknown";
      const message = err.error?.message ?? err.message ?? "request refused";
      throw new CoreRequestError(response.status, code, message, echoed);
    }
    return { status: response.status, body: parsed as T, correlationId: echoed };
  }
}
