/**
 * ADR-076 · CLM-0703: the bot's database wiring must not fall back to "every id
 * exists" in production.
 */
import { describe, expect, it } from "vitest";
import { IdentityVerificationUnavailableError } from "@wasla/customers-service";
import { buildCustomerFlows } from "../customer-core.js";

describe("customer-bot identity wiring (ADR-076)", () => {
  it("refuses to build database-backed flows in production without verified identity", () => {
    expect(() =>
      buildCustomerFlows({ CUSTOMER_DATABASE_URL: "postgres://u@127.0.0.1:1/x", NODE_ENV: "production" }),
    ).toThrow(IdentityVerificationUnavailableError);
  });
});
