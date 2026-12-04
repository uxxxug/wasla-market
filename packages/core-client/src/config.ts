/**
 * Environment wiring. Secrets come from the environment only; none has a
 * default, and a missing one refuses to build the client (never a stub).
 *
 *   WASLA_CORE_URL              https base URL of Core
 *   WASLA_CORE_SERVICE_TOKEN    Market's Core service credential
 *   WASLA_CORE_WEBHOOK_SECRET   signing secret of Market's core.* subscriptions
 *   WASLA_CORE_TIMEOUT_MS       optional, default 5000
 *
 * Status: Active
 */
import { readIntEnv } from "@wasla/config";

import { CoreClient } from "./client.js";
import { CoreClientConfigError } from "./errors.js";

export function coreClientFromEnv(env: NodeJS.ProcessEnv = process.env): CoreClient {
  const baseUrl = env.WASLA_CORE_URL;
  const serviceToken = env.WASLA_CORE_SERVICE_TOKEN;
  if (!baseUrl) throw new CoreClientConfigError("WASLA_CORE_URL is not set");
  if (!serviceToken) throw new CoreClientConfigError("WASLA_CORE_SERVICE_TOKEN is not set");
  const timeout = env.WASLA_CORE_TIMEOUT_MS ? readIntEnv(env, "WASLA_CORE_TIMEOUT_MS", { min: 1 }) : undefined;
  return new CoreClient({
    baseUrl,
    serviceToken,
    timeoutMs: timeout,
    allowInsecureHttp: env.WASLA_CORE_ALLOW_INSECURE_HTTP === "1" && env.NODE_ENV !== "production",
  });
}

export function coreWebhookSecretFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.WASLA_CORE_WEBHOOK_SECRET;
  if (!s || s.length < 32) throw new CoreClientConfigError("WASLA_CORE_WEBHOOK_SECRET must be set (>= 32 chars)");
  return s;
}
