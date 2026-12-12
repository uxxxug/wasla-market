/**
 * أمرُ ترحيلِ إشاراتِ التقييمِ إلى CORE (ADR-078 · CLM-0760) — حدُّ تشغيلٍ يقرأ البيئة.
 *
 * يُفرغ المستحقَّ مرّةً ثمّ يخرج؛ والتشغيلُ الدوريُّ (مؤقِّتُ النظامِ على الخادمِ المحلّيّ أو
 * مهمّةٌ مُجدولةٌ في المُنسِّق) من مسؤوليّةِ النشر لا هذا الملفّ — فلا مؤقّتَ في المصدر.
 * ويسقط بغيابِ `DATABASE_URL` أو إعدادِ CORE: مُرحِّلٌ لا يعرف وجهتَه لا يُخمّنها.
 *
 * التشغيل: `DATABASE_URL=… WASLA_CORE_URL=… WASLA_CORE_SERVICE_TOKEN=… pnpm --filter @wasla/marketplace-service review-relay`
 */
import { coreClientFromEnv } from "@wasla/core-client";

import { ReviewSignalRelay } from "../app/review-signal-relay.js";
import { systemClock } from "../app/runtime.js";
import { createMarketplaceDb } from "../db/client.js";
import { MarketplaceUnitOfWork } from "../db/unit-of-work.js";
import { CoreReviewSignalSender } from "./core-review-signal-sender.js";

export async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required to run the review relay");
  const sender = new CoreReviewSignalSender(coreClientFromEnv(process.env));
  const { pool, db } = createMarketplaceDb({ connectionString, max: 2 });
  try {
    const relay = new ReviewSignalRelay({ uow: new MarketplaceUnitOfWork(db), clock: systemClock, sender });
    const report = await relay.drain();
    process.stdout.write(
      `review relay · claimed=${report.claimed} submitted=${report.submitted} retried=${report.retried} dead_lettered=${report.deadLettered}\n`,
    );
    if (report.deadLettered > 0) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

await main();
