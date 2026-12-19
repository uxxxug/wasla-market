import { describe, expect, it } from "vitest";

import {
  DURABLE_PERSISTENCE_REQUIRED,
  DurablePersistenceRequiredError,
  refuseMemoryPersistenceInProduction,
} from "../index.js";

describe("refuseMemoryPersistenceInProduction", () => {
  it("throws under NODE_ENV=production, naming the service and the variable", () => {
    let caught: unknown;
    try {
      refuseMemoryPersistenceInProduction({
        service: "orders-service",
        variable: "DATABASE_URL",
        env: { NODE_ENV: "production" },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DurablePersistenceRequiredError);
    const error = caught as DurablePersistenceRequiredError;
    expect(error.code).toBe(DURABLE_PERSISTENCE_REQUIRED);
    expect(error.service).toBe("orders-service");
    expect(error.variable).toBe("DATABASE_URL");
    expect(error.message).toContain("orders-service");
    expect(error.message).toContain("DATABASE_URL");
  });

  it("treats surrounding whitespace in NODE_ENV as production (no bypass by padding)", () => {
    expect(() =>
      refuseMemoryPersistenceInProduction({ service: "s", variable: "V", env: { NODE_ENV: " production\n" } }),
    ).toThrow(DurablePersistenceRequiredError);
  });

  it.each([undefined, "", "development", "test", "staging"])("allows memory outside production (NODE_ENV=%s)", (nodeEnv) => {
    expect(() =>
      refuseMemoryPersistenceInProduction({ service: "s", variable: "V", env: { NODE_ENV: nodeEnv } }),
    ).not.toThrow();
  });
});
