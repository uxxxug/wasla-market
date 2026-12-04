# ADR-077: تنفيذُ طلبِ المتجرِ ميدانيًّا عبرَ WASLA CORE — فكُّ `delivery` وتجميدُ مهمّةِ المندوب

**Status:** Accepted
**Date:** 2026-12-04
**Decider:** مالكُ البرنامج — «التكليفُ التنفيذيُّ الشاملُ: إتمامُ الربطِ الحقيقيِّ والنهائيِّ بين WASLA CORE وWASLA MARKET» (2026-12-04)، المرحلةُ الرابعة
**Related:** [ADR-076](./ADR-076-integration-through-wasla-core-ownership-freeze.md) · [ADR-026](./ADR-026-store-orders-and-delivery-boundary.md) · Core `contracts/events/market.order.created.v1.schema.json` · Core `contracts/events/core.fulfillment.*.v1.schema.json` · [`packages/core-client`](../../packages/core-client) · [`docs/02-architecture/CORE_INTEGRATION.md`](../02-architecture/CORE_INTEGRATION.md)
**Supersedes:** جزءَ ADR-026 الذي يُنشئُ `delivery_tasks` عندَ وضعِ الطلبِ ويُفوِّضُ `dispatch` مباشرةً. لا يمحو ADR-026: آلةُ حالاتِ الطلبِ التجاريِّ باقيةٌ كما هي.

## Context

- `services/delivery` مختلطٌ (D في سجلِّ ADR-076): الطلبُ التجاريُّ (`store_orders` وأصنافُه ودفترُه وحجزُ المخزونِ ومرآةُ الدفعِ) ملكُ MARKET؛ و«مهمّةُ التوصيلِ» (`delivery_tasks` بحالاتِ المندوبِ، والتفويضُ إلى `dispatch`، ومرآةُ أحداثِ `dispatch_outbox`) تنفيذٌ ميدانيٌّ ملكُه MOVE.
- قبلَ هذا القرارِ كانت معاملةُ وضعِ الطلبِ تكتبُ صفَّ `delivery_tasks` وحدثَ `delivery.task_created`، ولا ناشرَ إنتاجيًّا لـ`delivery_outbox`، ولا مسارَ يصلُ إلى MOVE إلّا عبرَ خدمةِ `dispatch` المجمَّدة.
- CORE تُعلِنُ عقدَ التكاملِ: MARKET يُرسِلُ `market.order.created` v1 إلى `POST /v1/events`؛ CORE تُنسِّقُ مع MOVE وتُعيدُ `core.fulfillment.{created,dispatched,completed,cancelled,executed_after_cancellation}` v1 بـwebhook موقَّعٍ (HMAC-SHA256 على الجسمِ الخام).

## Decision

- **D1 — لا مهمّةَ مندوبٍ جديدة:** وضعُ الطلبِ لا يكتبُ `delivery_tasks` ولا `delivery.task_created`. الجدولُ وصفوفُه التاريخيّةُ وانتقالاتُه ومسارُ القراءةِ `GET /store-orders/:id/delivery-task` (يُجيبُ 404 لطلبٍ جديد) وإلغاءُ مهمّةِ طلبٍ قديمٍ — كلُّها محفوظةٌ (preserved-frozen). والنوعُ `PlacementWrite.task` صارَ `DeliveryTask | null` كي تكونَ إعادةُ التفعيلِ قرارًا لا إعادةَ كتابة.
- **D2 — طلبُ التنفيذِ صندوقُ صادرٍ معاملاتيّ:** تأكيدُ الطلبِ (`placed → confirmed`) يكتبُ صفًّا واحدًا في `delivery_core_fulfillment_requests` **في المعاملةِ نفسِها** (`ON CONFLICT (order_id) DO NOTHING`). مؤكَّدٌ ⇔ مطلوبٌ، لا أحدُهما بلا الآخر.
- **D3 — عاملُ الترحيلِ:** `src/core-bridge/relay.ts` يسحبُ الصفوفَ المستحقّةَ (`FOR UPDATE SKIP LOCKED`، صفٌّ في معاملةٍ قصيرة) ويُرسِلُها `market.order.created` v1 عبرَ `@wasla/core-client`:
  - `event_id` ثابتٌ = معرّفُ الصفِّ ⇒ الإعادةُ الحدثُ نفسُه، وCORE تُجيبُ `first_delivery=false`.
  - `order_id` في الحمولةِ = المعرّفُ العامُّ للطلبِ (`WS-…`) — لا يُعادُ إصدارُه ولا يُغيَّرُ شكلُه.
  - تعذُّرُ CORE (شبكة، 5xx، 429، 408) ⇒ إعادةٌ بتراجعٍ أسّيٍّ؛ رفضُ 4xx ⇒ رسالةٌ ميّتةٌ فورًا؛ استنفادُ المحاولاتِ (12) ⇒ رسالةٌ ميّتة؛ `replayDeadLetters()` يُعيدُها `pending`.
  - `correlation_id` يمرُّ في المظروفِ وفي ترويسةِ `x-correlation-id`.
- **D4 — صندوقُ الوارد:** `POST /core/events` في عمليّةِ `core-bridge` يتحقّقُ من التوقيعِ ثمّ يُسجِّلُ `event_id` في `delivery_core_inbox` ويُطبِّقُ الأثرَ في معاملةٍ واحدة: التكرارُ no-op، وفشلُ الأثرِ يُرجِعُ الصفَّ فتُعيدُ CORE التسليم.
- **D5 — المرجعُ وحدَه يعود:** MARKET يحفظُ `core_fulfillment_id` وحالةَ CORE وسببَ الإغلاقِ/النتيجةَ فقط. لا مرجعَ مهمّةِ MOVE، ولا سائقَ، ولا مركبةَ، ولا رحلة. والحالةُ تتقدّمُ برتبةٍ فلا يُرجِعُ حدثٌ متأخّرٌ (`dispatched`) صفًّا `completed`؛ و`executed_after_cancellation` يلي `cancelled` بقصد.
- **D6 — المستأجرُ في CORE:** نشرُ MARKET يعملُ تحتَ منظّمةِ CORE واحدةٍ (`WASLA_CORE_ORGANIZATION_ID`)، وخدمةُ `delivery` تُرفَضُ في `NODE_ENV=production` بدونِها. ربطُ كلِّ متجرٍ بمنظّمةِ CORE خاصّةٍ به قرارٌ لاحقٌ يُضيفُ عمودًا لا يُغيِّرُ هذا العقد.
- **D7 — عمليّةٌ مستقلّةٌ لا تعديلَ لحدِّ HTTP المحكوم:** `pnpm --filter @wasla/delivery-service core-bridge` يُشغِّلُ العاملَ والمستقبِلَ و`/health` و`/ready` و`/metrics-lite` (رصيدُ الطلباتِ بالحالةِ وعمرُ أقدمِ معلَّق).

## Consequences

- ترحيلٌ إضافيٌّ واحدٌ (`drizzle/0007_core_fulfillment_bridge`) بجدولَينِ جديدَين؛ لا عمودَ يُعدَّلُ ولا يُسقَط. الترجعُ يُسقِطُ الجدولَينِ الجديدَينِ وحدَهما، ومُثبَتٌ على قاعدةٍ مأهولة.
- حالةُ الطلبِ التجاريِّ (`delivered`/`failed`) **لا تُحرَّكُ بعدُ** من أحداثِ CORE: الحالةُ تُحفَظُ على صفِّ الطلبِ إلى CORE وتُقرأُ منه. ربطُها بآلةِ ADR-026 دفعةٌ لاحقةٌ مسمّاة.
- `delegateToDispatch` ومرآةُ `dispatch_outbox` (`relay.ts`) تبقى شفرةً واختباراتٍ بلا تركيبٍ إنتاجيٍّ — مجمَّدةٌ كما كانت.
- الاستعادةُ: إزالةُ `coreFulfillment` من جذرِ التركيبِ توقفُ الطلبَ الجديدَ؛ إعادةُ إنشاءِ المهمّةِ تتطلّبُ قرارًا يُعيدُ ملكيّةَ التنفيذِ إلى MARKET (ADR-076 D4).
