/**
 * Rating amendment and retraction on PostgreSQL: the conditional UPDATE that makes
 * a stale revision lose, the audit row and the compensating fact in one
 * transaction, and a score that ends exactly where it would without the rating.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { isReputationError } from "../domain/errors.js";
import { readOutbox } from "../infrastructure/drizzle/repository.js";
import { recordFact } from "../use-cases/record-fact.js";
import { reviseRating } from "../use-cases/revise-rating.js";
import { submitRating } from "../use-cases/submit-rating.js";
import { CUSTOMER, DRIVER, T0, order } from "./helpers.js";
import {
  PG_ENABLED,
  countRows,
  createPgHarness,
  pgFactDraft,
  resetData,
  setupPostgres,
  sourceEventUuid,
  type PgFixture,
  type PgHarness,
} from "./pg-harness.js";

const HOUR = 3_600_000;
/** A test-only window. Not a proposed production value. */
const WINDOW = 24;

describe.skipIf(!PG_ENABLED)("rating revisions on PostgreSQL", () => {
  let pg: PgFixture;

  beforeAll(async () => {
    pg = await setupPostgres();
  });
  afterAll(async () => {
    await pg.close();
  });
  beforeEach(async () => {
    await resetData(pg.pool);
  });

  async function completed(h: PgHarness): Promise<void> {
    await h.runner.write(async (deps) => {
      await recordFact(deps, {
        draft: pgFactDraft({ subjectType: "customer", subjectPublicId: CUSTOMER, sourceEventId: sourceEventUuid(1, 1) }),
      });
      await recordFact(deps, {
        draft: pgFactDraft({ subjectType: "driver", subjectPublicId: DRIVER, sourceEventId: sourceEventUuid(1, 2) }),
      });
    });
  }

  async function rated(h: PgHarness): Promise<string> {
    await completed(h);
    const result = await h.runner.write((deps) =>
      submitRating(deps, {
        draft: {
          orderPublicId: order(1),
          raterType: "customer",
          raterPublicId: CUSTOMER,
          subjectPublicId: DRIVER,
          stars: 5,
          reasonCode: null,
          submittedAt: T0,
        },
        idempotencyKey: "submit-key-0001",
      }),
    );
    return result.rating.id;
  }

  it("retracts in one transaction: rating, audit row, compensating fact, event", async () => {
    const h = createPgHarness(pg);
    const ratingId = await rated(h);
    h.clock.advanceMillis(HOUR);

    const result = await h.runner.write((deps) =>
      reviseRating(deps, {
        request: { ratingId, action: "retracted", expectedRevision: 1 },
        reviser: { actor: "rater", raterPublicId: CUSTOMER },
        revisionWindowHours: WINDOW,
        idempotencyKey: "retract-key-0001",
      }),
    );

    const stored = await pg.ratings.findById(ratingId);
    expect(stored).toMatchObject({ status: "retracted", revision: 2 });
    expect(stored?.retractedAt).toBe(result.rating.retractedAt);
    expect(await countRows(pg.pool, "reputation_rating_revisions")).toBe(1);
    const [revision] = await pg.ratingRevisions.listForRating(ratingId);
    expect(revision?.voidingFactId).toBe(result.fact?.id);
    const outbox = (await readOutbox(pg.db)).map((row) => row.eventType);
    expect(outbox.filter((type) => type === "reputation.rating_revised")).toHaveLength(1);

    // Reference: the same ledger without the rating.
    await resetData(pg.pool);
    const reference = createPgHarness(pg);
    await completed(reference);
    reference.clock.set(h.clock.now());
    const referenceScore = await reference.runner.read((deps) => deps.scores.find("driver", DRIVER));
    expect(result.score.scorePoints).toBe(referenceScore?.scorePoints);
    expect(result.score.factCount).toBe(referenceScore?.factCount);
  });

  it("replaceRevision is conditional: the second writer of the same revision gets null", async () => {
    const h = createPgHarness(pg);
    const ratingId = await rated(h);
    const current = await pg.ratings.findById(ratingId);
    if (current === null) throw new Error("rating missing");
    const next = { ...current, stars: 2, revision: 2, revisedAt: "2026-03-01T13:00:00.000Z" };
    expect(await pg.ratings.replaceRevision(next, 1)).toMatchObject({ stars: 2, revision: 2 });
    expect(await pg.ratings.replaceRevision({ ...next, stars: 3 }, 1)).toBeNull();
    expect((await pg.ratings.findById(ratingId))?.stars).toBe(2);
  });

  it("a stale revision is refused and leaves no audit row behind", async () => {
    const h = createPgHarness(pg);
    const ratingId = await rated(h);
    await h.runner.write((deps) =>
      reviseRating(deps, {
        request: { ratingId, action: "amended", expectedRevision: 1, stars: 4, reasonCode: null },
        reviser: { actor: "rater", raterPublicId: CUSTOMER },
        revisionWindowHours: WINDOW,
        idempotencyKey: "amend-key-00001",
      }),
    );
    let code = "";
    try {
      await h.runner.write((deps) =>
        reviseRating(deps, {
          request: { ratingId, action: "amended", expectedRevision: 1, stars: 3, reasonCode: null },
          reviser: { actor: "rater", raterPublicId: CUSTOMER },
          revisionWindowHours: WINDOW,
          idempotencyKey: "amend-key-00002",
        }),
      );
    } catch (error) {
      if (!isReputationError(error)) throw error;
      code = error.code;
    }
    expect(code).toBe("REPUTATION_RATING_REVISION_STALE");
    expect(await countRows(pg.pool, "reputation_rating_revisions")).toBe(1);
    expect((await pg.ratings.findById(ratingId))?.stars).toBe(4);
  });
});
