/**
 * Core bridge configuration (CLM-0704 · ADR-077). Environment only, no secret
 * defaults; production refuses to start without the Core tenant.
 *
 *   WASLA_CORE_ORGANIZATION_ID     CORE organization (tenant) of this Market deployment
 *   WASLA_CORE_REQUESTED_SERVICE   service name requested from CORE (default "delivery")
 *
 * Status: Active
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CoreFulfillmentConfig {
  readonly organizationId: string;
  readonly requestedService: string;
}

export function coreFulfillmentFromEnv(env: NodeJS.ProcessEnv): CoreFulfillmentConfig | undefined {
  const organizationId = env.WASLA_CORE_ORGANIZATION_ID?.trim();
  if (!organizationId) {
    if (env.NODE_ENV === "production") {
      throw new Error(
        "WASLA_CORE_ORGANIZATION_ID is required in production: store-order fulfillment is requested from WASLA CORE (ADR-077)",
      );
    }
    return undefined;
  }
  if (!UUID_RE.test(organizationId)) throw new Error("WASLA_CORE_ORGANIZATION_ID must be a uuid");
  const requestedService = env.WASLA_CORE_REQUESTED_SERVICE?.trim() || "delivery";
  if (requestedService.length > 64) throw new Error("WASLA_CORE_REQUESTED_SERVICE is longer than 64");
  return { organizationId, requestedService };
}
