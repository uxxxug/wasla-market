/**
 * مُحوِّلُ إرسالِ إشاراتِ التقييمِ إلى CORE (ADR-078 · CLM-0760).
 *
 * يبني الغلافَ من صفِّ صندوقِ الصادرِ بالبانيَين المُعلَنَين في `@wasla/core-client`
 * (`marketReviewRated` · `marketReviewRetracted`) ومُعرِّفُ الحدثِ هو `event_id` الصفِّ نفسُه،
 * فالإعادةُ هي الحدثُ نفسُه. والتصنيفُ:
 *  - حمولةٌ يرفضها البانيان (`EnvelopeValidationError`) → دائم: إعادتُها لن تُصلحها.
 *  - `CoreRequestError` بحالةٍ 4xx غيرِ 408/429 → دائم.
 *  - `CoreUnauthenticatedError` → عابر: رمزُ الخدمةِ يُدار خارجَ الصفّ، وإماتةُ الإشارةِ
 *    بسببه كانت ستُضيّع تقييماتٍ صحيحةً يومَ يُدوَّر رمز.
 *  - غيرُ ذلك (انقطاع · 5xx) → عابر.
 */
import {
  CoreRequestError,
  EnvelopeValidationError,
  isRetryableStatus,
  marketReviewRated,
  marketReviewRetracted,
  type CoreClient,
  type MarketReviewRatedV1,
  type MarketReviewRetractedV1,
} from "@wasla/core-client";

import type { ReviewSignalSender, ReviewSignalSendOutcome } from "../app/review-signal-relay.js";
import type { CoreReviewSignalRecord } from "../db/customer-reviews.js";

export function reviewSignalEnvelope(signal: CoreReviewSignalRecord) {
  const meta = { event_id: signal.eventId, occurred_at: signal.occurredAt };
  return signal.eventType === "market.review.rated"
    ? marketReviewRated(signal.payload as unknown as MarketReviewRatedV1, meta)
    : marketReviewRetracted(signal.payload as unknown as MarketReviewRetractedV1, meta);
}

export function classifyReviewSignalError(error: unknown): ReviewSignalSendOutcome {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof EnvelopeValidationError) return { kind: "permanent", error: message };
  if (error instanceof CoreRequestError && !isRetryableStatus(error.status)) {
    return { kind: "permanent", error: message };
  }
  return { kind: "transient", error: message };
}

export class CoreReviewSignalSender implements ReviewSignalSender {
  constructor(private readonly client: Pick<CoreClient, "submitEvent">) {}

  async send(signal: CoreReviewSignalRecord): Promise<ReviewSignalSendOutcome> {
    try {
      const accepted = await this.client.submitEvent(reviewSignalEnvelope(signal));
      if (!accepted.accepted) return { kind: "transient", error: `core did not accept event ${signal.eventId}` };
      return { kind: "accepted" };
    } catch (error) {
      return classifyReviewSignalError(error);
    }
  }
}
