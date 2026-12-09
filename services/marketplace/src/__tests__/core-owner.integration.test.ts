/**
 * D-STORE-IDENTITY: a store is a Market entity owned by a CORE identity.
 *
 * What this file proves, on a real database:
 *
 *  1. a store can be registered with a CORE owner, and the reference is stored
 *     as given — Market keeps no name, address or role;
 *  2. an identity CORE does not confirm is refused before any row is written;
 *  3. a deployment with no CORE directory refuses to link rather than guess;
 *  4. re-linking is a transfer and `null` is a revocation — both persist;
 *  5. the link is not the commercial owner: `owner_public_id` is unchanged, so
 *     clearing the CORE link never changes who owns the store in Market.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MarketplaceStoreService } from "../app/stores.js";
import type { CoreIdentityDirectory } from "../app/context.js";
import { MarketplaceUnitOfWork } from "../db/unit-of-work.js";
import {
  OWNER,
  PG_ENABLED,
  resetData,
  seedLeafCategory,
  setupPostgres,
  type PgFixture,
} from "./pg-harness.js";
import { systemClock } from "../app/runtime.js";

const ACTIVE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const activeDirectory: CoreIdentityDirectory = {
  async verify(identityId) {
    return identityId === ACTIVE || identityId === OTHER ? "active" : "unknown";
  },
};

const unavailableDirectory: CoreIdentityDirectory = {
  async verify() {
    throw new Error("core is down");
  },
};

function envelope<T>(routeKey: string, key: string) {
  return {
    key,
    routeKey,
    // طلبيّةُ التفرّدِ تُخزَّنُ بصمةً: sha256 ستّةٌ وستّونَ حرفاً (لا نصٌّ حرّ).
    requestHash: createHash("sha256").update(key).digest("hex"),
    present: (outcome: T) => ({ responseStatus: 201, responseBody: outcome as unknown }),
  };
}

describe.runIf(PG_ENABLED)("CORE store ownership (D-STORE-IDENTITY)", () => {
  let pg: PgFixture;
  let categorySlug: string;

  beforeAll(async () => {
    pg = await setupPostgres();
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    await resetData(pg.pool);
    await seedLeafCategory(pg.stores);
    categorySlug = "electronics-phones";
  });

  function service(directory?: CoreIdentityDirectory): MarketplaceStoreService {
    const deps = { uow: new MarketplaceUnitOfWork(pg.db), clock: systemClock, ...(directory ? { coreIdentities: directory } : {}) };
    return new MarketplaceStoreService(deps);
  }

  function input(slug: string, coreOwnerIdentityId?: string) {
    return {
      ownerPublicId: OWNER,
      storeSlug: slug,
      titleAr: "متجرُ تمورِ المدينة",
      categorySlug,
      ...(coreOwnerIdentityId === undefined ? {} : { coreOwnerIdentityId }),
    };
  }

  it("stores the CORE owner reference given at registration", async () => {
    const stores = service(activeDirectory);
    const store = await stores.registerStore(
      input("dates-one", ACTIVE),
      envelope("store.register", "core-owner-key-1"),
    );
    expect(store.coreOwnerIdentityId).toBe(ACTIVE);
    // The commercial owner is Market's own id and is not replaced by the link.
    expect(store.ownerPublicId).toBe(OWNER);
  });

  it("refuses an identity CORE does not confirm, and writes no store", async () => {
    const stores = service(activeDirectory);
    await expect(
      stores.registerStore(input("dates-two", "33333333-3333-4333-8333-333333333333"), envelope("store.register", "core-owner-key-2")),
    ).rejects.toMatchObject({ code: "MARKETPLACE_VALIDATION_FAILED" });
    await expect(stores.getStore("dates-two")).rejects.toMatchObject({ code: "STORE_NOT_FOUND" });
  });

  it("refuses to link when no CORE directory is configured (fail closed)", async () => {
    const stores = service();
    await expect(
      stores.registerStore(input("dates-three", ACTIVE), envelope("store.register", "core-owner-key-3")),
    ).rejects.toMatchObject({ code: "MARKETPLACE_UNAVAILABLE" });
  });

  it("refuses when CORE is unreachable rather than dropping the link", async () => {
    const stores = service(unavailableDirectory);
    await expect(
      stores.registerStore(input("dates-four", ACTIVE), envelope("store.register", "core-owner-key-4")),
    ).rejects.toMatchObject({ code: "MARKETPLACE_UNAVAILABLE" });
  });

  it("transfers the link to another CORE identity", async () => {
    const stores = service(activeDirectory);
    await stores.registerStore(input("dates-five", ACTIVE), envelope("store.register", "core-owner-key-5"));
    const transferred = await stores.linkCoreOwner({ storeSlug: "dates-five", coreOwnerIdentityId: OTHER });
    expect(transferred.coreOwnerIdentityId).toBe(OTHER);
    expect((await stores.getStore("dates-five")).coreOwnerIdentityId).toBe(OTHER);
  });

  it("revokes the link with null and keeps the commercial owner", async () => {
    const stores = service(activeDirectory);
    await stores.registerStore(input("dates-six", ACTIVE), envelope("store.register", "core-owner-key-6"));
    const revoked = await stores.linkCoreOwner({ storeSlug: "dates-six", coreOwnerIdentityId: null });
    expect(revoked.coreOwnerIdentityId).toBeUndefined();
    expect(revoked.ownerPublicId).toBe(OWNER);
    expect((await stores.getStore("dates-six")).coreOwnerIdentityId).toBeUndefined();
  });

  it("refuses to transfer to an identity CORE does not confirm", async () => {
    const stores = service(activeDirectory);
    await stores.registerStore(input("dates-seven", ACTIVE), envelope("store.register", "core-owner-key-7"));
    await expect(
      stores.linkCoreOwner({ storeSlug: "dates-seven", coreOwnerIdentityId: "44444444-4444-4444-8444-444444444444" }),
    ).rejects.toMatchObject({ code: "MARKETPLACE_VALIDATION_FAILED" });
    expect((await stores.getStore("dates-seven")).coreOwnerIdentityId).toBe(ACTIVE);
  });
});
