# CLM-0784 — الإنتاجُ يرفضُ التخزينَ في الذاكرة: قياسٌ قبلَ وبعد

- **الأساس:** `main` عندَ `cfa1d96d` (دمجُ #76).
- **البيئة:** Node 26.15.0 · pnpm 9.15.9 · `pnpm install --frozen-lockfile` · لا قاعدةَ ولا شبكةَ خارجيّة.

## العيبُ مقيسًا على `cfa1d96d`

`customers-service` بـ`NODE_ENV=production` و`DATABASE_URL` فارغ، ومفاتيحُ خدمةٍ صالحة
(`WASLA_SERVICE_AUTH_KEYS`/`WASLA_SERVICE_AUTH_ACTIVE_KID`) وعنوانُ مخزنِ إعادةٍ
(`WASLA_SERVICE_TOKEN_REPLAY_URL` إلى منفذٍ مغلق) و`IDENTITY_SERVICE_URL=http://127.0.0.1:1`:
العمليّةُ استمعت، و`GET /health` ⇒
`200 {"status":"degraded","service":"customers-service","persistence":"memory","order_intake":"unconfigured"}`.

## الاختبارات

| الاختبار | على `cfa1d96d` (بلا الإصلاح) | مع الإصلاح |
| --- | --- | --- |
| `packages/resilience/src/__tests__/production-refuses-memory.boot.test.ts` (يُقلِعُ `src/http/server.ts` لكلِّ خدمةٍ من الاثنتي عشرةَ بالبيئةِ أعلاه) | **0/12** — عشرٌ «listened in memory mode» واثنتان (`billing`، `support`) «stayed alive» حتى المهلة | **12/12** — كلٌّ يخرجُ برمزٍ غيرِ صفريٍّ ويُسمّي `DURABLE_PERSISTENCE_REQUIRED` والمتغيّر |
| `packages/bot-runtime/src/__tests__/config.test.ts` (حالاتُ الإنتاجِ الثلاثُ لكلِّ بوت) | **3 فشلت** من 28 | 28/28 |
| `packages/resilience/src/__tests__/durable-persistence.test.ts` (وحدة) | — (الوحدةُ جديدة) | ناجح |

طريقةُ «قبل»: `git stash push -- services packages/bot-runtime` (أي إبقاءُ الاختباراتِ وإزالةُ الربطِ) ثمّ إعادةُ التشغيل.

## لا انحدار

- `pnpm -r test` لـ`packages/resilience` والخدماتِ الاثنتي عشرة: كلُّها ناجحة
  (resilience 93 · audit 26 · billing 118 · customers 154 · dispatch 273 · drivers 224 · geography 85 ·
  identity 88 · matching 187 · negotiations 260 · orders 664 · reputation 297 · support 129).
- `packages/bot-runtime`: 212/212.
- `pnpm -r typecheck` للحزمِ الأربعَ عشرةَ المعدَّلة: ناجح.
- لا سيرَ عملٍ في `.github/workflows` يُقلِعُ الصورةَ بلا قاعدة (`rg "docker run|compose up"`: قواعدُ Postgres فقط).

## غيرُ المقيس

- إقلاعُ الصورةِ المبنيّةِ (`dist/`) نفسِها؛ الاختبارُ يُقلِعُ المصدرَ عبرَ `tsx`، والحارسُ في الشيفرةِ نفسِها.
- `integration`/`db-integration-shared` (تحتاجُ Postgres؛ لا تعتمدُ على `NODE_ENV=production`)؛ الحكمُ لـCI.

## الأساسُ الآليّ

أُعيدَ توليدُه بـ`bash scripts/baseline.sh --log docs/12-testing/baseline-sources/2026-12-09T0400Z-verify.txt`
(المصدرُ الحركيُّ نفسُه الذي يحملُه الأساسُ على `main`): تغيّرَ `test_files_tracked` من 603 إلى 605
بملفَّي الاختبارِ الجديدين وحدَهما، و`risks_not_closed` باقٍ 27 لأنّ RISK-0075 مُقفَل.
