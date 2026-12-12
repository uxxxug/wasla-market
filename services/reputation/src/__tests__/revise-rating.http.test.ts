/**
 * HTTP for rating amendment and retraction: status codes, wire keys, who may call
 * which route, and how configuration reaches the use case. The rules themselves
 * are pinned in `revise-rating.test.ts`.
 */

import { describe, expect, it } from "vitest";

import { REPUTATION_SCOPES } from "../http/service-identity.js";
import { parseRevisionWindowHours } from "../http/revision-window.js";
import { signFor } from "./service-identity-support.js";
import {
  CUSTOMER,
  DRIVER,
  factBody,
  httpHarness,
  ratingBody,
  writeHeaders,
} from "./http-harness.js";

type Harness = ReturnType<typeof httpHarness>;

function bodyOf(response: { payload: string }): Record<string, unknown> {
  return JSON.parse(response.payload) as Record<string, unknown>;
}
function codeOf(response: { payload: string }): string {
  return (bodyOf(response) as { error: { code: string } }).error.code;
}

const ADMIN = "WS-9000000009";

async function ratedHarness(windowHours: number | null): Promise<{ h: Harness; ratingId: string }> {
  const h = httpHarness(undefined, { ratingRevisionWindowHours: windowHours });
  for (const [index, subject] of [CUSTOMER, DRIVER].entries()) {
    await h.app.inject({
      method: "POST",
      url: "/reputation/facts",
      headers: writeHeaders(`complete-key-000${index}`),
      payload: factBody({
        subject_type: index === 0 ? "customer" : "driver",
        subject_public_id: subject,
        source_event_id: `complete-${index}`,
      }),
    });
  }
  const submitted = await h.app.inject({
    method: "POST",
    url: "/reputation/ratings",
    headers: writeHeaders("rating-key-00001"),
    payload: ratingBody(),
  });
  expect(submitted.statusCode).toBe(201);
  const rating = (bodyOf(submitted) as { rating: { id: string } }).rating;
  return { h, ratingId: rating.id };
}

function call(
  h: Harness,
  url: string,
  payload: Record<string, unknown>,
  key: string,
  beneficiary: string,
  scopes?: readonly string[],
) {
  return h.rawInject({
    method: "POST",
    url,
    payload,
    headers: {
      ...signFor("POST", url, {
        keys: h.keys,
        onBehalfOfPublicId: beneficiary,
        ...(scopes === undefined ? {} : { scopes }),
      }),
      ...writeHeaders(key),
    },
  });
}

describe("POST /reputation/ratings/{ratingId}/amend and /retract", () => {
  it("the submitted rating carries status and revision on the wire", async () => {
    const { h } = await ratedHarness(24);
    const list = await h.app.inject({
      method: "GET",
      url: `/reputation/ratings?subjectPublicId=${DRIVER}`,
    });
    const [rating] = (bodyOf(list) as { ratings: Record<string, unknown>[] }).ratings;
    expect(rating).toMatchObject({ status: "active", revision: 1, revised_at: null, retracted_at: null });
  });

  it("200 on an amendment by the rater, with the audit row in snake_case", async () => {
    const { h, ratingId } = await ratedHarness(24);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/amend`,
      { expected_revision: 1, stars: 3, reason_code: null },
      "amend-key-00001",
      CUSTOMER,
    );
    expect(response.statusCode).toBe(200);
    const body = bodyOf(response) as Record<string, Record<string, unknown> | null>;
    expect(body.rating).toMatchObject({ stars: 3, revision: 2, status: "active" });
    expect(body.revision).toMatchObject({
      revision: 2,
      action: "amended",
      actor: "rater",
      actor_reference: CUSTOMER,
      admin_reason_code: null,
      previous_stars: 5,
      stars: 3,
      voiding_fact_id: null,
    });
    expect(body.fact).toBeNull();
  });

  it("a replay with the same key returns the same body", async () => {
    const { h, ratingId } = await ratedHarness(24);
    const url = `/reputation/ratings/${ratingId}/retract`;
    const first = await call(h, url, { expected_revision: 1 }, "retract-key-0001", CUSTOMER);
    const second = await call(h, url, { expected_revision: 1 }, "retract-key-0001", CUSTOMER);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(bodyOf(second)).toEqual(bodyOf(first));
    expect((bodyOf(first) as { fact: { fact_kind: string } }).fact.fact_kind).toBe("rating_retracted");
  });

  it("404 when the beneficiary is not the rater", async () => {
    const { h, ratingId } = await ratedHarness(24);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/retract`,
      { expected_revision: 1 },
      "retract-key-0001",
      DRIVER,
    );
    expect(response.statusCode).toBe(404);
    expect(codeOf(response)).toBe("REPUTATION_RATING_NOT_FOUND");
  });

  it("422 REPUTATION_RATING_REVISION_DISABLED when no window is configured", async () => {
    const { h, ratingId } = await ratedHarness(null);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/retract`,
      { expected_revision: 1 },
      "retract-key-0001",
      CUSTOMER,
    );
    expect(response.statusCode).toBe(422);
    expect(codeOf(response)).toBe("REPUTATION_RATING_REVISION_DISABLED");
  });

  it("409 REPUTATION_RATING_REVISION_STALE with details.current_revision", async () => {
    const { h, ratingId } = await ratedHarness(24);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/amend`,
      { expected_revision: 7, stars: 2 },
      "amend-key-00001",
      CUSTOMER,
    );
    expect(response.statusCode).toBe(409);
    const error = (bodyOf(response) as { error: { code: string; details: Record<string, unknown> } }).error;
    expect(error.code).toBe("REPUTATION_RATING_REVISION_STALE");
    expect(error.details.current_revision).toBe(1);
  });

  it("400 on an undeclared body key", async () => {
    const { h, ratingId } = await ratedHarness(24);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/retract`,
      { expected_revision: 1, comment: "x" },
      "retract-key-0001",
      CUSTOMER,
    );
    expect(response.statusCode).toBe(400);
  });
});

describe("POST /reputation/ratings/{ratingId}/admin-revisions", () => {
  it("requires reputation:rating:moderate — rating:write alone is 403", async () => {
    const { h, ratingId } = await ratedHarness(null);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/admin-revisions`,
      { action: "retracted", expected_revision: 1, admin_reason_code: "policy_violation" },
      "admin-key-000001",
      ADMIN,
      [REPUTATION_SCOPES.ratingWrite],
    );
    expect(response.statusCode).toBe(403);
  });

  it("revises with no window configured, recording the administrator and reason", async () => {
    const { h, ratingId } = await ratedHarness(null);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/admin-revisions`,
      { action: "retracted", expected_revision: 1, admin_reason_code: "abusive_rating" },
      "admin-key-000001",
      ADMIN,
      [REPUTATION_SCOPES.ratingModerate],
    );
    expect(response.statusCode).toBe(200);
    const body = bodyOf(response) as { revision: Record<string, unknown>; rating: Record<string, unknown> };
    expect(body.revision).toMatchObject({
      actor: "admin",
      actor_reference: ADMIN,
      admin_reason_code: "abusive_rating",
      action: "retracted",
    });
    expect(body.rating.status).toBe("retracted");

    const trail = await h.app.inject({ method: "GET", url: `/reputation/ratings/${ratingId}/revisions` });
    expect(trail.statusCode).toBe(200);
    expect((bodyOf(trail) as { revisions: unknown[] }).revisions).toHaveLength(1);
  });

  it("400 on a reason code outside the locked list", async () => {
    const { h, ratingId } = await ratedHarness(null);
    const response = await call(
      h,
      `/reputation/ratings/${ratingId}/admin-revisions`,
      { action: "retracted", expected_revision: 1, admin_reason_code: "because" },
      "admin-key-000001",
      ADMIN,
      [REPUTATION_SCOPES.ratingModerate],
    );
    expect(response.statusCode).toBe(400);
  });
});

describe("GET /reputation/ratings/{ratingId}/revisions", () => {
  it("404 for an unknown rating; 400 for a malformed id", async () => {
    const { h } = await ratedHarness(24);
    const unknown = await h.app.inject({
      method: "GET",
      url: "/reputation/ratings/00000000-0000-4000-8000-00000000dead/revisions",
    });
    expect(unknown.statusCode).toBe(404);
    const malformed = await h.app.inject({ method: "GET", url: "/reputation/ratings/not-a-uuid/revisions" });
    expect(malformed.statusCode).toBe(400);
  });
});

describe("REPUTATION_RATING_REVISION_WINDOW_HOURS", () => {
  it("absent or empty means not configured — never a default", () => {
    expect(parseRevisionWindowHours(undefined)).toBeNull();
    expect(parseRevisionWindowHours("")).toBeNull();
    expect(parseRevisionWindowHours("  ")).toBeNull();
  });
  it("accepts whole hours 1..8760", () => {
    expect(parseRevisionWindowHours("1")).toBe(1);
    expect(parseRevisionWindowHours(" 72 ")).toBe(72);
    expect(parseRevisionWindowHours("8760")).toBe(8760);
  });
  it("refuses anything else instead of guessing", () => {
    for (const raw of ["0", "-1", "1.5", "24h", "8761", "1e2", "abc"]) {
      expect(() => parseRevisionWindowHours(raw), raw).toThrow();
    }
  });
});
