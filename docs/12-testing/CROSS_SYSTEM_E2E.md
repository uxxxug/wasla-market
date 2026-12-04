# اختباراتُ التكاملِ العابرةِ للأنظمة — MARKET ⇄ CORE ⇄ MOVE

**البند:** M8-04 · **القرار:** [ADR-076](../15-decisions/ADR-076-integration-through-wasla-core-ownership-freeze.md) · [ADR-077](../15-decisions/ADR-077-store-order-fulfillment-through-wasla-core.md) · Move ADR 0339.
**آخرُ قياس:** 2026-12-04 — محلّيٌّ لا في CI (CORE مستودعٌ خاصٌّ بلا مفتاحِ سحبٍ في CI هذا المستودع).

## ما يعملُ فعلًا في الاختبار

| النظام | ما يعمل | قاعدتُه |
| --- | --- | --- |
| WASLA CORE | الواجهةُ `node dist/server.js` ومعالجُ الأحداثِ `node dist/relay.js` (المستودعُ `uxxxug/wasla-core`) | PostgreSQL مستقلّة (`core_it`) |
| WASLA MARKET | حالاتُ استخدامِ الطلبِ التجاريِّ + عمليّةُ الجسرِ الحقيقيّةُ `startCoreBridge` (مُرحِّلُ outbox + صندوقُ واردٍ موقَّع) | PostgreSQL مستقلّة (`delivery_it`) |
| MOVE (محاكٍ) | خادمٌ يستقبلُ `core.fulfillment.created` موقَّعًا من CORE فقط، ويجيبُ CORE فقط بـ`move.job.*` باعتمادِ خدمةِ `wasla-move` | — |

لا جدولَ مشترك، ولا قراءةَ عابرةً للقواعد، ولا عنوانَ لـMOVE لدى MARKET ولا العكس. CORE لا يُسلِّمُ إلّا إلى `https` فالمستقبِلانِ خلفَ TLS بشهادةٍ محلّيّة.

## الوصفةُ المحلّيّة (بلا أيِّ سرٍّ في المستودع)

1. شغِّل CORE بقاعدتِه: `DATABASE_URL=… NODE_ENV=production node dist/server.js` ثمّ `NODE_EXTRA_CA_CERTS=<ca.pem> DATABASE_URL=… NODE_ENV=production node dist/relay.js`.
2. أنشئ منظّمةً واعتماداتِ `wasla-market` و`wasla-move` ومشغِّلًا بـ`npm run bootstrap:credential` في CORE (تبقى الرموزُ خارجَ المستودع).
3. أصدِر CA وشهادةَ `localhost/127.0.0.1` محلّيًّا (`openssl`).
4. صدِّر `WASLA_CORE_E2E_URL` · `WASLA_CORE_E2E_ORG` · `WASLA_CORE_E2E_MARKET_TOKEN` · `WASLA_CORE_E2E_MOVE_TOKEN` · `WASLA_CORE_E2E_OPERATOR_TOKEN` · `WASLA_CORE_E2E_MARKET_SECRET` · `WASLA_CORE_E2E_MOVE_SECRET` (≥ 32 حرفًا) · `WASLA_CORE_E2E_TLS_CERT` · `WASLA_CORE_E2E_TLS_KEY` · `DATABASE_URL` (قاعدةُ delivery).
5. `pnpm --filter @wasla/delivery-service exec vitest run --config vitest.integration.config.ts src/__tests__/core-cross-system.integration.test.ts`

يُسجِّلُ الاختبارُ اشتراكاتِ CORE (`/v1/event-subscriptions`) بنفسِه عبرَ المشغِّل. بلا هذه المتغيّراتِ يُتخطّى ولا يُفشِل.

## مصفوفةُ السيناريوهاتِ الـ22

| # | السيناريو | الحالة | الدليل |
| --- | --- | --- | --- |
| 1 | إنشاءُ مستخدمٍ والتعرّفُ عليه عبرَ CORE | ✓ CORE حقيقيّ | `packages/core-client/src/__tests__/core.integration.test.ts` S1 |
| 2 | تسجيلُ الدخولِ والتحقّقُ من الجلسة | ✓ CORE حقيقيّ | S2 |
| 3 | انتهاءُ الجلسةِ وإلغاؤها | ✓ CORE حقيقيّ | S3 · S3b |
| 4 | صلاحيّاتُ المستخدمِ العاديّ | ✓ CORE حقيقيّ | S4/S7 |
| 5 | صلاحيّاتُ التاجر | ✓ CORE حقيقيّ | S5/S6 |
| 6 | صلاحيّاتُ موظّفِ المتجر | ✓ CORE حقيقيّ | S5/S6 |
| 7 | رفضُ غيرِ المخوَّل | ✓ CORE حقيقيّ | S4/S7 · S7b |
| 8 | ربطُ المتجرِ بهويّةِ CORE | ✗ لم يُنفَّذ | ملفُّ المتجرِ ما زالَ يُفتاحُ بـ`WS-`؛ قرارُ الربطِ مفتوح (`CORE_INTEGRATION.md` §6) |
| 9 | المنتجُ والمخزون | ✓ داخلَ MARKET (ملكُه) | اختباراتُ `services/marketplace` و`services/delivery` القائمة |
| 10 | الطلبُ التجاريّ | ✓ | `core-cross-system.integration.test.ts` — تأكيدُ الطلبِ يكتبُ طلبَ تنفيذٍ في معاملتِه |
| 11 | طلبُ التنفيذِ الميدانيِّ عبرَ CORE إلى MOVE | ✓ عابرٌ للأنظمة | الاختبارُ الأوّل: CORE ينشئُ التنفيذَ ويُسلِّمُ `core.fulfillment.created` إلى MOVE |
| 12 | استقبالُ حالةِ التنفيذ | ✓ عابرٌ للأنظمة | الاختبارُ الأوّل (`dispatched` ← `completed`) والثاني (رفضُ MOVE ⇒ إكمالٌ فاشلٌ بلا تراجع) |
| 13 | إشعارٌ عبرَ CORE | ✗ لم يُربَط | قناةُ Telegram في CORE مُنفَّذة (PR #61) لكنّ MARKET لا يطلبُ إشعارًا منها بعد |
| 14 | الثقةُ عبرَ CORE | ◐ | S14: التقييمُ إشارةٌ إلى CORE ونصُّ المراجعةِ يبقى في MARKET؛ لا مُنتِجَ إنتاجيًّا لـ`market.review.rated` بعد |
| 15 | انقطاعُ CORE ثمّ عودتُه | ✓ عابرٌ للأنظمة | الاختبارُ السادس: الطلبُ ينتظرُ في outbox، يُعاد بتراجعٍ، ويكتملُ بعدَ العودة · S15 (فشلٌ مغلق 503) |
| 16 | إعادةُ تسليمِ الحدثِ نفسِه | ✓ | الاختبارُ الثالث (CORE ⇒ MARKET) · S10/S16 (MARKET ⇒ CORE: `first_delivery: false`) |
| 17 | فشلُ المستهلِكِ بعدَ الاستلام | ✓ | `core-bridge.integration.test.ts`: فشلُ الأثرِ يُرجِعُ صفَّ الصندوقِ فيُعيدُ CORE التسليم |
| 18 | سباقٌ على الهويّةِ نفسِها | ✓ CORE حقيقيّ | S18 · وسباقُ مُرحِّلَينِ على صفٍّ واحدٍ في `core-bridge.integration.test.ts` |
| 19 | منعُ التكرارِ وتعارضُ المعرّفات | ◐ | S1 (لا حسابَ مكرَّر) · معرّفاتُ `WS-` لم تُمسَّ؛ دمجُ الحساباتِ القديمةِ قرارٌ مفتوحٌ لا يُنفَّذُ صامتًا |
| 20 | الخدماتُ المجمَّدةُ لا تكتب | ✓ | `packages/ownership` (18 حارسًا · رمزُ خروجٍ 78) · الاختبارُ الأوّل: عددُ `delivery_tasks` لا يتغيّر |
| 21 | لا اتصالَ مباشرًا بين MARKET وMOVE | ✓ عابرٌ للأنظمة | MOVE يستقبلُ أحداثًا بمُنتِجِ `wasla-core` موقَّعةً فقط · الاختبارُ الخامس: كلٌّ منهما يُرفَضُ إن ادّعى أحداثَ الآخر (403) |
| 22 | لا هويّةَ/صلاحيّاتِ/ثقةَ موازيةً نشطةً في MARKET | ◐ | خدماتُ CORE المنسوخةُ مجمَّدة (`identity`، `reputation`…)؛ لكنّ مكتباتِ `auth-sdk`/`authz-policy`/`service-auth` الداخليّةَ ما زالت تُستخدَمُ بين خدماتِ MARKET ولم تُستبدَل |

✓ مُثبَتٌ بتشغيل · ◐ جزئيّ · ✗ لم يُنفَّذ — لا يُعَدُّ مكتملًا ما لم يكن ✓.
