/**
 * Rating amendment and retraction (owner decision, 12 Dec 2026).
 *
 * What these tests pin: the self-service window is configuration (null disables it,
 * no default in code); after the window only the administrative path works, with a
 * locked reason code; a stale revision is refused, not overwritten; a retraction is
 * final and leaves the score exactly as if the rating had never been submitted;
 * and every change leaves an append-only audit row and one event.
 */

import { describe, expect, it } from "vitest";
import { isReputationError } from "../domain/errors.js";
import type { InMemoryReputationDependencies } from "../infrastructure/in-memory.js";
import { listRatingRevisions, reviseRating } from "../use-cases/revise-rating.js";
import { recordFact } from "../use-cases/record-fact.js";
import { submitRating } from "../use-cases/submit-rating.js";
import { CUSTOMER, DRIVER, T0, completeOrder, deps, factDraft, order } from "./helpers.js";

async function codeOf(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    if (isReputationError(error)) return error.code;
    throw error;
  }
  throw new Error("the call was expected to fail");
}

const HOUR = 3_600_000;
/** A test-only window. Not a proposed production value. */
const WINDOW = 24;

async function rated(): Promise<{ d: InMemoryReputationDependencies; ratingId: string }> {
  const d = deps();
  await completeOrder(d, { orderPublicId: order(1), occurredAt: T0 });
  const submitted = await submitRating(d, {
    draft: {
      orderPublicId: order(1),
      raterType: "customer",
      raterPublicId: CUSTOMER,
      subjectPublicId: DRIVER,
      stars: 5,
      reasonCode: null,
      submittedAt: T0,
    },
    idempotencyKey: "submit-1",
  });
  return { d, ratingId: submitted.rating.id };
}

const rater = { actor: "rater" as const, raterPublicId: CUSTOMER };
const admin = {
  actor: "admin" as const,
  adminReference: "admin:ops-1",
  adminReasonCode: "policy_violation" as const,
};

describe("reviseRating — self-service window", () => {
  it("amends stars and reason inside the window, without touching the score", async () => {
    const { d, ratingId } = await rated();
    d.clock.advanceMillis(HOUR);
    const result = await reviseRating(d, {
      request: { ratingId, action: "amended", expectedRevision: 1, stars: 2, reasonCode: "late_arrival" },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    expect(result.rating.stars).toBe(2);
    expect(result.rating.reasonCode).toBe("late_arrival");
    expect(result.rating.revision).toBe(2);
    expect(result.rating.status).toBe("active");
    expect(result.rating.revisedAt).not.toBeNull();
    expect(result.fact).toBeNull();
    // Flat weight: 60 + 4 (completion) + 2 (rating) = 66 before and after.
    expect(result.score.scorePoints).toBe(66);
    expect(result.revision).toMatchObject({
      revision: 2,
      action: "amended",
      actor: "rater",
      actorReference: CUSTOMER,
      adminReasonCode: null,
      previousStars: 5,
      previousReasonCode: null,
      stars: 2,
      reasonCode: "late_arrival",
      voidingFactId: null,
    });
  });

  it("refuses self-service when no window is configured (no default in code)", async () => {
    const { d, ratingId } = await rated();
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "retracted", expectedRevision: 1 },
          reviser: rater,
          revisionWindowHours: null,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_RATING_REVISION_DISABLED");
  });

  it("refuses the rater once the window has closed, and lets an admin proceed", async () => {
    const { d, ratingId } = await rated();
    d.clock.advanceMillis(WINDOW * HOUR + 1);
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "amended", expectedRevision: 1, stars: 3, reasonCode: null },
          reviser: rater,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_RATING_REVISION_WINDOW_CLOSED");

    const result = await reviseRating(d, {
      request: { ratingId, action: "amended", expectedRevision: 1, stars: 3, reasonCode: null },
      reviser: { ...admin, adminReasonCode: "rater_request_after_window" },
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-2",
    });
    expect(result.revision.actor).toBe("admin");
    expect(result.revision.actorReference).toBe("admin:ops-1");
    expect(result.revision.adminReasonCode).toBe("rater_request_after_window");
  });

  it("answers 404 to a caller who is not the rater, as for a missing rating", async () => {
    const { d, ratingId } = await rated();
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "retracted", expectedRevision: 1 },
          reviser: { actor: "rater", raterPublicId: DRIVER },
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_RATING_NOT_FOUND");
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: {
            ratingId: "00000000-0000-4000-8000-00000000dead",
            action: "retracted",
            expectedRevision: 1,
          },
          reviser: admin,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-2",
        }),
      ),
    ).toBe("REPUTATION_RATING_NOT_FOUND");
  });

  it("refuses an admin reason code outside the locked list", async () => {
    const { d, ratingId } = await rated();
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "retracted", expectedRevision: 1 },
          reviser: { ...admin, adminReasonCode: "because" as never },
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_VALIDATION_FAILED");
  });

  it("refuses an amendment that changes nothing", async () => {
    const { d, ratingId } = await rated();
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "amended", expectedRevision: 1, stars: 5, reasonCode: null },
          reviser: rater,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_VALIDATION_FAILED");
  });
});

describe("reviseRating — concurrency, finality, idempotency", () => {
  it("refuses a stale expected_revision instead of overwriting", async () => {
    const { d, ratingId } = await rated();
    await reviseRating(d, {
      request: { ratingId, action: "amended", expectedRevision: 1, stars: 4, reasonCode: null },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "amended", expectedRevision: 1, stars: 3, reasonCode: null },
          reviser: rater,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-2",
        }),
      ),
    ).toBe("REPUTATION_RATING_REVISION_STALE");
  });

  it("a retraction is final", async () => {
    const { d, ratingId } = await rated();
    await reviseRating(d, {
      request: { ratingId, action: "retracted", expectedRevision: 1 },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "amended", expectedRevision: 2, stars: 3, reasonCode: null },
          reviser: admin,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-2",
        }),
      ),
    ).toBe("REPUTATION_RATING_RETRACTED");
  });

  it("replays the same key without a second revision, fact or event", async () => {
    const { d, ratingId } = await rated();
    const input = {
      request: { ratingId, action: "retracted" as const, expectedRevision: 1 },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    };
    const first = await reviseRating(d, input);
    const eventsAfterFirst = d.outbox.appended.length;
    const again = await reviseRating(d, input);
    expect(again.replayedResponse).toBeDefined();
    expect(again.revision.id).toBe(first.revision.id);
    expect(d.outbox.appended.length).toBe(eventsAfterFirst);
    expect(await listRatingRevisions(d, ratingId)).toHaveLength(1);
    const retractions = (await d.facts.list({ orderPublicId: order(1) })).filter(
      (fact) => fact.factKind === "rating_retracted",
    );
    expect(retractions).toHaveLength(1);
  });

  it("refuses the same key with a different payload", async () => {
    const { d, ratingId } = await rated();
    await reviseRating(d, {
      request: { ratingId, action: "amended", expectedRevision: 1, stars: 4, reasonCode: null },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    expect(
      await codeOf(() =>
        reviseRating(d, {
          request: { ratingId, action: "amended", expectedRevision: 1, stars: 3, reasonCode: null },
          reviser: rater,
          revisionWindowHours: WINDOW,
          idempotencyKey: "rev-1",
        }),
      ),
    ).toBe("REPUTATION_IDEMPOTENCY_KEY_REUSED");
  });
});

describe("reviseRating — retraction and the score", () => {
  it("voids the rating's fact exactly: the score equals the score without the rating", async () => {
    const { d, ratingId } = await rated();
    d.clock.advanceMillis(HOUR);
    const result = await reviseRating(d, {
      request: { ratingId, action: "retracted", expectedRevision: 1 },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    expect(result.rating.status).toBe("retracted");
    expect(result.rating.retractedAt).not.toBeNull();
    expect(result.fact?.factKind).toBe("rating_retracted");
    expect(result.fact?.sourceEventId).toBe(ratingId);
    expect(result.revision.voidingFactId).toBe(result.fact?.id);

    // Reference: the same ledger without the rating — completion only.
    const reference = deps();
    reference.clock.set(d.clock.now());
    await completeOrder(reference, { orderPublicId: order(1), occurredAt: T0 });
    const referenceScore = await reference.scores.find("driver", DRIVER);
    expect(result.score.scorePoints).toBe(referenceScore?.scorePoints);
    expect(result.score.factCount).toBe(referenceScore?.factCount);
  });

  it("emits exactly one reputation.rating_revised event per revision", async () => {
    const { d, ratingId } = await rated();
    const before = d.outbox.appended.length;
    await reviseRating(d, {
      request: { ratingId, action: "amended", expectedRevision: 1, stars: 4, reasonCode: null },
      reviser: rater,
      revisionWindowHours: WINDOW,
      idempotencyKey: "rev-1",
    });
    const revised = d.outbox.appended
      .slice(before)
      .filter((entry) => entry.event.event_type === "reputation.rating_revised");
    expect(revised).toHaveLength(1);
  });

  it("refuses a rating_retracted fact written outside a retraction", async () => {
    const { d, ratingId } = await rated();
    expect(
      await codeOf(() =>
        recordFact(d, {
          draft: factDraft({
            factKind: "rating_retracted",
            subjectPublicId: DRIVER,
            subjectType: "driver",
            sourceEventId: ratingId,
            sourceEventType: "reputation.rating_retracted",
            sourceSequence: 99,
          }),
        }),
      ),
    ).toBe("REPUTATION_VALIDATION_FAILED");
  });
});
