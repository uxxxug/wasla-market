/**
 * Amending or retracting a submitted rating (owner decision, 12 Dec 2026).
 *
 * The rater may amend (stars and reason) or retract **within a configured window**
 * measured from `submittedAt`. The window is configuration, not code: with no
 * window configured (`revisionWindowHours: null`) self-service revision is refused
 * with `REPUTATION_RATING_REVISION_DISABLED`, and only the administrative path
 * remains. No default value lives here — the proposed default is an owner decision.
 *
 * After the window, a revision goes through the administrative path, which must
 * carry a reason code from a locked list (`REPUTATION_ADMIN_REVISION_REASON_CODES`).
 *
 * Every revision is an append-only row in `reputation_rating_revisions`, plus one
 * `reputation.rating_revised` event. Concurrency is optimistic: the caller sends the
 * revision it read (`expectedRevision`), and a revision that lost the race is
 * refused with `REPUTATION_RATING_REVISION_STALE` instead of overwriting silently.
 *
 * ## What a retraction does to the score
 *
 * The ledger is append-only, so the `rating_received` fact is never deleted. A
 * retraction writes a compensating `rating_retracted` fact whose `sourceEventId` is
 * the rating id; `computeScore` drops both (`withoutVoidedRatings`). The score is
 * therefore exactly what it would be had the rating never been submitted — no
 * invented negative weight.
 *
 * An amendment changes no score: ruleset v1 weighs `rating_received` flatly,
 * whatever the stars. The amendment is recorded on the rating and its audit only.
 *
 * A retraction is final: a retracted rating is not revised again
 * (`REPUTATION_RATING_RETRACTED`).
 */

import {
  ratingNotFound,
  ratingRetracted,
  ratingRevisionDisabled,
  ratingRevisionStale,
  ratingRevisionWindowClosed,
  validationFailed,
} from "../domain/errors.js";
import { ratingRevised } from "../domain/events.js";
import type {
  AdminRevisionReasonCode,
  RatingRevisionAction,
  RatingRevisionActor,
  ReputationFactRow,
  ReputationRatingReasonCode,
  ReputationRatingRevisionRow,
  ReputationRatingRow,
  ReputationRecordedResponse,
  ReputationScoreRow,
} from "../domain/model.js";
import { addHours, toEpochMillis } from "../domain/time.js";
import {
  assertAdminRevisionReasonCode,
  assertExpectedRevision,
  assertRatingId,
  assertRatingReasonCode,
  assertStars,
  assertWaslaPublicId,
} from "../domain/validation.js";
import type { ReputationDependencies } from "../ports.js";
import { recordFact } from "./record-fact.js";
import {
  checkIdempotency,
  domainRecordedResponse,
  fingerprintOf,
  type RecordedResponseOf,
  rememberIdempotency,
  requireIdempotencyKey,
} from "./shared.js";

export interface RatingReviseResult {
  readonly rating: ReputationRatingRow;
  readonly revision: ReputationRatingRevisionRow;
  /** The compensating fact — on a retraction only. */
  readonly fact: ReputationFactRow | null;
  readonly score: ReputationScoreRow;
  readonly replayedResponse?: ReputationRecordedResponse;
}

const RETRACTION_FACT_KIND = "rating_retracted" as const;
const RETRACTION_SOURCE_EVENT_TYPE = "reputation.rating_retracted" as const;
const OPERATION = "revise_rating" as const;

/** Who is revising, as the service token proved it. */
export type RatingReviser =
  | {
      readonly actor: "rater";
      /** The token beneficiary; must be the rating's rater. */
      readonly raterPublicId: string;
    }
  | {
      readonly actor: "admin";
      /** The administrator reference carried by the token. */
      readonly adminReference: string;
      readonly adminReasonCode: AdminRevisionReasonCode;
    };

export interface RatingRevisionRequest {
  readonly ratingId: string;
  readonly action: RatingRevisionAction;
  readonly expectedRevision: number;
  /** Required for `amended`; ignored (must be absent) for `retracted`. */
  readonly stars?: number;
  readonly reasonCode?: ReputationRatingReasonCode | null;
}

function validateReviser(reviser: RatingReviser): RatingReviser {
  if (reviser.actor === "rater") {
    return {
      actor: "rater",
      raterPublicId: assertWaslaPublicId(reviser.raterPublicId, "raterPublicId"),
    };
  }
  const reference = typeof reviser.adminReference === "string" ? reviser.adminReference.trim() : "";
  if (reference.length < 1 || reference.length > 128) {
    throw validationFailed("adminReference", "1..128 characters");
  }
  return {
    actor: "admin",
    adminReference: reference,
    adminReasonCode: assertAdminRevisionReasonCode(reviser.adminReasonCode, "admin_reason_code"),
  };
}

function validateRequest(request: RatingRevisionRequest): {
  readonly ratingId: string;
  readonly action: RatingRevisionAction;
  readonly expectedRevision: number;
  readonly stars: number | null;
  readonly reasonCode: ReputationRatingReasonCode | null;
} {
  const ratingId = assertRatingId(request.ratingId, "rating_id");
  const expectedRevision = assertExpectedRevision(request.expectedRevision, "expected_revision");
  if (request.action === "amended") {
    return {
      ratingId,
      action: "amended",
      expectedRevision,
      stars: assertStars(request.stars),
      reasonCode: assertRatingReasonCode(request.reasonCode ?? null),
    };
  }
  if (request.action === "retracted") {
    if (request.stars !== undefined || request.reasonCode !== undefined) {
      throw validationFailed("stars", "absent on a retraction");
    }
    return { ratingId, action: "retracted", expectedRevision, stars: null, reasonCode: null };
  }
  throw validationFailed("action", "amended | retracted");
}

export async function reviseRating(
  deps: ReputationDependencies,
  input: {
    readonly request: RatingRevisionRequest;
    readonly reviser: RatingReviser;
    /**
     * The self-service window in hours, from configuration. `null` = not configured,
     * which disables self-service revision (the administrative path still works).
     */
    readonly revisionWindowHours: number | null;
    readonly idempotencyKey?: string | null;
    readonly traceId?: string | null;
    readonly recordedResponse?: RecordedResponseOf<RatingReviseResult>;
  },
): Promise<RatingReviseResult> {
  const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
  const traceId = input.traceId ?? null;
  const request = validateRequest(input.request);
  const reviser = validateReviser(input.reviser);

  const fingerprint = fingerprintOf({ operation: OPERATION, request, reviser });
  const decision = await checkIdempotency(deps, idempotencyKey, fingerprint);
  if (decision.kind === "replay") {
    return { ...(await replayResult(deps, request.ratingId)), replayedResponse: decision.row.recordedResponse };
  }

  const rating = await deps.ratings.findById(request.ratingId);
  // A rater asking about someone else's rating learns nothing: the same 404 as for
  // a rating that does not exist.
  if (rating === null) throw ratingNotFound();
  if (reviser.actor === "rater" && rating.raterPublicId !== reviser.raterPublicId) {
    throw ratingNotFound();
  }
  if (rating.status === "retracted") throw ratingRetracted();
  if (rating.revision !== request.expectedRevision) throw ratingRevisionStale(rating.revision);

  const now = deps.clock.now();

  if (reviser.actor === "rater") {
    if (input.revisionWindowHours === null) throw ratingRevisionDisabled();
    const deadline = addHours(rating.submittedAt, input.revisionWindowHours);
    if (toEpochMillis(now, "now") > toEpochMillis(deadline, "deadline")) {
      throw ratingRevisionWindowClosed(input.revisionWindowHours);
    }
  }

  if (
    request.action === "amended" &&
    request.stars === rating.stars &&
    request.reasonCode === rating.reasonCode
  ) {
    // An amendment that changes nothing would be an audit row recording no change.
    throw validationFailed("stars", "a value different from the current rating");
  }

  const nextRevision = rating.revision + 1;
  const actor: RatingRevisionActor = reviser.actor;
  const actorReference = reviser.actor === "rater" ? reviser.raterPublicId : reviser.adminReference;

  const nextRating: ReputationRatingRow =
    request.action === "amended"
      ? {
          ...rating,
          stars: request.stars as number,
          reasonCode: request.reasonCode,
          revision: nextRevision,
          revisedAt: now,
        }
      : {
          ...rating,
          status: "retracted",
          revision: nextRevision,
          revisedAt: now,
          retractedAt: now,
        };

  const stored = await deps.ratings.replaceRevision(nextRating, rating.revision);
  if (stored === null) {
    const current = await deps.ratings.findById(rating.id);
    throw ratingRevisionStale(current?.revision ?? rating.revision);
  }

  let fact: ReputationFactRow | null = null;
  let score: ReputationScoreRow;
  if (request.action === "retracted") {
    const nextSequence =
      ((await deps.facts.latestSourceSequence(
        rating.subjectType,
        rating.subjectPublicId,
        rating.orderPublicId,
      )) ?? 0) + 1;
    const recorded = await recordFact(deps, {
      draft: {
        subjectType: rating.subjectType,
        subjectPublicId: rating.subjectPublicId,
        factKind: RETRACTION_FACT_KIND,
        orderPublicId: rating.orderPublicId,
        sourceEventType: RETRACTION_SOURCE_EVENT_TYPE,
        sourceEventId: rating.id,
        sourceSequence: nextSequence,
        actorType: reviser.actor === "admin" ? "admin" : rating.raterType,
        reasonCode: null,
        occurredAt: now,
        traceId,
      },
      traceId,
      fromRatingRetraction: true,
    });
    fact = recorded.fact;
    score = recorded.score;
  } else {
    const current = await deps.scores.find(rating.subjectType, rating.subjectPublicId);
    if (current === null) {
      // Submitting a rating always records its fact and score in one transaction.
      throw new Error(`invariant: rating ${rating.id} has no score for its subject`);
    }
    score = current;
  }

  const revision = await deps.ratingRevisions.insert({
    id: deps.ids.uuid(),
    ratingId: rating.id,
    revision: nextRevision,
    action: request.action,
    actor,
    actorReference,
    adminReasonCode: reviser.actor === "admin" ? reviser.adminReasonCode : null,
    previousStars: rating.stars,
    previousReasonCode: rating.reasonCode,
    stars: stored.stars,
    reasonCode: stored.reasonCode,
    voidingFactId: fact === null ? null : fact.id,
    occurredAt: now,
    traceId,
  });

  await deps.outbox.append(
    [
      ratingRevised({
        meta: { eventId: deps.ids.uuid(), occurredAt: now, traceId },
        revision,
        orderPublicId: rating.orderPublicId,
        subjectType: rating.subjectType,
        subjectPublicId: rating.subjectPublicId,
      }),
    ],
    now,
  );

  const result: RatingReviseResult = { rating: stored, revision, fact, score };

  await rememberIdempotency(deps, {
    idempotencyKey,
    operation: OPERATION,
    fingerprint,
    subjectPublicId: rating.subjectPublicId,
    recordedResponse: (input.recordedResponse ?? domainRecordedResponse)(result),
    at: now,
  });

  return result;
}

/** A replay reads back the rows the first call wrote; it writes nothing. */
async function replayResult(
  deps: ReputationDependencies,
  ratingId: string,
): Promise<RatingReviseResult> {
  const rating = await deps.ratings.findById(ratingId);
  if (rating === null) throw ratingNotFound();
  const revisions = await deps.ratingRevisions.listForRating(ratingId);
  const revision = revisions[revisions.length - 1];
  if (revision === undefined) throw ratingNotFound();
  const score = await deps.scores.find(rating.subjectType, rating.subjectPublicId);
  if (score === null) throw new Error(`invariant: rating ${rating.id} has no score for its subject`);
  let fact: ReputationFactRow | null = null;
  if (revision.voidingFactId !== null) {
    const facts = await deps.facts.list({ orderPublicId: rating.orderPublicId });
    fact = facts.find((row) => row.id === revision.voidingFactId) ?? null;
  }
  return { rating, revision, fact, score };
}

/** The audit trail of one rating, oldest first. */
export async function listRatingRevisions(
  deps: ReputationDependencies,
  ratingId: string,
): Promise<readonly ReputationRatingRevisionRow[]> {
  const id = assertRatingId(ratingId, "rating_id");
  const rating = await deps.ratings.findById(id);
  if (rating === null) throw ratingNotFound();
  return deps.ratingRevisions.listForRating(id);
}
