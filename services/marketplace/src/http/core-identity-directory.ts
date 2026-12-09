/**
 * CORE identity directory adapter (D-STORE-IDENTITY).
 *
 * The port is one method: "is this identity live?". The adapter answers it from
 * CORE, never from a local table. An outage throws, which the use case turns
 * into `MARKETPLACE_UNAVAILABLE` — an unreachable CORE is never read as "the
 * identity is gone", because that would silently unlink or refuse a real owner.
 *
 * Status: Active (wired only when `WASLA_CORE_URL` and a service token exist; a
 * deployment without them refuses to link stores to CORE rather than guess).
 */
import type { CoreClient } from "@wasla/core-client";
import type { CoreIdentityDirectory } from "../app/context.js";

export class CoreHttpIdentityDirectory implements CoreIdentityDirectory {
  constructor(private readonly client: CoreClient) {}

  async verify(identityId: string): Promise<"active" | "suspended" | "unknown"> {
    const identity = await this.client.getIdentity(identityId);
    if (identity === null) return "unknown";
    if (identity.status === "active") return "active";
    return "suspended";
  }
}
