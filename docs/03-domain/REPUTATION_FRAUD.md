# نموذج مجال السمعة وإشارات الاحتيال — Reputation & Fraud

> **الطور:** 09 · **القرار الحاكم:** [ADR-014](../15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md)
> **العقود الكنسية:** [`services/reputation/contracts/`](../../services/reputation/contracts/README.md)
> **الأنواع المُكتبة:** `packages/contracts/reputation/` (`@wasla/contracts-reputation`)
> **الحالة:** عقود كنسية فقط (MR 1/6) — لا `src/` بعد

---

## 1. الحدّ في سطر واحد

> **تملك السمعة «ماذا فعل هذا الشخص وكيف يُقاس»، ولا تملك «ماذا نفعل به».**

الطور 08 أنهى السؤال «بكم؟». وهذه المرحلة تجيب السؤال الذي يسبق كل مطابقةٍ قادمة: **بمن نثق،
وعلى أيّ دليل؟** والدليل ليس رأياً: كل نقطةٍ في هذا الطور تعود إلى **حدثٍ منشور** من محرّك
الطلب، وكل رتبةٍ تعود إلى **نسخة قواعد مُرقّمة**، وكل إشارةٍ تعود إلى **قاعدةٍ مُسمّاة بعتبةٍ
مُعلَنة**.

والأهمّ ما لا تملكه: **هذه الخدمة لا تعاقب**. لا تُوقف سائقاً ولا تحجب عميلاً ولا تُغيّر سعراً.
تُعلن حقائق، ويبني عليها غيرُها في خدمته ويملك أثره.

---

## 2. المفاهيم الخمسة

| المفهوم | ما هو | ما ليس هو |
|---|---|---|
| **الواقعة** `reputation_facts` | صفٌّ append-only يقول «حدث كذا، مصدرُه هذا الحدث بهذا الترتيب» | ليست رأياً ولا تقييماً: لا واقعة بلا `source_event_id` |
| **النتيجة** `reputation_scores` | رقمٌ **مُشتقّ** من الدفتر بنسخة قواعد، قابلٌ لإعادة البناء كاملاً | ليست رصيداً يُضاف إليه ويُخصم منه: لا مسار يضبطها يدوياً |
| **الرتبة** `tier` | تسميةٌ مُشتقّة من النتيجة وعتبات النسخة | ليست صلاحيةً ولا حُكماً: `under_watch` تُقرأ ولا تُنفَّذ |
| **التقييم** `reputation_ratings` | درجةٌ 1..5 ورمزُ سببٍ من قائمة مُقفلة، مقيَّدٌ بطلبٍ مكتمل ونافذة | ليس تعليقاً: لا عمود نصٍّ حرّ في المخطّط أصلاً |
| **إشارة الاحتيال** `fraud_signals` | ملاحظةٌ تشرح نفسها: قاعدةٌ · نافذةٌ · عددٌ مرصود · عتبة | ليست حُكماً ولا احتمالاً: لا عمود `state` ولا نموذج تصنيف |

---

## 3. مسار الحياة

```text
حدثٌ منشور من محرّك الطلب (Phase 06/07)
  order.status_changed · order.assignment_resolved
        │
        ▼
  POST /reputation/facts ──────────► fact (append-only)
        │   المفتاح: (شخص × نوع × طلب × source_sequence)
        │   إعادةُ التسليم نفسها → 200 + duplicate:true  (لا نقطة ثانية)
        │   حدث: reputation.fact_recorded
        │
        ├──► إعادة حسابٍ فوريّة للنتيجة من الدفتر
        │      حدث: reputation.score_recomputed  (trigger=fact_recorded)
        │      وإن تغيّرت الرتبة: reputation.tier_changed
        │
        ├── POST /reputation/ratings ──► rating + fact(rating_received)
        │      شروطه: طلبٌ له واقعةُ اكتمال · لا تقييمَ ذاتيّ · الطرف الآخر · داخل النافذة
        │      حدث: reputation.rating_submitted
        │
        ├── POST /reputation/scores/{type}/{id}/recompute ──► إعادة بناءٍ صريحة
        │      حدث: reputation.score_recomputed  (trigger=manual_recompute)
        │
        └── POST /reputation/tick ────► المستحقّ: تلاشي القديم · إعادة الحساب الدورية
               │                        · تقييمُ قواعد الاحتيال على النوافذ المتحرّكة
               حدثان: reputation.score_recomputed (trigger=tick)
                      reputation.fraud_signal_raised
```

### أنواع الوقائع السبعة

`order_completed` · `order_cancelled_by_customer` · `order_cancelled_by_driver` ·
`assignment_accepted` · `assignment_rejected` · `assignment_timed_out` · `rating_received`.

كلٌّ منها له **مصدرٌ منشور اليوم** — لا نوعَ في العقد بلا مُنتِج. ونوعٌ بلا وزنٍ مُعلَن في
`reputation_rule_weights` **يُرفض** بـ`REPUTATION_RULE_WEIGHT_MISSING` ولا يُهمَل بصمت: وزنٌ
افتراضيّ صفر يُخفي واقعةً لا يعرف أحدٌ أنّها أُهملت، والصمت أخطر من الرفض.

### الرتب الأربع

`new` (وقائعُها دون `min_facts_for_score`) → `standard` · `trusted` · `under_watch`. **كلّها
مُشتقّة**، ولا مسار يضبط أيّاً منها. و`new` لا تجتمع مع تاريخٍ محسوب
(`ck_reputation_scores_new_has_no_history`): الرتبة تصف حالةَ المعرفة لا المزاج.

---

## 4. القواعد التي تحرسها القاعدة لا الكود وحده

| القاعدة | الحارس |
|---|---|
| واقعةٌ واحدة لكل (شخص × نوع × طلب × ترتيب) — at-least-once | `ux_reputation_facts_source` |
| النتيجة لا تُسجَّل سالبة | `ck_reputation_scores_non_negative` |
| رتبة `new` لا تجتمع مع تاريخٍ محسوب | `ck_reputation_scores_new_has_no_history` |
| تقييمٌ واحد لكل (طلب × مُقيِّم × مُقيَّم) | `ux_reputation_ratings_order_pair` |
| لا يُقيّم أحدٌ نفسه | `ck_reputation_ratings_no_self` |
| العميل يُقيّم السائق والعكس، لا جانبٌ نفسه | `ck_reputation_ratings_cross_side` |
| الدرجة بين 1 و5 | `CHECK (stars BETWEEN 1 AND 5)` |
| إشارةٌ لا تُرفع دون عتبتها | `ck_fraud_signals_over_threshold` |
| إشارةٌ واحدة لكل (قاعدة × شخص × نافذة) — النبضة تُعاد ولا تُكرّرها | `ux_fraud_signals_rule_window` |
| نافذةٌ تنتهي بعد أن تبدأ | `ck_fraud_signals_window_order` |
| حدود النتيجة وترتيب العتبات من نسخةٍ مُرقّمة | `ck_reputation_rulesets_score_bounds` · `ck_reputation_rulesets_tier_order` |

---

## 5. الزمن

النبضةُ بابٌ واحد: `POST /reputation/tick`. ولا مؤقّت في الذاكرة، ولا `cron` داخل الخدمة
(سابقة الأطوار 07 · 08). والاستحقاق مُخزَّن ومفهرس: `next_recompute_at` مع
`ix_reputation_scores_recompute_due`.

والتلاشي **حسابُ نبضةٍ مسجَّل** لا دالّةٌ تُطبَّق لحظة القراءة: دالّةُ قراءةٍ تُعطي جوابين في
دقيقتين وتُفسد كل مقارنة. و`decay_half_life_days` رقمٌ في نسخة القواعد لا ثابتٌ في الكود.

وكل واقعةٍ تفصل `occurred_at` (متى حدث في العالم) عن `recorded_at` (متى سمعنا): خلطُهما يجعل
النافذة المتحرّكة تكذب عند أوّل إعادة تسليم. وكل حدث يحمل `occurred_for`: إعادةُ تشغيلٍ تؤجّل
الاكتشاف ولا تُغيّر **متى** وقع.

---

## 6. الخصوصية

| ما يُخزَّن | ما لا يعبر أي حدث | ما لا يُخزَّن أصلاً |
|---|---|---|
| مُعرّفات عامّة opaque (`WS-…` · `ORD-…`) | اسم · هاتف · إحداثية · `chat_id` | نصٌّ حرّ كتبه مستخدم · بيانات شخصية · مُعرّف قناة |
| الدرجة ورمزُ السبب | تعليقُ التقييم (**لا وجود له في العقد**) | عمود `comment` أو `note` أو `review_text` |
| العدد المرصود والعتبة | قرارٌ أو توصيةُ عقوبة | عمود `state` أو `is_fraudster` على إشارة |

الحارس آليّ: `REPUTATION_EVENT_FORBIDDEN_FIELDS` تُفحص على كل مفاتيح كل حمولة في
`packages/contracts/reputation/src/__tests__/events.test.ts`، وحارسٌ سالب في `schema.test.ts`
يمنع عمود النصّ الحرّ من الدخول لاحقاً بحسن نيّة. والانضباط اليدويّ ينهار عند أوّل تعديلٍ
مستعجل، فلذلك لا يُترك حدّ الخصوصية للمراجعة البشرية.

---

## 7. ما تعتمد عليه وما لا تعرفه

```text
orders     → reputation   (حدثان منشوران: order.status_changed · order.assignment_resolved)
reputation ↛ orders       (لا نداءَ صادر ولا قراءةَ قاعدة ولا FK ولا استطلاع)
reputation ↛ drivers      (لا إيقاف ولا تعليقَ أهليّة: تلك ملكُ services/drivers · ADR-012 القرار 3)
reputation ↛ dispatch     (لا ترتيبَ مرشّحين هنا: المطابقة تقرأ الحدث وتقرّر في خدمتها)
```

**ما لا تعرفه السمعة:** آلةُ حالة الطلب · أهليّةُ السائق وشروطها · العرضُ والموجة · المبلغُ
والعملة · هويّةُ الشخص · قناةُ التوصيل.

**وما لا تملكه:** أيَّ قرارٍ على أحد. الرتبةُ والإشارةُ تُنشران، ومن يبني عليهما سلوكاً يبنيه
في خدمته ويملك أثره — وذاك ما يجعل الخطأ قابلاً للتصحيح في موضعٍ واحد.

---

## 8. الدَّين المُعلَن

| الدَّين | من يملكه | لماذا يُترك الآن |
|---|---|---|
| ناشرُ `reputation_outbox` | البنية التحتية للناقل | نفس دَين الأطوار 06 · 07 · 08: الصندوق موجود والناشر ليس من هذه المرحلة |
| مستهلكُ أحداث الطلب | MR 5/6 من هذا الطور | العقد يُعلن الاشتراك (`REPUTATION_SOURCE_EVENT_TYPES`) والتنفيذ بعده |
| البتُّ في الإشارة (مراجعةٌ بشرية) | Phase 15 | الحكمُ ليس ملكَ خدمةِ قياس؛ وجدولُ القرار يُنشأ في مالكه لا هنا |
| التعليقُ النصّي والتنقيح والبلاغ | Phase 16 | النصّ يحتاج تنقيحاً وحجباً ومالكاً، ولا مالك له اليوم |
| استعمالُ السمعة في الترتيب | Phase 10 وما بعده | المطابقة تقرأ الحدث وتقرّر في خدمتها، فلا سلطةَ عقابٍ هنا |

و`services/fraud` تبقى **فارغة بقرارٍ مُعلَن** ([ADR-014](../15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md) القرار 1): الاحتيال هنا قواعدُ على نفس
الدفتر، وخدمةٌ ثانية تعني نسخةً ثانية من الوقائع تتباعد بصمت.

---

## 9. ما ليس في هذه المرحلة بقرار

الإيقافُ والحجبُ والعقوبة (ملكُ `services/drivers` وPhase 15) · نموذجُ تصنيفٍ إحصائيّ للاحتيال ·
الاشتراكاتُ والمكافآت (Phase 10) · التعليقُ النصّي والبلاغُ والتنقيح (Phase 16) · تسعيرٌ يعتمد
النقاط · الدفعُ والتسوية (Phase 19) · واجهةُ عرضٍ للمستخدم · قناةُ التوصيل ([ADR-007](../15-decisions/ADR-007-telegram-channel-adapter-isolation-and-stack.md)).

**ولا عمود ولا حقل ولا مسارٍ معطّل** لأيٍّ منها: عمودٌ يُضاف قبل مالكه يُملأ بقيَم يخترعها من لا
يملك القرار (سابقة [ADR-012](../15-decisions/ADR-012-driver-core-eligibility-derivation-and-candidacy-publication.md) §7). وحرّاس اختبارٍ سالبة تفحص ذلك في المخطّط وفي سطح الواجهة —
أخصُّها `boundary.test.ts` الذي يمنع أيَّ مسارٍ أو عمودٍ أو رمزِ خطأٍ عقابيّ من الظهور هنا لاحقاً.

## 10. Retracted ratings (ADR-078 D7)

`rating_extremity_burst` keeps counting a retracted rating, at the stars it carried when it was retracted. The rule observes what the rater did, and retracting a burst of extreme ratings after the fact must not erase the pattern. The retraction voids the rating's effect on the subject's score only.
