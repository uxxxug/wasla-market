/**
 * Identity fallback when no identity backend is wired (ADR-076 · CLM-0703).
 */
import type { IdentityLookupPort } from "../ports.js";

/**
 * A permissive identity fake for dev runs: every format-valid public id is
 * treated as existing. Never wire this in production — that is what
 * IDENTITY_SERVICE_URL is for.
 */
export class PermissiveIdentityLookup implements IdentityLookupPort {
  async identityExists(): Promise<boolean> {
    return true;
  }
}

/**
 * ADR-076 · CLM-0703: identity is Core's. The Market identity service is frozen
 * (IDENTITY_SERVICE_URL is refused by the ownership gate), and Core exposes no
 * lookup of Market-era `WS-` public ids yet. A lookup that answers "exists" for
 * any id is therefore a dev convenience only: in production the process refuses
 * to start rather than accept a client-supplied identity it cannot verify.
 */
export class IdentityVerificationUnavailableError extends Error {
  constructor() {
    super(
      "identity verification is owned by WASLA CORE and is not wired for Market-era public ids; " +
        "refusing to accept unverified identities in production (ADR-076)",
    );
    this.name = "IdentityVerificationUnavailableError";
  }
}

export function permissiveOutsideProduction(nodeEnv: string | undefined): IdentityLookupPort {
  if (nodeEnv === "production") throw new IdentityVerificationUnavailableError();
  return new PermissiveIdentityLookup();
}
