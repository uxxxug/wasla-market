# عقدُ الإقلاع: الإنتاجُ يرفضُ التخزينَ في الذاكرة (CLM-0784)

> **الحالة:** نافذٌ مع دمجِ CLM-0784. **المصدر:** `packages/resilience/src/durable-persistence.ts`.

## القاعدة

اثنتا عشرةَ خدمةً ووقتُ تشغيلِ البوتات تنتقلُ إلى مخازنَ في الذاكرةِ إن غابَ عنوانُ قاعدتِها.
خارجَ الإنتاجِ هذا تيسيرٌ معلَنٌ للتطويرِ والاختبار. تحتَ `NODE_ENV=production` (القيمةُ التي
تضبطُها طبقةُ التشغيلِ في `Dockerfile`) يعني فقدانَ كلِّ كتابةٍ عندَ أوّلِ إعادةِ تشغيل، و`/health`
يُجيبُ 200 مع ذلك. لذلك صارَ الإقلاعُ نفسُه يفشلُ قبلَ بناءِ أيِّ مُكيِّفٍ أو فتحِ المنفذ:

```
DURABLE_PERSISTENCE_REQUIRED: <service> refuses to start with in-memory persistence under NODE_ENV=production — set <VAR> (memory stores lose every write on restart).
```

لا متغيّرَ تجاوزٍ. الإنتاجُ إمّا معه عنوانُ قاعدتِه وإمّا لا يُقلِع.

## الخدماتُ المحروسةُ بهذا الطلب

| الخدمة | المتغيّرُ المطلوبُ في الإنتاج |
| --- | --- |
| `audit-service` | `DATABASE_URL` |
| `billing-service` | `BILLING_DATABASE_URL` |
| `customers-service` | `DATABASE_URL` |
| `dispatch-service` | `DATABASE_URL` |
| `drivers-service` | `DATABASE_URL` |
| `geography-service` | `DATABASE_URL` |
| `identity-service` | `DATABASE_URL` |
| `matching-service` | `DATABASE_URL` |
| `negotiations-service` | `DATABASE_URL` |
| `orders-service` | `DATABASE_URL` |
| `reputation-service` | `DATABASE_URL` |
| `support-service` | `DATABASE_URL` |
| `customer-bot` · `driver-bot` · `partner-bot` (`@wasla/bot-runtime`) | `DATABASE_URL` (مخازنُ القنواتِ: منعُ تكرارِ التحديثاتِ وطابورُ إعادةِ التسليم) |

## ما كانَ مغلقًا قبلَ هذا الطلب (لم يتغيّر)

- `delivery` و`search`: يرفضانِ الإقلاعَ بلا قاعدة.
- `marketplace` و`subscriptions`: يُقلِعانِ ويردّانِ 503 في نمطِ الذاكرة.
- `partners`: Postgres فقط.
- مخزنُ منعِ إعادةِ رموزِ الخدمة (`@wasla/service-auth`، RISK-0015) يرفضُ نمطَ الذاكرةِ في الإنتاجِ منذُ 2026-09.

## ما لا يغطّيه

- `NODE_ENV=staging` (قيمةُ Terraform لبيئةِ staging) لا تُحرَس: staging قد يعملُ في الذاكرة عمدًا.
- الحارسُ يقرأُ وجودَ العنوانِ لا صحّةَ الاتصال؛ فشلُ الاتصالِ يبقى لفحوصِ الصحّةِ القائمة (`attachDatabaseHealth`).
- `billing` يبقى على `InMemoryPaymentGateway` حتى في نمطِ Postgres (قرارُ مالكٍ M5-17P، خارجَ هذا الطلب).
