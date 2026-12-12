# خدمة السمعة والاحتيال — طبقة الاستمرارية (Drizzle/Postgres + Unit of Work + مطابقة المُهيئين)

> **النوع:** وثيقة معمارية تنفيذية (Component-level) · **القرار الحاكم:** [ADR-014](../15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md) · [ADR-004](../15-decisions/ADR-004-typed-contracts-from-openapi.md)
>
> **الخدمة:** `services/reputation` · **الحالة:** مُنفَّذة (Phase 09 · MR 3/6) · **Last Updated:** 2026-08-23
>
> **Related Code:** `services/reputation/src/infrastructure/drizzle/{schema.ts,db.ts,repository.ts,transaction.ts}` · `services/reputation/src/runner.ts` · `services/reputation/src/__tests__/{schema-drift,repository.integration,atomicity.integration,port-conformance.integration}.test.ts` · `services/reputation/src/__tests__/pg-harness.ts` · `services/reputation/contracts/schema.sql`
>
> **Related Team:** Team 06 — Reputation & Fraud
>
> **Related Docs:** [REPUTATION_CORE_DOMAIN.md](REPUTATION_CORE_DOMAIN.md) · [REPUTATION_FRAUD.md](../03-domain/REPUTATION_FRAUD.md) · [NEGOTIATION_PERSISTENCE.md](NEGOTIATION_PERSISTENCE.md) · [DB_INTEGRATION_CI.md](../12-testing/DB_INTEGRATION_CI.md) · [LOCAL_POSTGRES_FOR_TESTS.md](../14-runbooks/LOCAL_POSTGRES_FOR_TESTS.md) · [HANDOFF §16](../16-progress/HANDOFF_NEXT_STEPS.md) · [MASTER_PROGRESS](../16-progress/MASTER_PROGRESS.md)

---

## 1. ما أنجزته هذه الدفعة، وما لم تُغيّره

صارت خدمة السمعة تملك **مسار تخزين دائماً** وراء منافذها نفسها التي بنتها MR 2/6:

| الملف | الأسطر | ماذا يفعل |
|---|---:|---|
| `infrastructure/drizzle/db.ts` | 40 | `createReputationDb({connectionString, max})` ⇒ `{pool, db}`، ويُصدّر `Db` و`DbOrTx` حتى يخدم **صنف مُهيّئ واحد** الاتصالَ الجذر والمعاملةَ معاً بلا تفريع |
| `infrastructure/drizzle/schema.ts` | 343 | مرآةُ جداول العقد **التسعة** بالقيود والفهارس **بأسمائها الحرفيّة** |
| `infrastructure/drizzle/repository.ts` | 839 | **سبعة** أصناف `Postgres*Repository` تُنجز كلّ منافذ `src/ports.ts` + مُترجِم أخطاء المحرّك |
| `infrastructure/drizzle/transaction.ts` | 112 | `ReputationSharedDeps` (الساعة والمعرّفات) + `bindReputationAdapters(db, shared)` + `PostgresReputationUnitOfWork` |
| `runner.ts` | 78 | `ReputationRunner{write,read}` + `createDirectReputationRunner` (ذاكرة) + `PostgresReputationRunner` |

**ولم يتغيّر سطرٌ واحد** في `src/domain/` ولا `src/ports.ts` ولا في **منطق** أيّ حالة استخدام. وهذه هي **الدعوى** التي بُنيت لأجلها MR 2/6: لو اضطرّت الحالاتُ إلى تعديلٍ لتعمل على قاعدةٍ حقيقيّة، لكان مُهيّئ الذاكرة يُحاكي نظاماً غيرَ النظام الذي سيعمل في الإنتاج، ولكانت الـ133 اختباراً تحرس وهماً.

**التغييران الوحيدان في المجال** كِلاهما جاء **من فشلٍ حقيقيّ** كشفته حزمةُ المطابقة، لا من راحةِ المُهيّئ — وهما موثّقان في §8.

---

## 2. حدّ المعاملة يملكه `PostgresReputationUnitOfWork` وحده

عمليّةٌ تطبيقيّة واحدة في هذه الخدمة تكتب أكثر من جدول: تسجيلُ واقعةٍ يُدرج في `reputation_facts`، ويُعيد حساب النتيجة فيكتب `reputation_scores`، ويُلحق حدثاً أو ثلاثة في `reputation_outbox`، وقد يُثبّت مفتاحاً في `reputation_idempotency`.

- `write(work)` = **معاملة واحدة** تُغلّف العمليّة كلّها.
- `read(work)` = **بلا معاملة** أصلاً؛ يربط المستودعات بالاتصال الجذر.
- **لا شيء غير `transaction.ts` يستدعي `db.transaction`.** المستودعات لا تعرف المعاملات، فلا يستطيع مستودعٌ أن يُلزم نفسه بحدٍّ ليس له.

**البديل المرفوض:** معاملةٌ لكلّ مستودع. تسمح بأن ترتكز الواقعةُ ثمّ تفشل كتابةُ النتيجة أو الحدث من العمليّة نفسها. والأسوأ في **هذه** الخدمة تحديداً: حدثٌ منشورٌ لواقعةٍ لم تُكتب. الواقعةُ هي مصدرُ الحقيقة، والنتيجةُ مُشتقّةٌ منها (ADR-014 القرار 3)؛ فحدثُ `reputation.score_recomputed` بلا واقعةٍ في الدفتر يعني رقماً **لا يمكن إعادةُ توليده** — وهو نقضٌ للقاعدة الحاكمة للطور كلّه، لا مجرّد صفٍّ ضائع.

**والأخطر المُختبَر صراحةً:** ارتكازُ صفّ `reputation_idempotency` بلا الصفوف التي يمثّلها. إعادةُ المحاولة بعده تُجاب «تمّ من قبل» عن عملٍ لم يحدث. `atomicity.integration.test.ts` يُفشل عمليّةً **بعد** الكتابة ثمّ يتحقّق أنّ الجداول الثلاثة كما كانت — **لا سطراً واحداً**.

---

## 3. الأخطاء تُفكّ من سلسلة `cause` لا من غلافها

`drizzle-orm` 0.45.2 **يلفّ** خطأ المشغّل في خطأ خاصّ به، فالكائن المُلقى لا يحمل `code` ولا `constraint` في مستواه الأعلى بل في سلسلة `cause`. لذلك في `repository.ts` مساعدٌ (`postgresError`) يمشي على السلسلة بحدٍّ أقصى للعمق وحرسٍ ضدّ الدور المرجعيّ، ويستخرج SQLSTATE واسمَ القيد، ثمّ `translate` **يترجم أسماءَ القيود الخمسةَ عشرَ المُعلَنة وحدها** إلى نفس أخطاء المجال التي يرميها مُهيّئ الذاكرة (`constraintViolated(name)` ⇒ `REPUTATION_VALIDATION_FAILED` بـ`details.constraint`). ما لا يُعرَف يُترك يصعد كما هو: خطأٌ برمجيّ يجب أن يُرى، لا 4xx يُطلب من العميل إعادةُ المحاولة عليه.

**درسٌ مُقاس ومُستفاد من الطور 08:** اختبارات `services/drivers` تؤكّد `.constraint` على الخطأ المُلقى مباشرةً، فهي تختبر **شكلَ الغلاف** لا القاعدة (بندٌ مفتوح — [HANDOFF §14](../16-progress/HANDOFF_NEXT_STEPS.md)). ولذلك حزمةُ المطابقة هنا تقرأ الاسمَ بدالّةٍ واحدة (`brokenConstraintOf`) تعرف الشكلين، فيكون الفشلُ فشلَ **مطابقةٍ** لا فشلَ قراءةِ شكلِ خطأ.

---

## 4. مُهيّئ الاختبار: DDL الرسمي، وبذرةٌ لا تُمسّ

`pg-harness.ts` (273 سطراً) قائم على أربع قواعد، وكلٌّ منها منعٌ لخطأٍ وقع في هذا المستودع قبلاً:

1. **المخطّط يُطبَّق من `contracts/schema.sql` من القرص وقت التشغيل**، لا من مرآة Drizzle. مخطّطٌ مولَّد من المرآة يجعل المرآة تختبر نفسها، فتمرّ الاختبارات وتنكسر الهجرة.
2. **`resetData` تُفرّغ كلّ الجداول ما عدا الثلاثة المبذورة** (`reputation_rulesets` · `reputation_rule_weights` · `reputation_fraud_thresholds`). نسخةُ القواعد المجمّدة `saudi-launch-v1` مبذورةٌ في الـDDL نفسه (§5)، ومسحُها يجعل كلّ سيناريو يفشل على «نسخةُ قواعدٍ غير موجودة» بدل الرسالة التي يقيسها.
3. **لا شيء مشترك بين ملفّات الاختبار** (`fileParallelism: false` في `vitest.integration.config.ts`)، وكلّ ملفٍّ يُسقِط المخطّط ويُعيد تطبيقه.
4. **لا صفَّ مبنيّاً بيدٍ حيث يوجد مصنعٌ حقيقيّ**: `completeOrderWith` تمرّ من `recordFact` نفسها، و`sourceEventUuid(lane, index)` يُولّد مُعرّفات حتميّة بشكل UUID (§8-هـ).

وكلّ الملفّات **تتخطّى نفسها بكاملها** إذا كان `DATABASE_URL` غير مضبوط (`describe.skipIf(!PG_ENABLED)`) — بلا `expect(true)` ولا تأكيدٍ زائفٍ يُخفي أنّ القاعدة لم تُرفَع. وهذا هو بالضبط العيب الذي كُشف في الطور 08 (140+ اختبار تكامل كانت تتخطّى نفسها بصمت وهي تبدو خضراء).

---

## 5. الترحيل عكوس، والبذرةُ منه لا من الكود

`contracts/schema.sql` **هو** الترحيل: `CREATE TABLE IF NOT EXISTS` في كلّ جدول، وبذورُ نسخة القواعد 1 (`reputation_rulesets` + تسعة أوزان + خمس عتبات) داخله، وكتلةُ التراجع (`DROP TABLE …` بترتيب الاعتماد المعاكس) موجودةٌ في نهايته **معلَّقةً** — فالعكوسيّة **مكتوبةٌ ومقروءة** ولا تُنفَّذ بحادثٍ عابر. ولذلك **لا مجلّد `migrations/` منفصل**: ملفٌّ ثانٍ كان سيُنشئ موضعين يجب أن يتّفقا، وحارسُ الانحراف (§6) يقرأ هذا الملفَّ بعينه.

**والبذرةُ تأتي من الترحيل لا من الكود** ([HANDOFF §16-و](../16-progress/HANDOFF_NEXT_STEPS.md) البند 3): `repository.integration.test.ts` يقرأ نسخةَ القواعد 1 عبر `PostgresRulesetRepository` ويؤكّد قيمَها الفعليّة (`saudi-launch-v1` · 0/100/60 · `min_facts` 5 · نصفُ عمرٍ 180 · تسعةُ أوزانٍ وخمسُ عتبات · `is_frozen`)، **دون أن يستورد `SEEDED_RULESETS`**. وهذا مقصود: `SEEDED_RULESETS` في المجال **للاختبار وحده**، ومصدرُ الحقيقة في الإنتاج صفوفُ القاعدة؛ ولو قارنّا الصفوفَ بالثابت المترجَم لكان الاختبار يُثبت أنّ الاثنين متساويان **لا** أنّ الترحيل بذر الصحيح.

و`PostgresRulesetRepository` **للقراءة وحدها** — لا `insert` ولا `update`: تغييرُ الأرقام **نسخةٌ جديدة بترحيل**، لا كتابةٌ من مسارٍ تطبيقيّ.

---

## 6. حارس الانحراف: مرآة ↔ عقد، في الاتجاهين

`schema-drift.test.ts` (244 سطراً · **30 اختباراً**، **بلا قاعدة بيانات**) يحلّل `contracts/schema.sql` من القرص ويقارن لكلّ جدول: أسماءَ الأعمدة **وأنواعها** و`NOT NULL` والقيمَ الافتراضيّة، ثمّ مجموعتَي أسماء القيود والفهارس في المرآة وفي العقد **في الاتجاهين**، ويتحقّق أنّ **القيود الخمسةَ عشرَ المسمّاة** كلَّها مُنعكسة وأنّ **الفهارس الأحدَ عشرَ** المُعلَنة كلَّها مُنعكسة.

عمودٌ أو قيدٌ يُضاف في أحد الجانبين دون الآخر **يُسقط الاختبار**. والبديل المرفوض — عدُّ تعبيراتٍ نمطيّة في الـDDL — يمرّ على مرآةٍ متأخّرةٍ عن العقد، وهو بالضبط الانحرافُ المطلوب اكتشافه. وموضعُه في الحزمة **السريعة** لا حزمةِ التكامل: انحرافُ المرآة عن العقد خطأٌ لا يحتاج محرّكاً ليُرى، فلا يجوز أن يُخفيه غيابُ `DATABASE_URL`.

---

## 7. مطابقة المُهيئين: خمسةَ عشرَ قيداً باسمه، وسيناريوٌ يُنفَّذ مرّتين

`port-conformance.integration.test.ts` (577 سطراً · **19 اختباراً**) هو المعيارُ المُلزم للمراجعة ([HANDOFF §16-و](../16-progress/HANDOFF_NEXT_STEPS.md) البند 1)، وفيه جزآن:

**أ) جدولُ القيود.** لكلّ اسمٍ في `ENFORCED_CONSTRAINTS` مُحرِّضٌ في كلّ مُهيّئ، ويُؤكَّد أنّ الاثنين يُنتجان **نفسَ الاسم** — مع رمز `REPUTATION_VALIDATION_FAILED` في جانب الذاكرة. والجدولُ **مُغلَقٌ باختبار تغطية**: مجموعةُ الأسماء المُغطّاة = `ENFORCED_CONSTRAINTS` **بالتساوي**، فلا يمرّ أربعةَ عشرَ قيداً على أنّها خمسةَ عشر.

وفيه نوعان من الحالات، والتمييزُ بينهما مقصود:

- **انتهاك** (14 قيداً) ⇒ يُرفَض في المُهيئين باسمٍ واحد.
- **استيعاب** (`pk_reputation_scores`) ⇒ **لا خطأ** في المُهيئين: `upsert` مرّتين على نفس المفتاح يُعطي صفّاً واحداً بنفس القيمة. لأنّ هذا المفتاح ليس منعاً بل **حدُّ دمج**؛ ولو أُدرج في جدول الانتهاكات لكان الاختبارُ يطلب فشلاً يجب ألّا يقع.

**والقيودُ الخمسة على مستوى نسخة القواعد** (`ck_…_score_bounds` · `ck_…_start_in_bounds` · `ck_…_tier_order` · `pk_reputation_rule_weights` · `pk_reputation_fraud_thresholds`) **غيرُ قابلةٍ للوصول عبر المنافذ** على Postgres، لأنّ مستودعَ النسخ للقراءة وحدها بقرار (§5). فتُحرَّض بـSQL خامٍ **داخل معاملةٍ تُلغى دائماً** (`BEGIN … ROLLBACK` على اتصالٍ مخصّص): جداولُ البذرة لا تُمسح بين الاختبارات، فالتزامٌ بنسخةٍ ثانية كان سيُغيّر النسخةَ النشطة لبقيّة الملفّ. وجانبُ الذاكرة يُحرَّض بـ`new InMemoryRulesetRepository([badRow])` — الذي يفرض القيود في بانيه.

**ب) سيناريو كاملٌ يُنفَّذ مرّتين.** طلبٌ مكتمل ⇒ تقييمٌ من العميل للسائق ⇒ إعادةُ حسابٍ صريحة ⇒ نبضة، كلُّه عبر `ReputationRunner` والمنافذ وحدها — لا SQL ولا مخزنَ ذاكرةٍ مباشر. والساعةُ ومولّدُ المعرّفات **متطابقان بالبناء** (`ManualClock` + `SequentialIdGenerator`)، فالتخزينُ هو **المتغيّر الوحيد**، ولذلك تُقارَن النتيجةُ **حرفياً** (`toEqual` على الصفوف كلّها) لا «بالشكل العام»: النتيجةُ والرتبةُ وعددُ الوقائع ولحظةُ الاستحقاق والوقائعُ والتقييماتُ والإشاراتُ ونتيجةُ النبضة. وأحداثُ الصندوق تُقارَن **بحمولاتها كاملةً** مفروزةً بمُعرّف الحدث، مع تعليقٍ صريح أنّ الترتيبَ ليس عقداً والمحتوى عقد.

وهذا الجزءُ هو ما كشف الفرقَ الحقيقيّ الوحيد بين المُهيئين (§8-أ) — وهو فرقٌ **كانت الذاكرةُ وحدها تُمرّره** بمئةٍ وستّة وستّين اختباراً أخضر.

---

## 8. الانحرافات والدَّين المُعلَن

**أ) `traceId` صار `null` صريحاً في صفّ التقييم — عيبٌ حقيقيّ أصلحته المطابقة.** كان `submitRating` يبني الصفَّ بلا الحقل، فمخزنُ الذاكرة يُعيده **غائباً** وPostgres يقرأ العمودَ فيُعيده `null`. النوعُ يسمح بالاثنين، فلا typecheck يراه؛ والأثر أنّ نفس الطلب كان سيُسلّم **جسمين مختلفين** على حدّ HTTP بحسب المخزن. أُصلح في `use-cases/submit-rating.ts` بسطرٍ واحدٍ وتعليقٍ يشرح كيف اكتُشف.

**ب) بصمةُ الحمولة صارت sha256 حقيقيّة** في `use-cases/shared.ts` بدل التسلسل النصّي: العقدُ يشترط `char_length(payload_fingerprint) = 64`، وأيُّ بصمةٍ أطولَ أو أقصر كانت سترتدّ من القاعدة في الإنتاج **بعد** أن تمرّ في الذاكرة. و`node:crypto` **ليس** خرقاً للنقاء: دالّةُ تلبيدٍ حتميّةٌ لا تقرأ ساعةً ولا عشوائيّة.

**ج) `subjectType` رُفع من صفّ منع التكرار.** العقدُ (`reputation_idempotency`) لا يملك عموداً له — يملك `subject_public_id` وحده. فحملُه في الصفّ كان حقلاً لا مكانَ له في القاعدة: يُحفَظ في الذاكرة ويُفقَد في Postgres، وهو فرقُ مُهيئين لا يظهر إلّا حين تُقرأ الصفوف.

**د) `response_status` و`response_body` — الدَّينُ سُدِّد في MR 4/6.** كانا قيمتين محفوظتين مؤقّتاً (`200` و`{}`) لأنّ العمودين `NOT NULL` ولا طبقةَ HTTP بعد. وقد صارا **الجوابَ المستحقَّ لمن يُعيد المفتاح**: المعالجُ يمرّر دالّةً تبني ذلك الجواب، وحالةُ الاستخدام تحفظه **في نفس المعاملة**، وعند الإعادة تُعيده الطبقةُ **كما هو** بلا إعادة بناء — فلا يرى المُعيد جسماً تغيّر بعد محاولته الأولى. والحقلُ في المجال اسمُه `payload` لا `body` لأنّ حارسَ النقاء يمنع الاسمَ الثاني (منعُ النصّ الحرّ — ADR-014 القرار 5)، وتسميتُه `body` كانت ستجعل أرخصَ إصلاحٍ هو إضعافَ الحارس. التفصيل في [REPUTATION_HTTP.md §3](../04-api/REPUTATION_HTTP.md).

**هـ) `source_event_id` من نوع `UUID` في العقد**، ومساعدُ الاختبارات في المجال (`helpers.ts`) يُولّد `c-ORD-…`. فمُهيّئ الذاكرة يقبله وPostgres يرفضه بـSQLSTATE **`22P02`** و**بلا اسمِ قيد** — وهذا **ليس** انحرافَ مُهيئ بل قيدُ نوعٍ في المحرّك. وهو موثّقٌ باختبارٍ مخصّص في `repository.integration.test.ts` (§الانحرافُ المُعلَن) بدل أن يُخفى بتغيير المساعد المجالي، ولذلك يستعمل مُهيّئُ التكامل `sourceEventUuid(lane, index)`. من يبني مستهلكَ الأحداث في MR 5/6 يجب أن يعرف هذا: `source_event_id` **يجب أن يكون UUID الحدث** لا مُعرّفاً مُركّباً.

**و) قائمةُ سماحٍ ذاتُ طبقتين في حارس النقاء.** `purity.test.ts` كان يمنع `drizzle`/`pg` في `src/` كلّه — وهو الصحيح **قبل** وجود مُهيّئ. فأُعيد نطاقُه لا حدُّه: `DB_DRIVER_FILES` (ملفّات `infrastructure/drizzle/*` وحدها) يُسمح لها باستيراد السائق، و`DB_PATH_AWARE_FILES` (`runner.ts` والمُهيّئ) يُسمح لها بمعرفة **وجود** مسارٍ للقاعدة بلا استيراد سائق. وما بقي من `src/` يبقى تحت الحدّ الأصليّ كما كان: لا `Date.now` ولا مؤقّت ولا عشوائيّة ولا `process.env`. **هذا توسيعُ نطاقٍ لا تضييقُ حدّ** — والتضييق يحتاج ADR ([HANDOFF §16-و](../16-progress/HANDOFF_NEXT_STEPS.md)).

**ز) الترتيبُ عقدٌ تصاعديّ والفهارسُ تنازليّة.** المُهيئان **كلاهما** يُرتّبان الوقائعَ والتقييمات تصاعديّاً (`occurredAt`/`submittedAt` ثمّ المُعرّف)، بينما فهارسُ الـDDL تنازليّة. لا تناقض: الفهرسُ خطّةُ قراءةٍ، و`ORDER BY` هو العقد — والاختبارُ يقيس العقد.

**ح) ما ليس هنا بقرار:** لا مستهلكَ أحداثِ الطلب ولا ناشرَ صندوقِ الصادر (MR 5/6) · ولا مُشغّلَ نبضةٍ دوريّاً. و`reputation_outbox` يُكتب فيه في **نفس المعاملة** ويُقرأ في الاختبار — والناشرُ نفسه دَينُ الطور كما في 06 و07 و08. **وطبقةُ HTTP لم تبقَ دَيناً:** المنفذ 8092 مُستمَعٌ عليه منذ MR 4/6 ([REPUTATION_HTTP.md](../04-api/REPUTATION_HTTP.md))، وهي تنادي **نفس** حالات الاستخدام عبر `ReputationRunner` بلا تعديلٍ في `src/use-cases/` ولا `src/domain/` ولا `src/ports.ts`.

---

## 9. كيف يُتحقَّق منها

| المجموعة | العدد | تحتاج قاعدة؟ |
|---|---:|---|
| `repository.integration.test.ts` — كلّ منفذ على صفوفٍ حقيقيّة · نسخةُ القواعد من البذرة · **تسعةُ تأكيداتٍ لاسم القيد** · الترتيبُ والمُرشِّحات والصادر ومنعُ التكرار · الانحرافُ المُعلَن `22P02` | 27 | نعم |
| `port-conformance.integration.test.ts` — **15 قيداً** باسمٍ واحد في المُهيئين + سيناريوٌ كاملٌ مرّتين + الصندوقُ بحمولاته + الإعادةُ بنفس المفتاح | 19 | نعم |
| `atomicity.integration.test.ts` — الجداولُ الثلاثة في معاملةٍ واحدة · فشلٌ بعد الكتابة يُرجِع كلَّ شيء · المسبح لا يتسمّم · `read` بلا معاملة | 6 | نعم |
| `schema-drift.test.ts` — مرآة ↔ عقد في الاتجاهين | 30 | لا |

**النتيجة المقيسة (2026-08-23):** `test:integration` = **52 ناجحاً في 3 ملفّات · 0 فاشل · ~1.9s** على **PostgreSQL 18.4** حقيقيّ · مجموعةُ الخدمة السريعة = **166 ناجحاً في 9 ملفّات · ~1.9s** (133 من MR 2/6 + 30 حارسَ انحرافٍ + 3) · المستودع كاملاً `pnpm -r test` = **2728 ناجحاً + 1 متروكاً بقصد · 0 فاشل** (الأساس قبل المراجعة: 2695 + 1) · `pnpm -r typecheck` **نظيف على 34 مشروعاً · exit 0**.

**تنبيه صدق:** هذه أرقامُ **تشغيلٍ محلّيّ**. أنبوب GitLab لم يُشغّل شيئاً منها لأنّ حصّة دقائق CI منتهية ([HANDOFF §2-أ](../16-progress/HANDOFF_NEXT_STEPS.md))، ووظيفةُ `reputation-db-integration` **مضافةٌ وجاهزةٌ وغيرُ مُنفَّذةٍ بعد**.

### تشغيلها محلياً

```bash
# قاعدة اختبار محلية (أي Postgres 15+) — أو المحرّك المضمَّن:
# docs/14-runbooks/LOCAL_POSTGRES_FOR_TESTS.md
createdb wasla_reputation_test

DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/wasla_reputation_test \
  pnpm --filter @wasla/reputation-service test:integration

# بلا قاعدة: الحزم الثلاث تتخطّى نفسها بكاملها، وتبقى مجموعة الوحدة (166) كاملة
pnpm --filter @wasla/reputation-service test
```

---

## 10. الخطوة التالية (MR 5/6)

طبقةُ HTTP **أُنجزت** في MR 4/6: تسعةُ مسارات (إحدى عشرة عمليّة) و`/health` بحالتيه فوق
`ReputationRunner` وحده، وسدُّ الدَّين (د) — التفصيل والأدلّة في
[REPUTATION_HTTP.md](../04-api/REPUTATION_HTTP.md).

**والباقي مراجعتان:**

1. **MR 5/6 — المنافذُ الصادرةُ الحقيقيّة:** مستهلكُ `order.status_changed` و`order.assignment_resolved`
   يُحوّلهما إلى وقائع، و`source_event_id` **يجب أن يكون UUID الحدث** لا مُعرّفاً مُركّباً (§8-هـ) ·
   وناشرٌ يُرحّل `reputation_outbox` (دَينُ الأطوار 06 · 07 · 08 نفسُه) · ومُشغّلُ نبضةٍ يُقدّم الزمن
   عبر `POST /reputation/tick` وحده.
2. **MR 6/6 — بوابةُ الخروج** في `packages/reputation-e2e`.

## 11. Rating revisions (ADR-078 · migration `0003_rating_revisions`)

- **`reputation_ratings`**
  - Gains `status` (`active` | `retracted`), `revision` (≥ 1), `revised_at`, and `retracted_at`, with defaults, so existing rows read `active`, revision 1.
  - Two new CHECKs: `ck_reputation_ratings_revision_shape` (revision 1 ⇔ no `revised_at`) and `ck_reputation_ratings_retraction_shape` (retracted ⇔ `retracted_at`).
- **`reputation_rating_revisions`** (append-only)
  - Constraints: `ux_reputation_rating_revisions_sequence (rating_id, revision)`, `ck_reputation_rating_revisions_admin_reason` (admin ⇔ reason code), and `ck_reputation_rating_revisions_voiding` (retracted ⇔ voiding fact).
  - It also has an FK to the rating and an index on `rating_id`.
- **Other schema changes:** `fact_kind` admits `rating_retracted`, and the idempotency scope admits `revise_rating`.
- **Concurrency:** `PostgresRatingRepository.replaceRevision` is one conditional `UPDATE … WHERE id AND revision = expected RETURNING`, and it returns `null` to the loser.
- **Counts:** 10 tables, 20 enforced constraints (each with a memory ↔ PostgreSQL parity case), and 12 indexes.
- **Rollback:** `0003_rating_revisions.down.sql` refuses when any revision row or `rating_retracted` fact exists. This was verified on a scratch database on 2026-12-12: up → down → clean, and up → fact → down refused.
- **Tests:** `revise-rating.integration.test.ts` (3) and the parity cases in `port-conformance.integration.test.ts`.
