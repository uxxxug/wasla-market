# كتالوج أخطاء خدمة السمعة وإشارات الاحتيال — Reputation & Fraud Errors

> **المرجع الحاكم:** [ADR-014](../../../docs/15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md)
> **العقود المرافقة:** [`api.openapi.yml`](api.openapi.yml) · [`schema.sql`](schema.sql) · [`events.json`](events.json)
> **السطح المُصدَّر:** `@wasla/contracts-reputation` — `REPUTATION_ERROR_CODES` و`httpStatusForReputationError()`

---

## القاعدة

الرمز عقد، والرسالة ترجمة. يتعاقد المستهلك على `error.code` لا على نصّ `error.message`: النصّ
يُترجَم ويُحسَّن ويُختصر، والرمز يُقارَن ويُحصى ويُبنى عليه فرعٌ في الكود. ولذلك:

1. **كل رمز ينتمي إلى صنفٍ واحد**، والصنف يحدّد رمز HTTP وحده. لا رمز خطأ له حالتان بحسب
   السياق: مستهلكٌ يرى `409` مرّة و`422` مرّة للرمز نفسه يكتب فرعين لحالة واحدة.
2. **لا رمز في هذا الكتالوج بلا مسارٍ يُنتجه.** ولذلك ليس هنا `FACT_NOT_FOUND` ولا
   `RATING_NOT_FOUND`: لا مسار يقرأ واقعةً واحدة ولا تقييماً واحداً بمُعرّفه، والقراءة كلّها
   قوائمُ بمُرشِّح. ودرسُ `DRIVER_CANDIDACY_PUBLISH_FAILED` في [Phase 05](../../drivers/contracts/errors.md)
   قائم: رمزٌ لعشر عمليات ولا مسار ينتجه = رمزٌ يُحذف.
3. **لا رمز عقابيّ في هذا الكتالوج ولا صنف `bad_gateway`.** لا `SUBJECT_SUSPENDED` ولا
   `SUBJECT_BLOCKED` ولا `FRAUD_DETECTED`: هذه الخدمة **لا تعاقب** ([ADR-014](../../../docs/15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md) القرار 7)،
   والإيقاف يملكه `services/drivers` والقرار الإداريّ يملكه Phase 15. ورمزُ خطأ يقول «موقوف»
   يجعل مستهلكاً يفترض أنّ السمعة تحجب، فيبني عليه سلوكاً لا مالك له.
4. **إعادةُ التسليم ليست خطأً.** الوقائع تصل at-least-once، فواقعةٌ وصلت مرّتين **بنفس الحمولة**
   تُعاد بـ`200` مع `duplicate: true` لا بـ`409`: من يعامل التكرار العادي خطأً يُسجّله في عدّاد
   الأخطاء ويُشوّش المراقبة على أمرٍ يقع كل يوم. و`REPUTATION_FACT_ALREADY_RECORDED` لحالةٍ
   واحدة فقط: **نفس المصدر بحمولةٍ مختلفة** — وذاك تعارضٌ حقيقيّ في معنى الواقعة.
5. **الخطأ لا يُعيد قيمة المدخل.** `details.field` يسمّي الحقل ولا يردّ ما كُتب فيه. ولا اسم ولا
   هاتف ولا إحداثية ولا مُعرّف قناة في أي `details`، و`details` **حقولها معدودة** في العقد.
6. **`details.constraint`** يسمّي قيد القاعدة الذي كان سيرفض الكتابة نفسها. الحدود في هذه الخدمة
   لها خطّا دفاع: المجال والقاعدة (`ux_reputation_facts_source` · `ck_reputation_ratings_no_self`)،
   وتسميةُ القيد تجعل الخطّ الثاني قابلاً للعثور بدل افتراض أنّ القاعدة تعيش في TypeScript وحدها.

| الصنف | HTTP | معناه |
|---|---:|---|
| `validation_error` | 400 | مدخل غير صالح شكلياً، أو ترويسة إلزامية مفقودة، أو مُرشِّح ناقص |
| `not_found` | 404 | مورد مُشار إليه غير موجود |
| `conflict` | 409 | الحالة الحاضرة تمنع الفعل، أو تسابقٌ كُشِف |
| `unprocessable` | 422 | مدخل صالح شكلياً ترفضه قاعدة أعمال أو نسخةُ قواعد أو حالةُ الطلب |
| `service_unavailable` | 503 | الخدمة أو الاستمرارية في وضع متدهور |

---

## أكواد الأخطاء

| الكود | HTTP | متى يقع | لماذا هذا الرمز لا غيره |
|---|---:|---|---|
| `REPUTATION_VALIDATION_FAILED` | 400 | حمولة لا تطابق العقد: حقل ناقص، نوع خاطئ، قيمة خارج `enum` (نجومٌ خارج 1..5، `fact_kind` غير معروف)، أو مفتاح غير مُعلَن. | الخطأ في شكل المدخل قبل أن تصل الخدمة إلى قاعدة أعمال؛ `422` يوحي بأنّ الصيغة كانت مقبولة. |
| `REPUTATION_IDEMPOTENCY_KEY_REQUIRED` | 400 | فعلٌ يُغيّر حالة بلا رأس `Idempotency-Key`. | الرأس جزء إلزامي من صيغة العملية القابلة لإعادة المحاولة؛ ليس تعارضاً لأنّ الخدمة لم تقارن مفتاحاً قائماً بعد. |
| `REPUTATION_FILTER_REQUIRED` | 400 | `GET /reputation/facts` أو `GET /reputation/ratings` بلا `subjectPublicId` ولا `orderPublicId`. | دفترٌ يُقرأ بلا مُرشِّح يعني تصديرَ سلوك كل الناس بطلبٍ واحد؛ والرفض شكليّ لأنّ الطلب نفسه ناقص لا لأنّ حالةً تمنعه. |
| `REPUTATION_SCORE_NOT_FOUND` | 404 | قراءةُ نتيجةٍ أو إعادةُ حسابها لشخصٍ لا واقعة له في الدفتر. | **نقاطٌ مُختلَقة لغريبٍ أسوأ من غيابها**: مستهلكٌ يرى 60 لا يعرف أهي حصيلةُ عملٍ أم قيمةُ بدايةٍ لمن لم يعمل. و`200` بجسمٍ فارغ يجعله يفحص الحقول ليعرف أنّ لا شيء هناك. |
| `REPUTATION_RULESET_NOT_FOUND` | 404 | `GET /reputation/rulesets/{rulesetVersion}` لنسخةٍ غير موجودة. | المورد مُشار إليه برقمٍ في المسار؛ غيابه غيابُ مورد لا رفضُ قاعدة. |
| `REPUTATION_IDEMPOTENCY_KEY_REUSED` | 409 | أُعيد المفتاح نفسه بحمولة تختلف عن المسجّلة. | التاريخ السابق موجود ويمنع معنى جديداً تحت المفتاح نفسه؛ `400` لا يعبّر عن تعارض طلبين صحيحين شكلياً. |
| `REPUTATION_FACT_ALREADY_RECORDED` | 409 | نفس (شخص × نوع × طلب × `source_sequence`) مسجَّل **بحمولةٍ مختلفة** (زمنٌ أو فاعلٌ أو حدثُ مصدرٍ آخر). | إعادةُ التسليم بنفس الحمولة تُعاد بـ`200` لا هنا (القاعدة 4). أمّا واقعتان تدّعيان نفس اللحظة من الطلب بمعنيين فذاك تعارضُ تفرّدٍ يحرسه `ux_reputation_facts_source`، وقبولُ الثانية يُضاعف نقطةً بلا أن يعرف أحد. |
| `REPUTATION_RATING_ALREADY_SUBMITTED` | 409 | تقييمٌ ثانٍ لنفس (طلب × مُقيِّم × مُقيَّم). | المورد موجود؛ تقييمان للرحلة الواحدة يجعلان الوزن مضاعفاً لمن أعاد الإرسال، وحارسه الثاني `ux_reputation_ratings_order_pair`. |
| `REPUTATION_SCORE_STALE` | 409 | دخلت واقعةٌ جديدة أثناء إعادة الحساب، فما حُسِب لم يعُد شاملاً. | تسابقٌ كُشِف: كتابةُ نتيجةٍ تجاهلت واقعةً وصلت للتوّ تُنتج رقماً يبدو حديثاً وهو ناقص. و`details.recorded_sequence` يُعيد المُرسل إلى الحقيقة بطلبٍ واحد. |
| `REPUTATION_RULESET_NOT_FROZEN` | 422 | الحساب بنسخةِ قواعدٍ موجودةٍ وغير مجمّدة. | الأرقام صحيحة شكلياً؛ الرفض لأنّ أحكاماً قابلة للتحرير تجعل تفسير نتيجة الأمس مستحيلاً (سابقة [ADR-013](../../../docs/15-decisions/ADR-013-negotiation-chat-agreement-boundary-and-tick-driven-expiry.md)). |
| `REPUTATION_RULE_WEIGHT_MISSING` | 422 | واقعةٌ من نوعٍ لا وزن له في النسخة النشطة لهذا الجانب. | **الصمت أخطر من الرفض**: وزنٌ افتراضيّ صفر يُخفي واقعةً لا يعرف أحدٌ أنّها أُهملت، ويجعل الفارق بين «لا أثر لها» و«نسيناها» غير قابل للاكتشاف. والنوع صحيح شكلياً، فالرفض قاعدةٌ لا صيغة. |
| `REPUTATION_SOURCE_EVENT_STALE` | 422 | `source_sequence` أقدم من أحدثِ ترتيبٍ مسجَّل لهذا الطلب. | الحمولة سليمة والحدث حقيقيّ، لكنّه **متأخّرٌ في الوصول** (at-least-once). تطبيقُه يُعيد كتابة تاريخٍ مضى؛ و`details.recorded_sequence` يقول للمُرسل أين وصلنا فلا يُعيد المحاولة عبثاً. |
| `REPUTATION_ORDER_NOT_COMPLETED` | 422 | تقييمٌ على طلبٍ لا واقعةَ اكتمالٍ له في الدفتر. | المُعرّفات صحيحة الشكل؛ الرفض من معنى العلاقة: **التقييم حقٌّ يُشتقّ من واقعة** لا مدخلٌ حرّ، ومن لم تُنفَّذ له رحلةٌ لا شهادة له. والحكم من الدفتر لا من سؤال محرّك الطلب، فلا تابعَ متزامناً هنا. |
| `REPUTATION_RATING_SELF_FORBIDDEN` | 422 | المُقيِّم هو المُقيَّم. | تقييمُ النفس ليس شهادةً بل إعلان؛ المدخل مقروء والقاعدة ترفضه، وحارسه الثاني `ck_reputation_ratings_no_self`. |
| `REPUTATION_RATING_PARTY_MISMATCH` | 422 | المُقيِّم أو المُقيَّم ليس طرفاً في هذا الطلب بحسب الدفتر. | المُعرّفات صحيحة الشكل؛ الرفض من معنى العلاقة. طرفٌ ثالث يُقيّم رحلةً لم يكن فيها يُدخل رأياً بلا واقعة، وذاك بعينه ما يُفسد القياس. |
| `REPUTATION_RATING_WINDOW_CLOSED` | 422 | مضت `rating_window_hours` من واقعة الاكتمال. | القيمة مقروءة والطلب مكتمل؛ المانع نافذةٌ مُرقّمة في نسخة القواعد. و`details.rating_window_hours` مُعلَن لأنّ حدّاً لا يُعرف يُصطدم به مرّتين. |
| `REPUTATION_RATING_NOT_FOUND` | 404 | No rating with this id — or the caller is not its rater. | The same 404 for both, so a rater cannot probe whether someone else's rating exists (ADR-009). |
| `REPUTATION_RATING_RETRACTED` | 409 | A revision of a rating already retracted. | A retraction is final; the rating stays as a voided row and its audit is closed. |
| `REPUTATION_RATING_REVISION_STALE` | 409 | `expected_revision` is not the rating's current revision. | Optimistic concurrency: a revision that lost a race is refused rather than overwriting. `details.current_revision` tells the caller what to re-read. |
| `REPUTATION_RATING_REVISION_DISABLED` | 422 | Self-service revision while no window is configured (`REPUTATION_RATING_REVISION_WINDOW_HOURS` unset). | The window is an owner decision with no default in code; until it is set only the administrative path revises. |
| `REPUTATION_RATING_REVISION_WINDOW_CLOSED` | 422 | Self-service revision after the configured window from `submitted_at`. | The administrative path applies after the window. `details.revision_window_hours` states the limit. |
| `REPUTATION_UNAVAILABLE` | 503 | الاستمرارية أو تابعٌ لازم غير متاح، أو الخدمة في وضع لا تُعطي معه نتيجة موثوقة. | ليس طلباً يُصلحه تغيير الحقول؛ إعادة المحاولة بعد التعافي هي السلوك الصحيح. |

---

## ما لا يُنتجه أي رمز في هذا الكتالوج

هذه ليست ثغرات بل قرارات، وذِكرُها هنا يمنع أن يُضاف لها رمزٌ لاحقاً بحسن نيّة:

| ما لا يُخطئ | لماذا |
|---|---|
| **واقعةٌ سُلّمت مرّتين بنفس الحمولة** | إعادة التسليم at-least-once حالةٌ عادية لا خطأ. تُعاد الواقعة نفسها بـ`200` و`duplicate: true`، والقيد في القاعدة يمنع الصفّ الثاني. |
| **نتيجةٌ منخفضة أو رتبة `under_watch`** | نتيجةُ حسابٍ لا خطأ. الرتبة تُقرأ من المورد، ولا رمز خطأ يمنع أحداً من شيء (القرار 7). |
| **رفعُ إشارة احتيال** | ملاحظةُ رصدٍ تُنشَر بحدث `reputation.fraud_signal_raised` وتُقرأ من `GET /reputation/fraud-signals`. إشارةٌ تعود خطأً على طلبٍ ناجح تجعل المستهلك يظنّ أنّ فعله رُفض وقد قُبل. |
| **البتّ في إشارة (تأكيدها أو صرفها)** | لا مسار له أصلاً: مراجعةٌ بشرية لا يملكها هذا الطور (القرار 6). ورمزُ خطأ لعمليّة غير موجودة يدعو إلى اختراعها. |
| **فشل نشر حدث من `reputation_outbox`** | الحدث والقرار في معاملة واحدة؛ النشر لاحق ومسؤوليّة ناشرٍ ليس من هذه المرحلة. |
| **نبضةٌ فشل فيها شخص أو أكثر** | تُعدّ في `TickResult.failures` ولا تُرمى: النبضة عمليّة جماعية، ورفعُ خطأٍ لأجل صفٍّ واحد يُوقف بقيّة العمل. |
| **غيابُ نتيجةٍ لشخصٍ لم يُعامل النظام** | `404` من `GET`، وليس خطأً في النظام. ولا تُختلق له نتيجةٌ ولا يُنشأ له دفتر. |

---

## ما لا يُعاد في أي خطأ

لا اسم، ولا هاتف، ولا إحداثية، ولا مُعرّف قناة (`chat_id` · `telegram`)، ولا نصٌّ حرّ كتبه
مستخدم — ولا حتّى تعليقٌ على تقييم، لأنّ العقد لا يعرف حقلاً كهذا (القرار 5). و`details`
**حقولها معدودة** في العقد (`additionalProperties: false` مع `properties` مُعلَنة)، وذاك بعينه
ما يمنع «ضع القيمة في التفاصيل» أن يصير عادة.
