/**
 * Exit gate: under NODE_ENV=production a service with no database URL refuses to
 * start, instead of serving writes from memory with a 200 health answer.
 *
 * Unit tests of `refuseMemoryPersistenceInProduction` prove the rule; this file
 * proves the wiring. It boots every real `src/http/server.ts` that has a memory
 * fallback, the way the image would (`NODE_ENV=production`), with everything a
 * process needs to listen EXCEPT its database URL: valid service keys, a
 * replay-store URL (connected lazily, so an unreachable loopback port is fine)
 * and an identity URL (so the separate ADR-076 identity refusal does not fire
 * first). Before the guard, customers-service listened and answered
 * `GET /health` → 200 `{"status":"degraded","persistence":"memory"}`.
 *
 * A process that prints "Server listening" or is still alive at the deadline
 * fails the case: it would have served traffic from memory.
 */

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "../../../..");

/**
 * `tsx` resolved once from a service that depends on it: billing and support run
 * their tests without `tsx`, so `--import tsx` from their own directory would not
 * resolve. The loader is the same file the services' `start` scripts use.
 */
const TSX_LOADER = pathToFileURL(
  createRequire(resolve(REPO, "services/customers/package.json")).resolve("tsx"),
).href;

/** Every service root that has an in-memory branch, and its durable-storage variable. */
const SERVICES: ReadonlyArray<{ dir: string; service: string; variable: string }> = [
  { dir: "services/audit", service: "audit-service", variable: "DATABASE_URL" },
  { dir: "services/billing", service: "billing-service", variable: "BILLING_DATABASE_URL" },
  { dir: "services/customers", service: "customers-service", variable: "DATABASE_URL" },
  { dir: "services/dispatch", service: "dispatch-service", variable: "DATABASE_URL" },
  { dir: "services/drivers", service: "drivers-service", variable: "DATABASE_URL" },
  { dir: "services/geography", service: "geography-service", variable: "DATABASE_URL" },
  { dir: "services/identity", service: "identity-service", variable: "DATABASE_URL" },
  { dir: "services/matching", service: "matching-service", variable: "DATABASE_URL" },
  { dir: "services/negotiations", service: "negotiations-service", variable: "DATABASE_URL" },
  { dir: "services/orders", service: "orders-service", variable: "DATABASE_URL" },
  { dir: "services/reputation", service: "reputation-service", variable: "DATABASE_URL" },
  { dir: "services/support", service: "support-service", variable: "DATABASE_URL" },
];

interface BootResult {
  code: number | null;
  stderr: string;
  stdout: string;
  listened: boolean;
  timedOut: boolean;
}

function bootInProductionWithoutDatabase(dir: string, port: number, timeoutMs = 25_000): Promise<BootResult> {
  return new Promise((resolvePromise) => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !/DATABASE_URL$/.test(key)) env[key] = value;
    }
    Object.assign(env, {
      NODE_ENV: "production",
      DATABASE_URL: "",
      BILLING_DATABASE_URL: "",
      PORT: String(port),
      WASLA_SERVICE_AUTH_KEYS: "k1:active:0123456789abcdef0123456789abcdef",
      WASLA_SERVICE_AUTH_ACTIVE_KID: "k1",
      WASLA_SERVICE_TOKEN_REPLAY_URL: "postgres://u:p@127.0.0.1:1/replay",
      IDENTITY_SERVICE_URL: "http://127.0.0.1:1",
    });
    const child = spawn(process.execPath, ["--import", TSX_LOADER, "src/http/server.ts"], {
      cwd: resolve(REPO, dir),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let listened = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (!listened && /Server listening|listening at/i.test(stdout)) {
        listened = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stderr, stdout, listened, timedOut });
    });
  });
}

describe("NODE_ENV=production without a database URL: the service refuses to start", () => {
  SERVICES.forEach(({ dir, service, variable }, index) => {
    it(`${service} exits with DURABLE_PERSISTENCE_REQUIRED naming ${variable}`, async () => {
      const result = await bootInProductionWithoutDatabase(dir, 18_400 + index);
      const output = `${result.stderr}\n${result.stdout}`;
      expect(result.listened, `${service} listened in memory mode:\n${output.slice(0, 2000)}`).toBe(false);
      expect(result.timedOut, `${service} stayed alive:\n${output.slice(0, 2000)}`).toBe(false);
      expect(result.code).not.toBe(0);
      expect(output).toContain("DURABLE_PERSISTENCE_REQUIRED");
      expect(output).toContain(service);
      expect(output).toContain(variable);
    }, 40_000);
  });
});
