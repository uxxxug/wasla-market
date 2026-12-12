/**
 * خدمةُ تقييماتِ العملاءِ للمتاجر (ADR-078 · CLM-0760 · M5-16).
 *
 * ## ما تملكه Market وما تملكه CORE
 *
 * نصُّ التقييمِ ونجومُه وسجلُّ مراجعاتِه ملكُ Market، وهي وحدَها تعدّله وتسحبه وتعتدله.
 * والسمعةُ المشتقّةُ ملكُ CORE (ADR-076): Market تُرسل إليها **إشارةً** فقط —
 * `market.review.rated` بالنجومِ وحدَها، و`market.review.retracted` حين يُسحب أو يُستبدل.
 *
 * ## ترتيبُ كلِّ كتابة
 *
 * 1. حرسُ منعِ التكرار — أوّلُ جملة.
 * 2. قراءةُ المتجرِ والتقييم.
 * 3. حكمُ المجالِ النقيّ (المؤلّف · النشاط · المراجعةُ المتوقَّعة · المدّة).
 * 4. تحديثٌ مشروطٌ بالمراجعة؛ صفرُ صفوفٍ = كاتبٌ سبقنا، فيُعاد القراءةُ ويُسمّى السبب.
 * 5. صفُّ السجلِّ الإلحاقيّ.
 * 6. إشاراتُ CORE في صندوقِ الصادرِ في المعاملةِ نفسِها (لا نداءَ شبكةٍ داخلَ المعاملة).
 * 7. تثبيتُ الجواب — آخرُ جملة.
 *
 * ## متى تُكتب إشارةٌ لـCORE
 *
 * حين يكون للمتجرِ لحظةَ التقييمِ مالكٌ مربوطٌ في CORE (`core_subject_identity_id`) **و**
 * يكون مستأجرُ CORE مضبوطاً (`WASLA_CORE_ORGANIZATION_ID`). وغيابُ أحدِهما لا يمنع التقييمَ
 * في Market، لكنّه يمنع إشارةً بلا موضوعٍ أو بلا مستأجر — والإشارةُ لا تُخترع لاحقاً.
 * والسحبُ يُرسَل في المستأجرِ الذي سُجّل فيه التقييمُ (من صفِّ إشارةِ التقييم) لا في
 * المستأجرِ المضبوطِ الآن، كي لا يُسحب في CORE ما لم يُسجَّل فيه.
 */

import { loadStoreBySlug, type MarketplaceServiceDeps } from "./context.js";
import { decodeCompositeCursor, encodeCompositeCursor } from "./cursor.js";
import { replayGuard, rememberOutcome, type IdempotencyEnvelope } from "./idempotency.js";
import type { OpaquePage } from "./stores.js";
import type { MarketplaceStores } from "../db/index.js";
import type {
  CustomerReviewActorType,
  CustomerReviewAdminReasonCode,
  CustomerReviewRevisionAction,
  CustomerReviewStatus,
} from "../domain/contract-sets.js";
import {
  assertAmendmentChanges,
  assertExpectedRevision,
  assertNotSelfReview,
  assertReviewActive,
  assertReviewAuthor,
  assertSelfServiceWindow,
  assertStoreReviewable,
  coreRetractionReason,
  coreReviewReference,
  customerReviewNotFound,
  customerReviewRevisionStale,
  type CustomerReviewRecord,
  type CustomerReviewRevisionRecord,
} from "../domain/customer-review.js";

export interface SubmitCustomerReviewInput {
  readonly rating: number;
  readonly body?: string;
}

export interface AmendCustomerReviewInput {
  readonly expectedRevision: number;
  readonly rating: number;
  readonly body?: string;
}

export interface RetractCustomerReviewInput {
  readonly expectedRevision: number;
}

export type AdminReviseCustomerReviewInput =
  | {
      readonly action: "amended";
      readonly expectedRevision: number;
      readonly reasonCode: CustomerReviewAdminReasonCode;
      readonly rating: number;
      readonly body?: string;
    }
  | {
      readonly action: "retracted";
      readonly expectedRevision: number;
      readonly reasonCode: CustomerReviewAdminReasonCode;
    };

export interface ListCustomerReviewsQuery {
  readonly status?: CustomerReviewStatus;
  readonly cursor?: string;
  readonly limit?: number;
}

/** ما تحتاجه الخدمةُ فوق الحاجاتِ المشتركة — إعدادان يقرؤهما حدُّ التشغيلِ وحدَه. */
export interface CustomerReviewServiceDeps extends MarketplaceServiceDeps {
  /** مدّةُ التعديلِ الذاتيِّ بالساعات؛ `undefined` = قرارُ المالكِ لم يصدر، فالتعديلُ الذاتيُّ مُعطَّل. */
  readonly reviewRevisionWindowHours?: number;
  /** مستأجرُ CORE الذي تُرسَل فيه الإشارات؛ غيابُه = لا إشارات جديدة. */
  readonly coreOrganizationId?: string;
}

interface RevisionPlan {
  readonly action: CustomerReviewRevisionAction;
  readonly actorType: CustomerReviewActorType;
  readonly actorPublicId: string;
  readonly adminReasonCode?: CustomerReviewAdminReasonCode;
  readonly expectedRevision: number;
  readonly rating?: number;
  readonly body?: string;
}

export class MarketplaceCustomerReviewService {
  constructor(private readonly deps: CustomerReviewServiceDeps) {}

  async submitReview(
    storeSlug: string,
    reviewerPublicId: string,
    input: SubmitCustomerReviewInput,
    envelope: IdempotencyEnvelope<CustomerReviewRecord>,
  ): Promise<CustomerReviewRecord> {
    const { value } = await this.deps.uow.write(async ({ stores }) => {
      await replayGuard(stores.idempotency, envelope);
      const store = await loadStoreBySlug(stores, storeSlug);
      assertStoreReviewable(store.state);
      const staff = await stores.staff.listStaff(store.storeId);
      assertNotSelfReview({
        reviewerPublicId,
        storeOwnerPublicId: store.ownerPublicId,
        activeStaffPublicIds: staff.filter((member) => member.removedAt === undefined).map((member) => member.memberPublicId),
      });
      const now = this.deps.clock.now();
      const review = await stores.customerReviews.insertReview({
        storeId: store.storeId,
        reviewerPublicId,
        rating: input.rating,
        body: input.body,
        coreSubjectIdentityId: store.coreOwnerIdentityId,
        submittedAt: now,
      });
      await this.appendRated(stores, review, now);
      return await rememberOutcome(stores.idempotency, envelope, review);
    });
    return value;
  }

  async amendReview(
    storeSlug: string,
    reviewId: string,
    reviewerPublicId: string,
    input: AmendCustomerReviewInput,
    envelope: IdempotencyEnvelope<CustomerReviewRecord>,
  ): Promise<CustomerReviewRecord> {
    return await this.revise(storeSlug, reviewId, envelope, {
      action: "amended",
      actorType: "reviewer",
      actorPublicId: reviewerPublicId,
      expectedRevision: input.expectedRevision,
      rating: input.rating,
      ...(input.body === undefined ? {} : { body: input.body }),
    });
  }

  async retractReview(
    storeSlug: string,
    reviewId: string,
    reviewerPublicId: string,
    input: RetractCustomerReviewInput,
    envelope: IdempotencyEnvelope<CustomerReviewRecord>,
  ): Promise<CustomerReviewRecord> {
    return await this.revise(storeSlug, reviewId, envelope, {
      action: "retracted",
      actorType: "reviewer",
      actorPublicId: reviewerPublicId,
      expectedRevision: input.expectedRevision,
    });
  }

  async adminReviseReview(
    storeSlug: string,
    reviewId: string,
    adminPublicId: string,
    input: AdminReviseCustomerReviewInput,
    envelope: IdempotencyEnvelope<CustomerReviewRecord>,
  ): Promise<CustomerReviewRecord> {
    return await this.revise(storeSlug, reviewId, envelope, {
      action: input.action,
      actorType: "admin",
      actorPublicId: adminPublicId,
      adminReasonCode: input.reasonCode,
      expectedRevision: input.expectedRevision,
      ...(input.action === "amended"
        ? { rating: input.rating, ...(input.body === undefined ? {} : { body: input.body }) }
        : {}),
    });
  }

  async listReviews(storeSlug: string, query: ListCustomerReviewsQuery): Promise<OpaquePage<CustomerReviewRecord>> {
    return await this.deps.uow.read(async ({ stores }) => {
      const store = await loadStoreBySlug(stores, storeSlug);
      const after = query.cursor === undefined ? undefined : decodeCompositeCursor(query.cursor);
      const page = await stores.customerReviews.listReviewsPage({
        storeId: store.storeId,
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(after === undefined ? {} : { after: { submittedAt: after.createdAt, reviewId: after.id } }),
      });
      return page.nextCursor === undefined
        ? { items: page.items }
        : {
            items: page.items,
            nextCursor: encodeCompositeCursor({ createdAt: page.nextCursor.submittedAt, id: page.nextCursor.reviewId }),
          };
    });
  }

  async listRevisions(storeSlug: string, reviewId: string): Promise<ReadonlyArray<CustomerReviewRevisionRecord>> {
    return await this.deps.uow.read(async ({ stores }) => {
      const store = await loadStoreBySlug(stores, storeSlug);
      const review = await stores.customerReviews.findReview(store.storeId, reviewId);
      if (review === undefined) throw customerReviewNotFound(reviewId);
      return await stores.customerReviews.listRevisions(review.reviewId);
    });
  }

  // --- المسارُ المشترك ----------------------------------------------------------

  private async revise(
    storeSlug: string,
    reviewId: string,
    envelope: IdempotencyEnvelope<CustomerReviewRecord>,
    plan: RevisionPlan,
  ): Promise<CustomerReviewRecord> {
    const { value } = await this.deps.uow.write(async ({ stores }) => {
      await replayGuard(stores.idempotency, envelope);
      const store = await loadStoreBySlug(stores, storeSlug);
      const review = await stores.customerReviews.findReview(store.storeId, reviewId);
      if (review === undefined) throw customerReviewNotFound(reviewId);
      if (plan.actorType === "reviewer") assertReviewAuthor(review, plan.actorPublicId);
      assertReviewActive(review);
      assertExpectedRevision(review, plan.expectedRevision);
      const now = this.deps.clock.now();
      if (plan.actorType === "reviewer") {
        assertSelfServiceWindow({
          windowHours: this.deps.reviewRevisionWindowHours,
          submittedAt: review.submittedAt,
          now,
        });
      }
      const nextRating = plan.rating ?? review.rating;
      const nextBody = plan.action === "amended" ? plan.body : review.body;
      if (plan.action === "amended") assertAmendmentChanges(review, { rating: nextRating, body: nextBody });

      const updated = await stores.customerReviews.applyRevision({
        reviewId: review.reviewId,
        expectedRevision: plan.expectedRevision,
        action: plan.action,
        rating: nextRating,
        body: nextBody,
        at: now,
      });
      if (updated === undefined) {
        // سبقنا كاتبٌ بين القراءةِ والتحديث: نُعيد القراءةَ ونُسمّي ما حدث.
        const current = await stores.customerReviews.findReview(store.storeId, reviewId);
        if (current === undefined) throw customerReviewNotFound(reviewId);
        assertReviewActive(current);
        assertExpectedRevision(current, plan.expectedRevision);
        throw customerReviewRevisionStale(reviewId, current.revision);
      }

      await stores.customerReviews.appendRevision({
        reviewId: review.reviewId,
        revision: updated.revision,
        action: plan.action,
        actorType: plan.actorType,
        actorPublicId: plan.actorPublicId,
        ...(plan.adminReasonCode === undefined ? {} : { adminReasonCode: plan.adminReasonCode }),
        previousRating: review.rating,
        ...(plan.action === "amended" ? { newRating: nextRating } : {}),
        ...(review.body === undefined ? {} : { previousBody: review.body }),
        ...(plan.action === "amended" && nextBody !== undefined ? { newBody: nextBody } : {}),
        revisedAt: now,
      });

      await this.appendRetracted(stores, review, plan, now);
      if (plan.action === "amended") await this.appendRated(stores, updated, now);
      return await rememberOutcome(stores.idempotency, envelope, updated);
    });
    return value;
  }

  /** إشارةُ تقييمٍ للمراجعةِ النافذة — إن كان لها موضوعٌ في CORE ومستأجرٌ مضبوط. */
  private async appendRated(stores: MarketplaceStores, review: CustomerReviewRecord, at: string): Promise<void> {
    const organizationId = this.deps.coreOrganizationId;
    const subjectId = review.coreSubjectIdentityId;
    if (organizationId === undefined || subjectId === undefined) return;
    const reviewReference = coreReviewReference(review.reviewId, review.revision);
    await stores.customerReviews.appendSignal({
      reviewId: review.reviewId,
      eventType: "market.review.rated",
      reviewReference,
      organizationId,
      payload: {
        review_reference: reviewReference,
        organization_id: organizationId,
        subject_type: "identity",
        subject_id: subjectId,
        rating: review.rating,
        rated_at: at,
      },
      occurredAt: at,
    });
  }

  /** سحبُ المراجعةِ السابقةِ في CORE — في المستأجرِ الذي سُجّلت فيه، وفقط إن سُجّلت. */
  private async appendRetracted(
    stores: MarketplaceStores,
    previous: CustomerReviewRecord,
    plan: RevisionPlan,
    at: string,
  ): Promise<void> {
    const reviewReference = coreReviewReference(previous.reviewId, previous.revision);
    const rated = await stores.customerReviews.findRatedSignal(reviewReference);
    if (rated === undefined) return;
    await stores.customerReviews.appendSignal({
      reviewId: previous.reviewId,
      eventType: "market.review.retracted",
      reviewReference,
      organizationId: rated.organizationId,
      payload: {
        review_reference: reviewReference,
        organization_id: rated.organizationId,
        reason: coreRetractionReason({
          action: plan.action,
          actorType: plan.actorType,
          ...(plan.adminReasonCode === undefined ? {} : { adminReasonCode: plan.adminReasonCode }),
        }),
        retracted_at: at,
      },
      occurredAt: at,
    });
  }
}
