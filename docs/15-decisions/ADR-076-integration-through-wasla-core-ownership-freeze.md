# ADR-076: التكاملُ عبرَ WASLA CORE — سجلُّ الملكيّةِ وتجميدُ ما خرجَ من نطاقِ Market بلا حذف

**Status:** Accepted
**Date:** 2026-12-04
**Decider:** مالكُ البرنامج — «التكليفُ التنفيذيُّ الشاملُ: إتمامُ الربطِ الحقيقيِّ والنهائيِّ بين WASLA CORE وWASLA MARKET» (2026-12-04)
**Related:** Move [`docs/adr/0339-integration-through-core-separate-repositories.md`](https://github.com/uxxxug/waslah-move/blob/main/docs/adr/0339-integration-through-core-separate-repositories.md) · Move `docs/wasla/integration/source-of-truth-map.md` · Core [`docs/data-ownership.md`](https://github.com/uxxxug/wasla-core/blob/main/docs/data-ownership.md) · Core ADR 0022 · [`packages/ownership/component-ownership.json`](../../packages/ownership/component-ownership.json) · [`docs/02-architecture/COMPONENT_OWNERSHIP_REGISTER.md`](../02-architecture/COMPONENT_OWNERSHIP_REGISTER.md)
**Correction (2026-12-16 · CLM-0777 · F-07, by addition):** the two links above name pre-organisation slugs. `uxxxug/waslah-move` is not the current Move product repository and must not be used; the same ADR lives at [`waslah-app/move-pro` · `docs/adr/0339-integration-through-core-separate-repositories.md`](https://github.com/waslah-app/move-pro/blob/main/docs/adr/0339-integration-through-core-separate-repositories.md), and Core is [`waslah-app/core` · `docs/data-ownership.md`](https://github.com/waslah-app/core/blob/main/docs/data-ownership.md). The decision text is unchanged.
**Supersedes:** لا شيء. يُقيِّدُ تشغيلَ خدماتٍ قائمةٍ ولا يمحو قرارًا سابقًا.

## Context

- المنظومةُ ثلاثةُ مستودعاتٍ منفصلةٍ بثلاثِ قواعدِ بياناتٍ: CORE (الهويّةُ، الجلساتُ، الأدوارُ والصلاحيّاتُ، الثقةُ، الشبكةُ، الخدماتُ المشتركةُ)، MARKET (التجّارُ، المتاجرُ، المنتجاتُ، المخزونُ، الطلبُ التجاريُّ، البحثُ التجاريُّ، محتوى المراجعات)، MOVE (السائقون، المركباتُ، الإتاحةُ، الرحلاتُ، المطابقةُ، الإسنادُ، التتبّعُ، التنفيذُ الميدانيّ).
- MARKET بُنيَ قبلَ هذا الفصلِ منصّةً كاملةً: فيه اليومَ خدماتٌ تملكُها CORE (`identity` · `audit` · `billing` · `subscriptions` · `support` · `geography` · `negotiations` · `reputation`) وخدماتٌ تملكُها MOVE (`drivers` · `dispatch` · `matching` · `orders` · `driver-bot` · `driver-mini-app`) وخدماتٌ مختلطةٌ (`delivery` · `customers` · `customer-bot` · `customer-mini-app` · `admin-portal`).
- القاعدةُ الحاكمةُ: لا حذفَ لملفٍّ أو جدولٍ أو بياناتٍ أو ترحيلٍ أو سجلٍّ تاريخيٍّ؛ ما خرجَ من نطاقِ MARKET **يُجمَّدُ ويُحفَظُ** ويُوثَّقُ بديلُه وشروطُ إعادةِ تفعيلِه.

## Decision

- **D1 — سجلٌّ واحدٌ مقروءٌ آليًّا:** `packages/ownership/component-ownership.json` يُصنِّفُ كلَّ مجلّدٍ تحتَ `services/` و`bots/` و`apps/` (A سوق · B نواة · C حركة · D مختلط · E غيرُ محسوم) بحالةٍ من أربعٍ: `active` · `partially-frozen` · `frozen` · `empty-placeholder`، مع الجداولِ والبديلِ وشرطِ الإحياء.
- **D2 — التجميدُ في نقطةِ التشغيلِ لا في الشفرة:** كلُّ سكربتٍ يُشغِّلُ حزمةً مجمَّدةً (`start` · `dev` · `preview` · `db:migrate` · `db:push` · `sweep:idempotency`) يمرُّ أوّلًا بـ`packages/ownership/gate.mjs`، فتخرجُ العمليّةُ بالرمزِ 78 قبلَ أن يوجدَ مستمعٌ أو اتّصالٌ بقاعدةٍ أو عاملٌ. ومدخلُ الحاويةِ يُنفِّذُ `start` نفسَه فيرثُ الحكمَ.
- **D3 — المختلطُ لا يُجمَّدُ كلُّه:** الجزءُ التجاريُّ يبقى عاملًا؛ والجزءُ الخارجُ يُغلَقُ بأضيقِ وسيلةٍ صادقةٍ: متغيّراتُ بيئةٍ تُعيدُ فتحَه تُرفَضُ عندَ الإقلاعِ (`env_refusals`)، فتعودُ المنافذُ القائمةُ إلى سلوكِها «غيرُ مُهيَّأٍ ⇒ رفضٌ» المكتوبِ أصلًا.
- **D4 — لا تجاوزَ بالبيئة:** إعادةُ التفعيلِ قرارٌ معماريٌّ مقبولٌ يُعيدُ الملكيّةَ إلى MARKET ثمّ تغييرُ الحالةِ في السجلِّ بمراجعةٍ — لا علَمٌ يُضبَطُ على مضيفٍ واحد. والاختبارُ يُثبِتُ أنّ البوّابةَ لا تقرأُ متغيّرًا سوى المرفوضة.
- **D5 — الحفظُ محروسٌ:** اختباراتُ `packages/ownership` تُسقِطُ أيَّ تغييرٍ يحذفُ جدولًا مُسجَّلًا من عقدِ مخطَّطِه، أو ترحيلًا من سجلِّه، أو شفرةَ مكوّنٍ مجمَّد، أو يُضيفُ مكوّنًا غيرَ مصنَّف، أو يجعلُ حزمةً نشطةً تعتمدُ على مجمَّدة، أو خدمةً نشطةً تقرأُ عنوانَ خدمةٍ لـMOVE.
- **D6 — البديلُ عبرَ CORE وحدَها:** لا اتّصالَ مباشرًا من MARKET بـMOVE، ولا قراءةَ لقاعدةِ منتجٍ آخر. الهويّةُ والجلسةُ والصلاحيّاتُ والثقةُ تُطلَبُ من CORE؛ والتنفيذُ الميدانيُّ يُطلَبُ بحدثِ `market.order.created.v1` إلى CORE وتعودُ حالتُه بأحداثِ `core.fulfillment.*`.

## Consequences

- لا يُحذَفُ ولا يُسقَطُ ولا يُفرَّغُ أيُّ جدولٍ، ولا تُعادُ معرّفاتُ `WS-`/`WSL-`.
- اختباراتُ الخدماتِ المجمَّدةِ ووظائفُ CI الخاصّةُ بها **تبقى تعملُ** على قواعدَ اختباريّةٍ: الشفرةُ محفوظةٌ ومُثبَتةٌ، والتجميدُ يمنعُ تشغيلَها لا اختبارَها.
- ما بقيَ مختلطًا في الكتابةِ (صفُّ `delivery_tasks` يُكتَبُ داخلَ معاملةِ وضعِ الطلبِ) مسمّىً في السجلِّ بحالتِه الحقيقيّةِ، وفكُّه دفعةٌ مستقلّةٌ. (أُنجِزَ الفكُّ في [ADR-077](ADR-077-store-order-fulfillment-through-wasla-core.md) · CLM-0704.)
- الاستعادةُ: إزالةُ البوّابةِ من سكربتاتِ الحزمِ تُعيدُ الحالَ قبلَ هذا القرار؛ لا بياناتَ تتغيّر.
