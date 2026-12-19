import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

import {
  createServiceRequestSigner,
  keyRegistryFromEnv,
  userAssertionConfigFromEnv,
  type ServiceRequestSigner,
} from "@wasla/service-auth";
import { createServiceTokenReplayGuardFromEnv } from "@wasla/service-auth/replay-store";

import { MATCHING_SERVICE_PORT } from "@wasla/contracts-matching";

import { resolveDispatchPort, resolveDispatchRules } from "../config/runtime-config.js";
import { createDispatchDb } from "../infrastructure/drizzle/db.js";
import {
  createInMemoryStores,
  SequentialIdGenerator,
  StaticRulesProvider,
} from "../infrastructure/in-memory.js";
import { DISPATCH_MATCHING_SCOPES, HttpMatchingPort } from "../infrastructure/http-matching.js";
import { DISPATCH_ORDERS_SCOPES, HttpOrderEnginePort } from "../infrastructure/http-order-engine.js";
import type { Clock, DispatchDependencies, IdGenerator, MatchingPort, OrderEnginePort } from "../ports.js";
import { PostgresDispatchUnitOfWork } from "../infrastructure/drizzle/transaction.js";
import { createDirectRunner, PostgresDispatchRunner, type DispatchRunner } from "../runner.js";

import { createDispatchApp, type DispatchHealthDescriptor } from "./app.js";
import { registerMetrics, instrumentApp, addMetricsEndpoint, startTracing } from "@wasla/observability";
import { attachDatabaseHealth, refuseMemoryPersistenceInProduction } from "@wasla/resilience";

function dispatchUserAssertion(): { userAssertion?: NonNullable<ReturnType<typeof userAssertionConfigFromEnv>> } {
  const userAssertion = userAssertionConfigFromEnv(process.env);
  return userAssertion === undefined ? {} : { userAssertion };
}

class SystemClock implements Clock {
  now(): string {
    return new Date().toISOString();
  }
}

class CryptoIdGenerator implements IdGenerator {
  uuid(): string {
    return randomUUID();
  }
}

class UnavailableMatchingPort implements MatchingPort {
  async candidates(): Promise<never> {
    throw new Error("المطابقة غير مضبوطة");
  }
  async markUnavailable(): Promise<void> {
    throw new Error("المطابقة غير مضبوطة");
  }
}

class UnavailableOrderEnginePort implements OrderEnginePort {
  async registerOffer() { return { outcome: "unavailable" as const }; }
  async resolveAssignment() { return { outcome: "unavailable" as const }; }
  async transitionOrder() { return { outcome: "unavailable" as const }; }
}

interface Wiring {
  runner: DispatchRunner;
  health: DispatchHealthDescriptor;
  pool: Pool | null;
}

function rules(): StaticRulesProvider {
  return new StaticRulesProvider(resolveDispatchRules(process.env));
}

/**
 * موقّع النداءات الصادرة إلى المطابقة (M1-03).
 *
 * المفاتيح تُقرأ من البيئة بلا قيمة افتراضية: منادٍ بلا مفاتيح يُرَدّ 401 من
 * المطابقة، ويقرأ المشغّل الرد بوصفه عطل المطابقة لا نقص إعداد عنده. فالإخفاق
 * عند الإقلاع يسمّي العلة في موضعها.
 */
function matchingSigner(): ServiceRequestSigner {
  return createServiceRequestSigner({
    serviceName: "dispatch",
    audience: "matching",
    keys: keyRegistryFromEnv(process.env),
    scopes: DISPATCH_MATCHING_SCOPES,
  });
}

/**
 * موقّع النداءات الصادرة إلى محرّك الطلبات (M1-04).
 *
 * الحجة هي حجة موقّع المطابقة نفسها: المفاتيح من البيئة بلا قيمة افتراضية،
 * والجمهور `orders` لا `matching` — فرمزٌ لحدٍّ لا يُقبل على حدٍّ آخر.
 */
function ordersSigner(): ServiceRequestSigner {
  return createServiceRequestSigner({
    serviceName: "dispatch",
    audience: "orders",
    keys: keyRegistryFromEnv(process.env),
    scopes: DISPATCH_ORDERS_SCOPES,
  });
}

function productionPorts(): { matching: MatchingPort; orders: OrderEnginePort } {
  return {
    matching: new HttpMatchingPort({
      baseUrl: process.env.MATCHING_BASE_URL ?? `http://localhost:${MATCHING_SERVICE_PORT}`,
      signRequest: matchingSigner(),
    }),
    orders: new HttpOrderEnginePort({
      baseUrl: process.env.ORDERS_BASE_URL ?? "http://localhost:8087",
      signRequest: ordersSigner(),
    }),
  };
}

function buildWiring(): Wiring {
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();
  if (process.env.DATABASE_URL) {
    const { pool, db } = createDispatchDb({ connectionString: process.env.DATABASE_URL });
    const { matching, orders } = productionPorts();
    return {
      runner: new PostgresDispatchRunner(new PostgresDispatchUnitOfWork(db), { matching, orders, rules: rules(), clock, ids }),
      health: { persistence: "postgres" },
      pool,
    };
  }

  // Fail closed: memory stores are refused under NODE_ENV=production (they lose every write on restart).
  refuseMemoryPersistenceInProduction({ service: "dispatch-service", variable: "DATABASE_URL", env: process.env });
  const stores = createInMemoryStores();
  const deps: DispatchDependencies = {
    ...stores,
    matching: new UnavailableMatchingPort(),
    orders: new UnavailableOrderEnginePort(),
    rules: rules(),
    clock,
    ids: new SequentialIdGenerator(),
  };
  return { runner: createDirectRunner(deps), health: { persistence: "memory" }, pool: null };
}

async function main(): Promise<void> {
  const { runner, health, pool } = buildWiring();
  // M1-04 (الموجةُ الرابعةُ): الحدُّ مفروضٌ، والمفاتيحُ من البيئةِ بلا قيمةٍ
  // افتراضيّةٍ — فنشرٌ بلا `WASLA_SERVICE_AUTH_KEYS` يسقطُ عندَ الإقلاعِ لا
  // ومخزنُ آثارِ الإعادةِ **مشترَكٌ بينَ النسخِ** (ADR-035 · إغلاقُ
  // `RISK-0015`): يُبنى من البيئةِ فوقَ Postgres في
  // `createServiceTokenReplayGuardFromEnv`، ولا هبوطَ إلى الذاكرةِ بالسكوتِ —
  // نمطُ الذاكرةِ يُطلَبُ صراحةً ويُرفَضُ في `NODE_ENV=production`.
    // M2-08b: Start observability tracing (no-op without OTEL_EXPORTER_OTLP_ENDPOINT)
  const stopTracing = startTracing("dispatch");

  const app = createDispatchApp({
    runner,
    health,
    logger: true,
    serviceIdentity: {
      keys: keyRegistryFromEnv(process.env),
      replayGuard: createServiceTokenReplayGuardFromEnv(process.env),
      // ADR-060 P2 (CLM-0466): absent env ⇒ `off`, behaviour unchanged.
      ...dispatchUserAssertion(),
    },
  });

  // M2-08b: Wire observability — metrics middleware + /metrics endpoint
  const metrics = registerMetrics("dispatch");
  instrumentApp(app, metrics);
  addMetricsEndpoint(app, metrics);
  app.addHook("onClose", async () => { stopTracing(); });
  
  if (pool) app.addHook("onClose", async () => {
    stopTracing(); await pool.end(); });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => { void app.close().then(() => process.exit(0)); });
  }
  try {
    // RISK-0058 · ADR-059: health answers 503 with the real database state when a pool is down.
    attachDatabaseHealth(app, { paths: ["/health"], service: "dispatch" });
    await app.listen({ port: resolveDispatchPort(process.env), host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    await app.close();
    process.exit(1);
  }
}

await main();
