/**
 * Errors the Core client raises — one class per decision a caller must make.
 *
 * Scope: Market ⇄ WASLA CORE integration (ADR-076, Core ADR-0339)
 * Status: Active
 */

/** Core answered with a canonical error body. `status` is the HTTP status. */
export class CoreRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly correlationId: string,
  ) {
    super(`core ${status} ${code}: ${message}`);
    this.name = "CoreRequestError";
  }
}

/**
 * Core could not be reached, timed out, answered 5xx/429 after retries, or the
 * circuit is open. Callers MUST fail closed on this for any authorization
 * decision: an unreachable Core is never read as "allowed".
 */
export class CoreUnavailableError extends Error {
  constructor(message: string, readonly correlationId: string, readonly cause?: unknown) {
    super(message);
    this.name = "CoreUnavailableError";
  }
}

/** The bearer token was missing, malformed, expired or revoked (Core 401). */
export class CoreUnauthenticatedError extends Error {
  constructor(readonly correlationId: string) {
    super("core session is not valid");
    this.name = "CoreUnauthenticatedError";
  }
}

/** The client was built without the configuration it needs. Never defaulted. */
export class CoreClientConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreClientConfigError";
  }
}
