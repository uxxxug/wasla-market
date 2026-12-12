/**
 * مُرحِّلُ إشاراتِ التقييمِ إلى CORE (ADR-078 · CLM-0760).
 *
 * صندوقُ الصادرِ (`customer_review_core_signals`) يُكتب في معاملةِ التقييمِ نفسِها؛ وهذا
 * المُرحِّلُ يقرؤه لاحقاً ويُرسل كلَّ صفٍّ إلى CORE بمُعرِّفِ حدثِه **الثابت** (`event_id`)،
 * فإعادةُ الإرسالِ بعد انقطاعٍ هي الحدثُ نفسُه وCORE يرفض نسختَه الثانية (dedupe على
 * `event_id` ثمّ على `review_reference`).
 *
 * ## الترتيبُ لكلِّ تقييم
 *
 * `claimDueSignals` لا يحجز إشارةً لتقييمٍ له إشارةٌ أقدمُ معلّقةٌ أو ميّتة: سحبٌ لا يسبق
 * التقييمَ الذي يسحبه أبداً، ولو تأخّر التقييمُ ساعات. والميّتةُ تُوقف ما بعدها لتقييمِها
 * وحدَه حتى يعالجها مُشغِّل — وهذا مقصود: إرسالُ ما بعدها كان سيترك CORE على حالةٍ لا
 * تطابق Market.
 *
 * ## التصنيف
 *
 * - قبولٌ (ومنه «مقبولٌ سابقاً») → `submitted`.
 * - رفضٌ دائمٌ (4xx غيرُ 408/429، أو حمولةٌ يرفضها بانيُ الغلاف) → `dead_lettered` بالسبب.
 * - تعذُّرٌ عابر → إعادةٌ بتراجعٍ أُسّيٍّ مسقوف، بلا حدٍّ لعددِ المحاولات: العابرُ لا يصير
 *   دائماً بمرورِ الوقت.
 *
 * ولا ساعةَ ولا مؤقّتَ هنا: الزمنُ من `Clock` المحقونة، والتشغيلُ الدوريُّ مسؤوليّةُ من
 * يُشغِّل الأمر (`review-relay`) لا هذا الملفّ.
 */

import type { CoreReviewSignalRecord } from "../db/customer-reviews.js";
import type { MarketplaceUnitOfWork } from "../db/unit-of-work.js";
import type { Clock } from "../domain/time.js";

export type ReviewSignalSendOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "permanent"; readonly error: string }
  | { readonly kind: "transient"; readonly error: string };

/** منفذُ الإرسال — المُحوِّلُ إلى `CoreClient` في حدِّ التشغيل. */
export interface ReviewSignalSender {
  send(signal: CoreReviewSignalRecord): Promise<ReviewSignalSendOutcome>;
}

export interface ReviewSignalRelayOptions {
  readonly uow: MarketplaceUnitOfWork;
  readonly clock: Clock;
  readonly sender: ReviewSignalSender;
  readonly batchSize?: number;
  readonly maxBatches?: number;
  readonly baseDelaySeconds?: number;
  readonly maxDelaySeconds?: number;
}

export interface ReviewSignalRelayReport {
  readonly claimed: number;
  readonly submitted: number;
  readonly retried: number;
  readonly deadLettered: number;
}

export const REVIEW_RELAY_BATCH_SIZE_DEFAULT = 25;
export const REVIEW_RELAY_MAX_BATCHES_DEFAULT = 40;
export const REVIEW_RELAY_BASE_DELAY_SECONDS = 30;
export const REVIEW_RELAY_MAX_DELAY_SECONDS = 3600;

/** تراجعٌ أُسّيٌّ مسقوف: المحاولةُ الأولى الفاشلةُ تنتظر `base`، ثمّ يتضاعف حتى `max`. */
export function reviewRelayBackoffSeconds(attemptsSoFar: number, base: number, max: number): number {
  const exponent = Math.min(Math.max(attemptsSoFar, 0), 20);
  return Math.min(base * 2 ** exponent, max);
}

function addSeconds(iso: string, seconds: number): string {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}

export class ReviewSignalRelay {
  private readonly batchSize: number;
  private readonly maxBatches: number;
  private readonly baseDelay: number;
  private readonly maxDelay: number;

  constructor(private readonly options: ReviewSignalRelayOptions) {
    this.batchSize = options.batchSize ?? REVIEW_RELAY_BATCH_SIZE_DEFAULT;
    this.maxBatches = options.maxBatches ?? REVIEW_RELAY_MAX_BATCHES_DEFAULT;
    this.baseDelay = options.baseDelaySeconds ?? REVIEW_RELAY_BASE_DELAY_SECONDS;
    this.maxDelay = options.maxDelaySeconds ?? REVIEW_RELAY_MAX_DELAY_SECONDS;
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1) throw new RangeError("batchSize must be >= 1");
    if (!Number.isInteger(this.maxBatches) || this.maxBatches < 1) throw new RangeError("maxBatches must be >= 1");
  }

  /** دفعةٌ واحدة في معاملةٍ واحدة: حجزٌ ثمّ إرسالٌ بالترتيبِ ثمّ وسمُ كلِّ صفّ. */
  async runBatch(): Promise<ReviewSignalRelayReport> {
    const { value } = await this.options.uow.write(async ({ stores }) => {
      const now = this.options.clock.now();
      const claimed = await stores.customerReviews.claimDueSignals(now, this.batchSize);
      let submitted = 0;
      let retried = 0;
      let deadLettered = 0;
      for (const signal of claimed) {
        const outcome = await this.safeSend(signal);
        const at = this.options.clock.now();
        if (outcome.kind === "accepted") {
          await stores.customerReviews.markSignalSubmitted(signal.signalSequence, at);
          submitted += 1;
        } else if (outcome.kind === "permanent") {
          await stores.customerReviews.markSignalDeadLettered(signal.signalSequence, { at, error: outcome.error });
          deadLettered += 1;
        } else {
          const delay = reviewRelayBackoffSeconds(signal.attempts, this.baseDelay, this.maxDelay);
          await stores.customerReviews.markSignalRetry(signal.signalSequence, {
            at,
            nextAttemptAt: addSeconds(at, delay),
            error: outcome.error,
          });
          retried += 1;
        }
      }
      return { claimed: claimed.length, submitted, retried, deadLettered };
    });
    return value;
  }

  /** يُفرغ المستحقَّ حتى تفرغ دفعةٌ أو يبلغ سقفَ الدفعات — ولا يدور إلى الأبد. */
  async drain(): Promise<ReviewSignalRelayReport> {
    let total: ReviewSignalRelayReport = { claimed: 0, submitted: 0, retried: 0, deadLettered: 0 };
    for (let batch = 0; batch < this.maxBatches; batch += 1) {
      const report = await this.runBatch();
      total = {
        claimed: total.claimed + report.claimed,
        submitted: total.submitted + report.submitted,
        retried: total.retried + report.retried,
        deadLettered: total.deadLettered + report.deadLettered,
      };
      if (report.claimed === 0 || report.submitted + report.deadLettered === 0) break;
    }
    return total;
  }

  private async safeSend(signal: CoreReviewSignalRecord): Promise<ReviewSignalSendOutcome> {
    try {
      return await this.options.sender.send(signal);
    } catch (error) {
      return { kind: "transient", error: error instanceof Error ? error.message : String(error) };
    }
  }
}
