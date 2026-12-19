/**
 * Production refuses memory persistence (fail closed).
 *
 * Twelve services and the bot runtime fall back to in-memory stores when their
 * database URL is absent. Outside production that is a declared developer
 * convenience. Under `NODE_ENV=production` (the value the image sets in its
 * runtime layer) it is silent data loss: a merchant, an order, a ledger entry or
 * a processed Telegram update lives only until the next restart, while
 * `/health` still answers 200 (`degraded` at best, `ok` in some services).
 *
 * Measured before this guard (customers-service, `NODE_ENV=production`, no
 * `DATABASE_URL`, valid service keys and a replay-store URL): the process
 * listened and `GET /health` returned
 * `200 {"status":"degraded","persistence":"memory"}`.
 *
 * The guard is called on the memory branch only, before any adapter is built,
 * and there is no override: a production process that needs durability either
 * has its database URL or does not start. The replay store already follows the
 * same rule (`@wasla/service-auth/replay-store`, RISK-0015).
 */

export const DURABLE_PERSISTENCE_REQUIRED = "DURABLE_PERSISTENCE_REQUIRED" as const;

export class DurablePersistenceRequiredError extends Error {
  readonly code = DURABLE_PERSISTENCE_REQUIRED;
  readonly service: string;
  readonly variable: string;

  constructor(service: string, variable: string) {
    super(
      `${DURABLE_PERSISTENCE_REQUIRED}: ${service} refuses to start with in-memory persistence ` +
        `under NODE_ENV=production — set ${variable} (memory stores lose every write on restart).`,
    );
    this.name = "DurablePersistenceRequiredError";
    this.service = service;
    this.variable = variable;
  }
}

export interface DurablePersistenceRequirement {
  /** Service name used in the error message, e.g. `customers-service`. */
  readonly service: string;
  /** The env variable that would select durable storage, e.g. `DATABASE_URL`. */
  readonly variable: string;
  /** The process environment (only `NODE_ENV` is read). */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Throw `DurablePersistenceRequiredError` when the caller is about to fall back to
 * memory stores under `NODE_ENV=production`. Call it on the memory branch only.
 */
export function refuseMemoryPersistenceInProduction(requirement: DurablePersistenceRequirement): void {
  if (requirement.env.NODE_ENV?.trim() === "production") {
    throw new DurablePersistenceRequiredError(requirement.service, requirement.variable);
  }
}
