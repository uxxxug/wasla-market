/**
 * D-STORE-IDENTITY over HTTP: `PUT /stores/:storeSlug/core-owner` and the
 * `core_owner_identity_id` field of `POST /stores`, on a real database, through
 * the real Fastify boundary (service-token signature + ADR-060 user assertion).
 *
 * What only this file proves:
 *  - the route is reachable with the declared scope and answers the wire shape;
 *  - an ownership change without a verified end user is refused in every
 *    assertion mode, `off` and `observe` included (400 naming the header);
 *  - a verified user who is not the store's owner gets 404, never 200;
 *  - an unsigned call is 401 and a call without `marketplace:store:write` is 403;
 *  - a body that is not `{core_owner_identity_id: uuid|null}` is 400;
 *  - CORE refusing or being unreachable maps to 400 / 503 and writes nothing.
 *
 * Limit, stated: the CORE directory here is an in-process double. The real CORE
 * read (`GET /v1/identities/{id}` with a service credential) is proven by
 * `packages/core-client/src/__tests__/core.integration.test.ts` in `core-e2e`.
 */
import { generateKeyPairSync } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  InMemoryServiceTokenReplayGuard,
  USER_ASSERTION_HEADER,
  userAssertionPublicKeysFromEnv,
} from "@wasla/service-auth";
import { mintUserAssertion, userAssertionSigningKey, type UserAssertionSigningKey } from "@wasla/service-auth/user-assertion";

import { MarketplaceCatalogService } from "../app/catalog.js";
import { MarketplaceCustomerReviewService } from "../app/customer-reviews.js";
import type { CoreIdentityDirectory } from "../app/context.js";
import { MarketplaceProductService } from "../app/products.js";
import { MarketplaceStoreService } from "../app/stores.js";
import { MarketplaceUnitOfWork } from "../db/unit-of-work.js";
import type { Clock } from "../domain/time.js";
import { createMarketplaceApp } from "../http/app.js";
import { createTestKeyRegistry, signFor, ALL_MARKETPLACE_SCOPES } from "./service-identity-support.js";
import { OTHER_OWNER, OWNER, PG_ENABLED, resetData, seedLeafCategory, setupPostgres, type PgFixture } from "./pg-harness.js";

const fixedClock: Clock = { now: () => "2026-06-01T00:00:00.000Z" };
const CATEGORY = "electronics-phones";
const SLUG = "jeddah-dates";
const ACTIVE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const SUSPENDED = "33333333-3333-4333-8333-333333333333";
const DOWN = "44444444-4444-4444-8444-444444444444";

const directory: CoreIdentityDirectory = {
  async verify(id) {
    if (id === ACTIVE || id === OTHER) return "active";
    if (id === SUSPENDED) return "suspended";
    if (id === DOWN) throw new Error("core unreachable");
    return "unknown";
  },
};

type Mode = "off" | "observe" | "enforce";
let keySeed = 0;
const idem = () => ({ "idempotency-key": `idem-core-owner-${String(++keySeed).padStart(8, "0")}`, "content-type": "application/json" });

describe.skipIf(!PG_ENABLED)("D-STORE-IDENTITY · PUT /stores/:storeSlug/core-owner over HTTP", () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let keys: ReturnType<typeof createTestKeyRegistry>;
  let signingKey: UserAssertionSigningKey;

  beforeAll(async () => {
    pg = await setupPostgres();
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await pg?.close();
  });

  async function build(mode: Mode): Promise<void> {
    await resetData(pg.pool);
    await seedLeafCategory(pg.stores, CATEGORY);
    const deps = { uow: new MarketplaceUnitOfWork(pg.db), clock: fixedClock, coreIdentities: directory };
    keys = createTestKeyRegistry();
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    signingKey = userAssertionSigningKey("ua-test", privateKey);
    const publicKeys = userAssertionPublicKeysFromEnv({
      WASLA_USER_ASSERTION_PUBLIC_KEYS: JSON.stringify({ "ua-test": publicKey.export({ type: "spki", format: "der" }).toString("base64") }),
    });
    app = createMarketplaceApp({
      mode: "postgres",
      services: {
        stores: new MarketplaceStoreService(deps),
        products: new MarketplaceProductService(deps),
        catalog: new MarketplaceCatalogService(deps),
        customerReviews: new MarketplaceCustomerReviewService(deps),
      },
      serviceIdentity: { keys, replayGuard: new InMemoryServiceTokenReplayGuard(), userAssertion: { mode, publicKeys } },
    });
    await app.ready();
  }

  function headers(method: string, url: string, obo: string, opts: { assertionFor?: string; scopes?: readonly string[] } = {}) {
    return {
      ...signFor(method, url, { keys, serviceName: "partner-bot", onBehalfOfPublicId: obo, ...(opts.scopes ? { scopes: opts.scopes } : {}) }),
      ...(opts.assertionFor === undefined
        ? {}
        : {
            [USER_ASSERTION_HEADER]: mintUserAssertion({
              key: signingKey,
              sub: opts.assertionFor,
              act: "store_staff",
              chn: "telegram",
              via: "partner-bot",
              aud: ["marketplace"],
              now: new Date(),
            }).assertion,
          }),
    };
  }

  async function register(opts: { core?: string; assertionFor?: string } = {}): Promise<LightMyRequestResponse> {
    return await app.inject({
      method: "POST",
      url: "/stores",
      headers: { ...headers("POST", "/stores", OWNER, opts.assertionFor ? { assertionFor: opts.assertionFor } : {}), ...idem() },
      payload: {
        owner_public_id: OWNER,
        store_slug: SLUG,
        title_ar: "تمور جدة",
        category_slug: CATEGORY,
        ...(opts.core === undefined ? {} : { core_owner_identity_id: opts.core }),
      },
    });
  }

  async function put(body: unknown, opts: { obo?: string; assertionFor?: string; scopes?: readonly string[]; unsigned?: boolean } = {}) {
    const url = `/stores/${SLUG}/core-owner`;
    return await app.inject({
      method: "PUT",
      url,
      headers: {
        "content-type": "application/json",
        ...(opts.unsigned ? {} : headers("PUT", url, opts.obo ?? OWNER, { ...(opts.assertionFor ? { assertionFor: opts.assertionFor } : {}), ...(opts.scopes ? { scopes: opts.scopes } : {}) })),
      },
      payload: JSON.stringify(body),
    });
  }

  async function ownerEventCount(): Promise<number> {
    const { rows } = await pg.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM marketplace_outbox WHERE event_type = 'marketplace.store_core_owner_changed'`,
    );
    return rows[0]?.n ?? 0;
  }

  for (const mode of ["off", "observe", "enforce"] as const) {
    it(`${mode}: without a verified end user the ownership change is refused (400) and nothing is written`, async () => {
      await build(mode);
      const registered = await register(mode === "enforce" ? { assertionFor: OWNER } : {});
      expect(registered.statusCode, registered.body).toBe(201);
      const res = await put({ core_owner_identity_id: ACTIVE });
      expect(res.statusCode, res.body).toBe(mode === "enforce" ? 401 : 400);
      expect(await ownerEventCount()).toBe(0);
    });
  }

  it("enforce: owner links, transfers and revokes; each answers the stored resource and writes one event", async () => {
    await build("enforce");
    expect((await register({ assertionFor: OWNER })).statusCode).toBe(201);
    const linked = await put({ core_owner_identity_id: ACTIVE }, { assertionFor: OWNER });
    expect(linked.statusCode, linked.body).toBe(200);
    expect(linked.json().core_owner_identity_id).toBe(ACTIVE);
    const repeat = await put({ core_owner_identity_id: ACTIVE }, { assertionFor: OWNER });
    expect(repeat.statusCode, repeat.body).toBe(200);
    const moved = await put({ core_owner_identity_id: OTHER }, { assertionFor: OWNER });
    expect(moved.json().core_owner_identity_id).toBe(OTHER);
    const revoked = await put({ core_owner_identity_id: null }, { assertionFor: OWNER });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json().core_owner_identity_id).toBeNull();
    expect(revoked.json().owner_public_id).toBe(OWNER);
    expect(await ownerEventCount()).toBe(3);
  });

  it("enforce: a verified user who is not the owner gets 404 and the link is unchanged", async () => {
    await build("enforce");
    expect((await register({ assertionFor: OWNER })).statusCode).toBe(201);
    const res = await put({ core_owner_identity_id: ACTIVE }, { obo: OTHER_OWNER, assertionFor: OTHER_OWNER });
    expect(res.statusCode, res.body).toBe(404);
    expect(await ownerEventCount()).toBe(0);
  });

  it("an unsigned call is 401 and a token without marketplace:store:write is 403", async () => {
    await build("enforce");
    expect((await register({ assertionFor: OWNER })).statusCode).toBe(201);
    expect((await put({ core_owner_identity_id: ACTIVE }, { unsigned: true })).statusCode).toBe(401);
    const readOnly = ALL_MARKETPLACE_SCOPES.filter((scope) => scope !== "marketplace:store:write");
    expect((await put({ core_owner_identity_id: ACTIVE }, { assertionFor: OWNER, scopes: readOnly })).statusCode).toBe(403);
  });

  it("malformed bodies are 400: missing key, extra key, non-uuid", async () => {
    await build("enforce");
    expect((await register({ assertionFor: OWNER })).statusCode).toBe(201);
    for (const body of [{}, { core_owner_identity_id: ACTIVE, owner_public_id: OWNER }, { core_owner_identity_id: "alice" }]) {
      const res = await put(body, { assertionFor: OWNER });
      expect(res.statusCode, `${JSON.stringify(body)} → ${res.body}`).toBe(400);
    }
  });

  it("CORE says suspended → 400; CORE unreachable → 503; neither writes", async () => {
    await build("enforce");
    expect((await register({ assertionFor: OWNER, core: ACTIVE })).statusCode).toBe(201);
    const before = await ownerEventCount();
    const suspended = await put({ core_owner_identity_id: SUSPENDED }, { assertionFor: OWNER });
    expect(suspended.statusCode, suspended.body).toBe(400);
    expect(suspended.json().error.code).toBe("MARKETPLACE_VALIDATION_FAILED");
    const down = await put({ core_owner_identity_id: DOWN }, { assertionFor: OWNER });
    expect(down.statusCode, down.body).toBe(503);
    expect(await ownerEventCount()).toBe(before);
  });

  it("POST /stores with core_owner_identity_id needs a verified owner even in `off` mode", async () => {
    await build("off");
    const res = await register({ core: ACTIVE });
    expect(res.statusCode, res.body).toBe(400);
    expect(await ownerEventCount()).toBe(0);
  });
});
