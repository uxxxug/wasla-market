/**
 * تقييماتُ العملاءِ للمتاجر فوق Postgres وعبر حدِّ Fastify الحقيقيّ (ADR-078 · CLM-0760 · M5-16).
 *
 * ما يُثبته هذا الملفُّ وحدَه:
 *  - المُقيِّمُ من `obo` الرمز: تعديلُ تقييمِ غيرِه `404`، وتقييمٌ بلا `obo` يُرفض قبل المخزن؛
 *  - تقييمٌ نشطٌ واحدٌ لكلِّ عميلٍ في كلِّ متجر — حتى في سباقٍ متزامن (القيدُ في القاعدة)؛
 *  - المالكُ وطاقمُه النشطُ لا يقيّمون متجرَهم، ولا تقييمَ لمتجرٍ غيرِ معتمَد؛
 *  - المدّةُ: غيرُ مضبوطةٍ ⇒ التعديلُ الذاتيُّ مُعطَّل؛ مضبوطةٌ ⇒ يُقبل داخلها ويُرفض بعدها
 *    بـ`window_closed_at`، والمسارُ الإداريُّ يمرّ بعدها بسببٍ من القائمة؛
 *  - التعارضُ بـ`expected_revision` — كاتبان متزامنان: واحدٌ يمرّ والثاني `409` بلا كتابةٍ ثانية؛
 *  - السجلُّ الإلحاقيُّ يحفظ النصَّ السابقَ والفاعلَ وسببَه؛
 *  - إشاراتُ CORE: تُكتب فقط مع موضوعٍ ومستأجر، والتعديلُ = سحبُ المرجعِ القديمِ ثمّ تقييمُ الجديد،
 *    والمُرحِّلُ يحفظ الترتيبَ لكلِّ تقييمٍ ويُميت الرفضَ الدائمَ ويُعيد العابر.
 *
 * حدٌّ مُعلَن: CORE هنا مُرسِلٌ بديلٌ في العمليّة. الإرسالُ الحقيقيُّ إلى `POST /v1/events`
 * وقبولُ CORE للغلافين مُثبَتٌ في `core-e2e` بالبانيَين نفسيهما — لا يُدّعى هنا تكاملٌ إنتاجيّ.
 */
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { InMemoryServiceTokenReplayGuard } from "@wasla/service-auth";

import { MarketplaceCatalogService } from "../app/catalog.js";
import { MarketplaceCustomerReviewService } from "../app/customer-reviews.js";
import { MarketplaceProductService } from "../app/products.js";
import { ReviewSignalRelay, type ReviewSignalSendOutcome } from "../app/review-signal-relay.js";
import { MarketplaceStoreService } from "../app/stores.js";
import type { CoreReviewSignalRecord } from "../db/customer-reviews.js";
import { MarketplaceUnitOfWork } from "../db/unit-of-work.js";
import type { Clock } from "../domain/time.js";
import { createMarketplaceApp } from "../http/app.js";
import { reviewSignalEnvelope } from "../http/core-review-signal-sender.js";
import { ALL_MARKETPLACE_SCOPES, createTestKeyRegistry, signFor } from "./service-identity-support.js";
import { MEMBER, MODERATOR, OTHER_OWNER, OWNER, PG_ENABLED, resetData, seedLeafCategory, setupPostgres, type PgFixture } from "./pg-harness.js";

const CATEGORY = "electronics-phones";
const SLUG = "jeddah-dates";
const CUSTOMER = "WS-2000000001";
const CUSTOMER_2 = "WS-2000000002";
const ADMIN = "WS-9000000009";
const CORE_OWNER = "11111111-1111-4111-8111-111111111111";
const ORG = "e83f50cc-5808-4873-b58a-722cc3f58070";

class MovableClock implements Clock {
  constructor(private current: string) {}
  now(): string {
    return this.current;
  }
  set(iso: string): void {
    this.current = iso;
  }
}

let keySeed = 0;
const idemKey = () => `idem-cr-${String(++keySeed).padStart(8, "0")}`;

describe.skipIf(!PG_ENABLED)("ADR-078 · تقييماتُ العملاءِ فوق Postgres", () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let keys: ReturnType<typeof createTestKeyRegistry>;
  let clock: MovableClock;
  let uow: MarketplaceUnitOfWork;

  beforeAll(async () => {
    pg = await setupPostgres();
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await pg?.close();
  });

  async function build(config: { windowHours?: number; organization?: string } = {}): Promise<void> {
    await resetData(pg.pool);
    await seedLeafCategory(pg.stores, CATEGORY);
    clock = new MovableClock("2026-06-01T00:00:00.000Z");
    uow = new MarketplaceUnitOfWork(pg.db);
    const deps = { uow, clock };
    keys = createTestKeyRegistry();
    app = createMarketplaceApp({
      mode: "postgres",
      services: {
        stores: new MarketplaceStoreService(deps),
        products: new MarketplaceProductService(deps),
        catalog: new MarketplaceCatalogService(deps),
        customerReviews: new MarketplaceCustomerReviewService({
          ...deps,
          ...(config.windowHours === undefined ? {} : { reviewRevisionWindowHours: config.windowHours }),
          ...(config.organization === undefined ? {} : { coreOrganizationId: config.organization }),
        }),
      },
      serviceIdentity: { keys, replayGuard: new InMemoryServiceTokenReplayGuard() },
    });
    await app.ready();
  }

  async function call(
    method: "GET" | "POST",
    url: string,
    opts: { obo?: string; body?: unknown; scopes?: readonly string[]; key?: string } = {},
  ): Promise<LightMyRequestResponse> {
    return await app.inject({
      method,
      url,
      headers: {
        ...signFor(method, url, {
          keys,
          serviceName: "partner-bot",
          ...(opts.obo === undefined ? {} : { onBehalfOfPublicId: opts.obo }),
          ...(opts.scopes === undefined ? {} : { scopes: opts.scopes }),
        }),
        ...(method === "POST" ? { "idempotency-key": opts.key ?? idemKey(), "content-type": "application/json" } : {}),
      },
      ...(opts.body === undefined ? {} : { payload: JSON.stringify(opts.body) }),
    });
  }

  async function approvedStore(opts: { coreOwner?: string } = {}): Promise<void> {
    const registered = await call("POST", "/stores", {
      obo: OWNER,
      body: { owner_public_id: OWNER, store_slug: SLUG, title_ar: "تمور جدة", category_slug: CATEGORY },
    });
    expect(registered.statusCode, registered.body).toBe(201);
    const requested = await call("POST", `/stores/${SLUG}/review-requests`, {
      obo: OWNER,
      body: { requested_by_public_id: OWNER },
    });
    expect(requested.statusCode, requested.body).toBe(201);
    const decided = await call("POST", `/stores/${SLUG}/decisions`, {
      body: { decision: "approved", actor_type: "moderator", actor_public_id: MODERATOR },
    });
    expect(decided.statusCode, decided.body).toBe(201);
    if (opts.coreOwner !== undefined) {
      // الربطُ بـCORE يمرّ في مسارِه المُثبَتِ بالتحقّق (core-owner-http)؛ هنا نكتبه مباشرةً لأنّ
      // موضوعَ هذا الملفِّ لقطةُ المالكِ لحظةَ التقييم لا التحقّقُ من الهويّة.
      await pg.pool.query(`UPDATE stores SET core_owner_identity_id = $1 WHERE slug = $2`, [opts.coreOwner, SLUG]);
    }
  }

  async function submit(obo = CUSTOMER, body: unknown = { rating: 4, body: "تمرٌ ممتاز" }, key?: string) {
    return await call("POST", `/stores/${SLUG}/customer-reviews`, { obo, body, ...(key === undefined ? {} : { key }) });
  }

  async function signals(): Promise<ReadonlyArray<{ event_type: string; review_reference: string; status: string; organization_id: string; payload: Record<string, unknown> }>> {
    const { rows } = await pg.pool.query(
      `SELECT event_type, review_reference, status, organization_id::text AS organization_id, payload
         FROM customer_review_core_signals ORDER BY signal_sequence`,
    );
    return rows;
  }

  // --- الإنشاء -----------------------------------------------------------------

  it("يُنشئ تقييماً من `obo` ويُعيده؛ والإعادةُ بنفسِ المفتاحِ تُعيد الجوابَ المحفوظ بلا صفٍّ ثانٍ", async () => {
    await build();
    await approvedStore();
    const key = idemKey();
    const first = await submit(CUSTOMER, { rating: 5, body: "رائع" }, key);
    expect(first.statusCode, first.body).toBe(201);
    const review = first.json();
    expect(review).toMatchObject({ reviewer_public_id: CUSTOMER, rating: 5, body: "رائع", status: "active", revision: 1, revised_at: null, retracted_at: null });
    const replay = await submit(CUSTOMER, { rating: 5, body: "رائع" }, key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(review);
    const { rows } = await pg.pool.query(`SELECT count(*)::int AS n FROM customer_reviews`);
    expect(rows[0].n).toBe(1);
  });

  it("تقييمٌ نشطٌ ثانٍ للعميلِ نفسِه `409 CUSTOMER_REVIEW_ALREADY_EXISTS` — وفي سباقٍ متزامنٍ يمرّ واحدٌ فقط", async () => {
    await build();
    await approvedStore();
    const results = await Promise.all([submit(), submit(), submit(), submit()]);
    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 409, 409, 409]);
    for (const r of results.filter((x) => x.statusCode === 409)) expect(r.json().error.code).toBe("CUSTOMER_REVIEW_ALREADY_EXISTS");
    const { rows } = await pg.pool.query(`SELECT count(*)::int AS n FROM customer_reviews`);
    expect(rows[0].n).toBe(1);
  });

  it("المالكُ وعضوُ الطاقمِ النشطُ `422 CUSTOMER_REVIEW_SELF_REVIEW`؛ ومالكُ متجرٍ آخرَ يُقيِّم", async () => {
    await build();
    await approvedStore();
    const added = await call("POST", `/stores/${SLUG}/staff`, {
      obo: OWNER,
      body: { member_public_id: MEMBER, role: "staff", added_by_public_id: OWNER },
    });
    expect(added.statusCode, added.body).toBe(201);
    for (const actor of [OWNER, MEMBER]) {
      const res = await submit(actor);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe("CUSTOMER_REVIEW_SELF_REVIEW");
    }
    const outsider = await call("POST", `/stores/${SLUG}/customer-reviews`, { obo: OTHER_OWNER, body: { rating: 3 } });
    expect(outsider.statusCode, outsider.body).toBe(201);
  });

  it("متجرٌ غيرُ معتمَدٍ لا يُقيَّم (`STORE_NOT_APPROVED`) ومتجرٌ مجهولٌ `404`", async () => {
    await build();
    const registered = await call("POST", "/stores", {
      obo: OWNER,
      body: { owner_public_id: OWNER, store_slug: SLUG, title_ar: "تمور جدة", category_slug: CATEGORY },
    });
    expect(registered.statusCode).toBe(201);
    const draft = await submit();
    expect(draft.statusCode, draft.body).toBe(422);
    expect(draft.json().error.code).toBe("STORE_NOT_APPROVED");
    const unknown = await call("POST", `/stores/nowhere-store/customer-reviews`, { obo: CUSTOMER, body: { rating: 3 } });
    expect(unknown.statusCode).toBe(404);
  });

  it("الحدّ: نجومٌ خارجَ 1..5 ونصٌّ فوق 2000 ومفتاحٌ زائدٌ `400`؛ وبلا `obo` يُرفض قبل المخزن؛ وبلا صلاحيّةٍ `403`", async () => {
    await build();
    await approvedStore();
    for (const body of [{ rating: 0 }, { rating: 6 }, { rating: 4.5 }, { rating: 4, body: "x".repeat(2001) }, { rating: 4, reviewer_public_id: CUSTOMER }]) {
      const res = await submit(CUSTOMER, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    const anonymous = await call("POST", `/stores/${SLUG}/customer-reviews`, { body: { rating: 4 } });
    expect([400, 401, 403]).toContain(anonymous.statusCode);
    const noScope = await call("POST", `/stores/${SLUG}/customer-reviews`, {
      obo: CUSTOMER,
      body: { rating: 4 },
      scopes: ALL_MARKETPLACE_SCOPES.filter((s) => s !== "marketplace:customer-review:write"),
    });
    expect(noScope.statusCode).toBe(403);
    const { rows } = await pg.pool.query(`SELECT count(*)::int AS n FROM customer_reviews`);
    expect(rows[0].n).toBe(0);
  });

  // --- المدّة والتعديل ----------------------------------------------------------

  it("بلا مدّةٍ مضبوطةٍ التعديلُ والسحبُ الذاتيّان `422 CUSTOMER_REVIEW_REVISION_DISABLED`", async () => {
    await build();
    await approvedStore();
    const review = (await submit()).json();
    const amend = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 1, rating: 2 },
    });
    expect(amend.statusCode, amend.body).toBe(422);
    expect(amend.json().error.code).toBe("CUSTOMER_REVIEW_REVISION_DISABLED");
    const retract = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/retract`, {
      obo: CUSTOMER,
      body: { expected_revision: 1 },
    });
    expect(retract.json().error.code).toBe("CUSTOMER_REVIEW_REVISION_DISABLED");
  });

  it("داخلَ المدّةِ يُعدَّل ويُسجَّل النصُّ السابق؛ وبعدها `422 WINDOW_CLOSED` مع `window_closed_at`", async () => {
    await build({ windowHours: 72 });
    await approvedStore();
    const review = (await submit(CUSTOMER, { rating: 4, body: "جيّد" })).json();
    clock.set("2026-06-03T23:59:59.000Z");
    const amended = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 1, rating: 2, body: "تغيّر رأيي" },
    });
    expect(amended.statusCode, amended.body).toBe(200);
    expect(amended.json()).toMatchObject({ rating: 2, body: "تغيّر رأيي", revision: 2, revised_at: "2026-06-03T23:59:59.000Z" });

    clock.set("2026-06-04T00:00:00.000Z");
    const late = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 2, rating: 3 },
    });
    expect(late.statusCode, late.body).toBe(422);
    expect(late.json().error.code).toBe("CUSTOMER_REVIEW_REVISION_WINDOW_CLOSED");
    expect(late.json().error.details).toMatchObject({ window_hours: 72, window_closed_at: "2026-06-04T00:00:00.000Z" });

    const revisions = await call("GET", `/stores/${SLUG}/customer-reviews/${review.review_id}/revisions`);
    expect(revisions.statusCode, revisions.body).toBe(200);
    expect(revisions.json().revisions).toEqual([
      expect.objectContaining({
        revision: 2,
        action: "amended",
        actor_type: "reviewer",
        actor_public_id: CUSTOMER,
        admin_reason_code: null,
        previous_rating: 4,
        new_rating: 2,
        previous_body: "جيّد",
        new_body: "تغيّر رأيي",
      }),
    ]);
  });

  it("تقييمُ غيرِك `404`؛ والمراجعةُ القديمةُ `409 REVISION_STALE` بـ`current_revision`؛ وتعديلٌ بلا تغييرٍ `400`", async () => {
    await build({ windowHours: 72 });
    await approvedStore();
    const review = (await submit(CUSTOMER, { rating: 4 })).json();
    const foreign = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER_2,
      body: { expected_revision: 1, rating: 1 },
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe("CUSTOMER_REVIEW_NOT_FOUND");
    const noop = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 1, rating: 4 },
    });
    expect(noop.statusCode).toBe(400);
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, { obo: CUSTOMER, body: { expected_revision: 1, rating: 3 } })).statusCode).toBe(200);
    const stale = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 1, rating: 5 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatchObject({ code: "CUSTOMER_REVIEW_REVISION_STALE", details: { current_revision: 2 } });
    const badId = await call("POST", `/stores/${SLUG}/customer-reviews/not-a-uuid/amend`, { obo: CUSTOMER, body: { expected_revision: 1, rating: 5 } });
    expect(badId.statusCode).toBe(400);
  });

  it("كاتبان متزامنان على المراجعةِ نفسِها: واحدٌ يمرّ والآخرُ `409` — ولا صفَّين في السجلّ", async () => {
    await build({ windowHours: 72 });
    await approvedStore();
    const review = (await submit(CUSTOMER, { rating: 4 })).json();
    const url = `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`;
    const results = await Promise.all([
      call("POST", url, { obo: CUSTOMER, body: { expected_revision: 1, rating: 1 } }),
      call("POST", url, { obo: CUSTOMER, body: { expected_revision: 1, rating: 2 } }),
      call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/retract`, { obo: CUSTOMER, body: { expected_revision: 1 } }),
    ]);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(2);
    const { rows } = await pg.pool.query(`SELECT count(*)::int AS n FROM customer_review_revisions`);
    expect(rows[0].n).toBe(1);
  });

  it("السحبُ نهائيّ: كلُّ فعلٍ بعده `409 CUSTOMER_REVIEW_RETRACTED`، والعميلُ يستطيع تقييماً جديداً", async () => {
    await build({ windowHours: 72 });
    await approvedStore();
    const review = (await submit()).json();
    const retracted = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/retract`, {
      obo: CUSTOMER,
      body: { expected_revision: 1 },
    });
    expect(retracted.statusCode, retracted.body).toBe(200);
    expect(retracted.json()).toMatchObject({ status: "retracted", revision: 2, retracted_at: "2026-06-01T00:00:00.000Z" });
    const again = await call("POST", `/stores/${SLUG}/customer-reviews/${review.review_id}/amend`, {
      obo: CUSTOMER,
      body: { expected_revision: 2, rating: 1 },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("CUSTOMER_REVIEW_RETRACTED");
    expect((await submit(CUSTOMER, { rating: 2 })).statusCode).toBe(201);
    const active = await call("GET", `/stores/${SLUG}/customer-reviews?status=active`);
    expect(active.json().reviews).toHaveLength(1);
    const all = await call("GET", `/stores/${SLUG}/customer-reviews`);
    expect(all.json().reviews).toHaveLength(2);
  });

  // --- المسار الإداري -----------------------------------------------------------

  it("المسارُ الإداريُّ يمرّ بعد المدّةِ بسببٍ من القائمة، ويُسجَّل `actor_type=admin` وسببُه؛ وبلا صلاحيّةِ الاعتدالِ `403`", async () => {
    await build({ windowHours: 24 });
    await approvedStore();
    const review = (await submit(CUSTOMER, { rating: 1, body: "كلامٌ مسيء" })).json();
    clock.set("2026-06-10T00:00:00.000Z");
    const url = `/stores/${SLUG}/customer-reviews/${review.review_id}/admin-revisions`;
    const denied = await call("POST", url, {
      obo: ADMIN,
      body: { action: "retracted", expected_revision: 1, reason_code: "abusive_content" },
      scopes: ALL_MARKETPLACE_SCOPES.filter((s) => s !== "marketplace:customer-review:moderate"),
    });
    expect(denied.statusCode).toBe(403);
    const badReason = await call("POST", url, { obo: ADMIN, body: { action: "retracted", expected_revision: 1, reason_code: "because" } });
    expect(badReason.statusCode).toBe(400);
    const withRating = await call("POST", url, { obo: ADMIN, body: { action: "retracted", expected_revision: 1, reason_code: "abusive_content", rating: 3 } });
    expect(withRating.statusCode).toBe(400);
    const ok = await call("POST", url, { obo: ADMIN, body: { action: "retracted", expected_revision: 1, reason_code: "abusive_content" } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe("retracted");
    const revisions = (await call("GET", `/stores/${SLUG}/customer-reviews/${review.review_id}/revisions`)).json().revisions;
    expect(revisions).toEqual([
      expect.objectContaining({ action: "retracted", actor_type: "admin", actor_public_id: ADMIN, admin_reason_code: "abusive_content", previous_rating: 1, new_rating: null, previous_body: "كلامٌ مسيء", new_body: null }),
    ]);
    const readNoScope = await call("GET", `/stores/${SLUG}/customer-reviews/${review.review_id}/revisions`, {
      scopes: ALL_MARKETPLACE_SCOPES.filter((s) => s !== "marketplace:customer-review:moderate"),
    });
    expect(readNoScope.statusCode).toBe(403);
  });

  it("تعديلٌ إداريٌّ يتطلّب النجوم ويعمل حتى مع مدّةٍ غيرِ مضبوطة", async () => {
    await build();
    await approvedStore();
    const review = (await submit(CUSTOMER, { rating: 2, body: "رقم جوالي 05xxxxxxxx" })).json();
    const url = `/stores/${SLUG}/customer-reviews/${review.review_id}/admin-revisions`;
    expect((await call("POST", url, { obo: ADMIN, body: { action: "amended", expected_revision: 1, reason_code: "data_correction" } })).statusCode).toBe(400);
    const ok = await call("POST", url, { obo: ADMIN, body: { action: "amended", expected_revision: 1, reason_code: "data_correction", rating: 2, body: "[حُذفت بياناتٌ شخصيّة]" } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ rating: 2, body: "[حُذفت بياناتٌ شخصيّة]", revision: 2 });
  });

  // --- القراءة ------------------------------------------------------------------

  it("القائمةُ بترقيمٍ ثابت: الأحدثُ أوّلاً، والصفحةُ الثانيةُ لا تكرّر ولا تُسقط، والموضعُ المشوّهُ `400`", async () => {
    await build();
    await approvedStore();
    const reviewers = ["WS-3000000001", "WS-3000000002", "WS-3000000003", "WS-3000000004", "WS-3000000005"];
    for (const [index, reviewer] of reviewers.entries()) {
      clock.set(`2026-06-0${index + 1}T00:00:00.000Z`);
      expect((await submit(reviewer, { rating: (index % 5) + 1 })).statusCode).toBe(201);
    }
    const first = (await call("GET", `/stores/${SLUG}/customer-reviews?limit=2`)).json();
    expect(first.reviews.map((r: { reviewer_public_id: string }) => r.reviewer_public_id)).toEqual(["WS-3000000005", "WS-3000000004"]);
    const seen = [...first.reviews];
    let cursor: string | null = first.next_cursor;
    while (cursor !== null) {
      const page = (await call("GET", `/stores/${SLUG}/customer-reviews?limit=2&cursor=${encodeURIComponent(cursor)}`)).json();
      seen.push(...page.reviews);
      cursor = page.next_cursor;
    }
    expect(seen.map((r) => r.reviewer_public_id)).toEqual([...reviewers].reverse());
    expect((await call("GET", `/stores/${SLUG}/customer-reviews?cursor=%%%`)).statusCode).toBe(400);
    expect((await call("GET", `/stores/${SLUG}/customer-reviews?status=deleted`)).statusCode).toBe(400);
    expect((await call("GET", `/stores/${SLUG}/customer-reviews?sort=rating`)).statusCode).toBe(400);
  });

  // --- إشاراتُ CORE والمُرحِّل --------------------------------------------------

  it("بلا مالكٍ مربوطٍ في CORE أو بلا مستأجرٍ مضبوطٍ لا تُكتب إشارة", async () => {
    await build({ organization: ORG });
    await approvedStore();
    expect((await submit()).statusCode).toBe(201);
    expect(await signals()).toHaveLength(0);

    await build({ windowHours: 72 });
    await approvedStore({ coreOwner: CORE_OWNER });
    expect((await submit()).statusCode).toBe(201);
    expect(await signals()).toHaveLength(0);
  });

  it("الإنشاءُ يكتب `rated`، والتعديلُ يكتب `retracted` للمرجعِ القديمِ ثمّ `rated` للجديد، والسحبُ `retracted` — بحمولاتٍ يقبلها بانيا الغلاف", async () => {
    await build({ windowHours: 72, organization: ORG });
    await approvedStore({ coreOwner: CORE_OWNER });
    const review = (await submit(CUSTOMER, { rating: 4, body: "نصٌّ لا يغادر Market" })).json();
    const id = review.review_id as string;
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${id}/amend`, { obo: CUSTOMER, body: { expected_revision: 1, rating: 2 } })).statusCode).toBe(200);
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${id}/retract`, { obo: CUSTOMER, body: { expected_revision: 2 } })).statusCode).toBe(200);
    const rows = await signals();
    expect(rows.map((r) => [r.event_type, r.review_reference])).toEqual([
      ["market.review.rated", `${id}:1`],
      ["market.review.retracted", `${id}:1`],
      ["market.review.rated", `${id}:2`],
      ["market.review.retracted", `${id}:2`],
    ]);
    expect(rows.every((r) => r.organization_id === ORG && r.status === "pending")).toBe(true);
    expect(rows[0]?.payload).toEqual({
      review_reference: `${id}:1`,
      organization_id: ORG,
      subject_type: "identity",
      subject_id: CORE_OWNER,
      rating: 4,
      rated_at: "2026-06-01T00:00:00.000Z",
    });
    expect(JSON.stringify(rows)).not.toContain("نصٌّ لا يغادر Market");
    expect(rows[1]?.payload["reason"]).toBe("reviewer_superseded_by_amendment");
    expect(rows[3]?.payload["reason"]).toBe("reviewer_retracted");
    // كلُّ صفٍّ يُبنى غلافاً صالحاً بالبانيَين المنشورَين، بمُعرِّفِ حدثِ الصفِّ نفسِه.
    const claimed = await uow.read(async ({ stores }) => await stores.customerReviews.listSignals(id));
    for (const signal of claimed) {
      const envelope = reviewSignalEnvelope(signal);
      expect(envelope.event_id).toBe(signal.eventId);
      expect(envelope.event_type).toBe(signal.eventType);
    }
  });

  it("المُرحِّلُ يحفظ الترتيبَ لكلِّ تقييم: العابرُ يُعاد بتراجعٍ، والدائمُ يُميت ويوقف ما بعده لتقييمِه وحدَه", async () => {
    await build({ windowHours: 72, organization: ORG });
    await approvedStore({ coreOwner: CORE_OWNER });
    const a = (await submit(CUSTOMER, { rating: 4 })).json().review_id as string;
    const b = (await submit(CUSTOMER_2, { rating: 5 })).json().review_id as string;
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${a}/amend`, { obo: CUSTOMER, body: { expected_revision: 1, rating: 1 } })).statusCode).toBe(200);
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${b}/retract`, { obo: CUSTOMER_2, body: { expected_revision: 1 } })).statusCode).toBe(200);

    const sent: string[] = [];
    let mode: "transient-a" | "permanent-a" | "ok" = "transient-a";
    const sender = {
      async send(signal: CoreReviewSignalRecord): Promise<ReviewSignalSendOutcome> {
        if (signal.reviewId === a && mode === "transient-a") return { kind: "transient", error: "core 503" };
        if (signal.reviewId === a && mode === "permanent-a") return { kind: "permanent", error: "core 422 invalid" };
        sent.push(`${signal.eventType}@${signal.reviewReference}`);
        return { kind: "accepted" };
      },
    };
    const relay = new ReviewSignalRelay({ uow, clock, sender, batchSize: 10, baseDelaySeconds: 30 });

    // الدفعة 1: إشارةُ A الأولى عابرةٌ فتُعاد؛ B تُرسَل كاملةً بالترتيب، وما بعد A الأولى لا يُحجز.
    const firstRun = await relay.drain();
    expect(firstRun.retried).toBe(1);
    expect(sent).toEqual([`market.review.rated@${b}:1`, `market.review.retracted@${b}:1`]);
    const { rows: retryRows } = await pg.pool.query(
      `SELECT attempts, next_attempt_at, last_error FROM customer_review_core_signals WHERE review_reference = $1 AND event_type = 'market.review.rated'`,
      [`${a}:1`],
    );
    expect(retryRows[0]).toMatchObject({ attempts: 1, last_error: "core 503" });
    expect(new Date(retryRows[0].next_attempt_at).toISOString()).toBe("2026-06-01T00:00:30.000Z");

    // قبل موعدِ الإعادةِ لا شيء؛ بعده تُرسَل A بالترتيب.
    expect((await relay.drain()).claimed).toBe(0);
    clock.set("2026-06-01T00:01:00.000Z");
    mode = "ok";
    await relay.drain();
    expect(sent.slice(2)).toEqual([`market.review.rated@${a}:1`, `market.review.retracted@${a}:1`, `market.review.rated@${a}:2`]);
    const statuses = (await signals()).map((r) => r.status);
    expect(statuses.every((s) => s === "submitted")).toBe(true);
  });

  it("رفضٌ دائمٌ يُميت الإشارةَ ويوقف ما بعدها لذلك التقييمِ وحدَه حتى يعالجها مُشغِّل", async () => {
    await build({ windowHours: 72, organization: ORG });
    await approvedStore({ coreOwner: CORE_OWNER });
    const a = (await submit(CUSTOMER, { rating: 4 })).json().review_id as string;
    expect((await call("POST", `/stores/${SLUG}/customer-reviews/${a}/retract`, { obo: CUSTOMER, body: { expected_revision: 1 } })).statusCode).toBe(200);
    const b = (await submit(CUSTOMER_2, { rating: 5 })).json().review_id as string;
    const sender = {
      async send(signal: CoreReviewSignalRecord): Promise<ReviewSignalSendOutcome> {
        return signal.reviewId === a ? { kind: "permanent", error: "core 422" } : { kind: "accepted" };
      },
    };
    const report = await new ReviewSignalRelay({ uow, clock, sender }).drain();
    expect(report).toMatchObject({ deadLettered: 1, submitted: 1 });
    const rows = await signals();
    expect(rows.map((r) => [r.review_reference, r.event_type, r.status])).toEqual([
      [`${a}:1`, "market.review.rated", "dead_lettered"],
      [`${a}:1`, "market.review.retracted", "pending"],
      [`${b}:1`, "market.review.rated", "submitted"],
    ]);
    clock.set("2026-07-01T00:00:00.000Z");
    expect((await new ReviewSignalRelay({ uow, clock, sender }).drain()).claimed).toBe(0);
  });
});
