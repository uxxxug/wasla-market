/**
 * ADR-076 · CLM-0703: a client-supplied identity is never accepted unverified in
 * production. Identity is Core's; until Core resolves Market-era public ids, the
 * permissive fallback exists outside production only.
 */
import { describe, expect, it } from "vitest";
import {
  IdentityVerificationUnavailableError,
  PermissiveIdentityLookup,
  permissiveOutsideProduction,
} from "../index.js";

describe("identity fallback (ADR-076)", () => {
  it("refuses in production", () => {
    expect(() => permissiveOutsideProduction("production")).toThrow(IdentityVerificationUnavailableError);
  });
  it("is permissive only outside production", async () => {
    for (const env of [undefined, "development", "test"]) {
      const lookup = permissiveOutsideProduction(env);
      expect(lookup).toBeInstanceOf(PermissiveIdentityLookup);
      await expect(lookup.identityExists("WS-0000000001")).resolves.toBe(true);
    }
  });
});
