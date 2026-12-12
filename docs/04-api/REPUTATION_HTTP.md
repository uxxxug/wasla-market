# Reputation Service — طبقة HTTP على المنفذ 8092 (Phase 09 · MR 4/6)

> **السمعة نتيجةٌ مُشتقّة من دفتر وقائع، والاحتيال إشاراتٌ مُسمّاة لا حُكم، والخدمة لا تعاقب أحداً.**
>
> — عبارة الطور الحاكمة · [ADR-014](../15-decisions/ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md)

| | |
|---|---|
| **الخدمة** | `services/reputation` — `@wasla/reputation-service` |
| **المنفذ** | **8092** (من `REPUTATION_SERVICE_PORT` في حزمة العقود، لا رقماً مكتوباً في الكود) |
| **العقد** | `services/reputation/contracts/api.openapi.yml` — **لم يُلمَس في هذه المراجعة ولا حرفاً** |
| **المسارات** | **تسعة**: ثمانيةٌ للسمعة و`/health` · **إحدى عشرة عمليّة** |
| **الحالات المنشورة** | `200 · 201 · 400 · 404 · 409 · 422 · 503` — **لا `502` في أيّ موضع** |
| **التبعيّة الجديدة** | `fastify` وحدها |
| **القياس المحلّيّ** | **57 اختباراً جديداً** (44 على `app.inject` + **13 حارس انحراف**) ⇒ الخدمة **225 في 11 ملفّاً · 0 فاشل** |

---

## 1. ماذا أُضيف

```
services/reputation/src/
├── mappers.ts               ← المجال (camelCase) ⇄ السلك (snake_case)، وموضعُ الترجمة الوحيد
├── http/
│   ├── requests.ts          ← الترويسات والأجسام والمُرشِّحات: قبولٌ صريحٌ بمفاتيح مُعلَنة
│   ├── errors.ts            ← مُترجِمُ الخطأ الوحيد (لا `try/catch` في أيّ معالج)
│   ├── app.ts               ← `createReputationApp({ runner, health, tickState })`
│   └── server.ts            ← جذرُ التركيب، والموضعُ **الوحيد** الذي يقرأ `process.env`
└── infrastructure/runtime.ts ← `SystemClock` و`CryptoIdGenerator`: الموضعُ الوحيد الذي يقرأ ساعةَ النظام
```

**ولم يُعدَّل شيءٌ في `src/use-cases/` ولا `src/domain/` ولا `src/ports.ts` من أجل HTTP.** كلُّ
ما تفعله الطبقةُ هو: تحويلُ نصٍّ إلى مُدخَلٍ مُتحقَّقٍ منه، ثمّ نداءُ حالةِ استخدامٍ عبر
`ReputationRunner`، ثمّ تحويلُ الناتج إلى سلك، وترجمةُ الخطأ إلى رمز.

### 1.1 المعالجُ يستقبل `ReputationRunner` وحده — لا `deps`

`ReputationRunner {write, read}` هو **مقبس المعاملة**: `write` يفتح معاملةً واحدةً حول
العمليّة كلّها ويُسلّم `ReputationDependencies` مربوطةً بها، و`read` يقرأ بلا معاملة. ولأنّ
المعالجَ لا يرى `deps` أصلاً، فهو **لا يستطيع** أن يفتح معاملةً ثانيةً ولا أن يكتب صفّاً
خارج الحدّ الذي رسمته المراجعة 3/6 — والحدُّ محروسٌ بأنّ `db.transaction` يُنادى في ملفٍّ
واحدٍ في الحزمة كلِّها. البديلُ (تسليمُ `deps` للمعالج) كان يجعل كلَّ معالجٍ جديدٍ قراراً
معماريّاً يعتمد على انتباه من كتبه.

### 1.2 لا `try/catch` في أيّ معالج

معالجُ خطأٍ واحدٌ (`setErrorHandler` → `sendReputationError`). و`try/catch` موضعيٌّ كان
سيُنتج ترجمتين للخطأ نفسه تتباعدان عند أوّل رمزٍ جديد، فيصير نفسُ العيبِ `422` في مسارٍ
و`503` في آخر.

---

## 2. المسارات

| # | العمليّة | مفتاح تفرّد؟ | الجواب |
|---:|---|:---:|---|
| 1 | `POST /reputation/facts` | **نعم** | `201` `{fact, score, duplicate:false}` · **إعادة ⇒ `200` و`duplicate:true`** |
| 2 | `GET /reputation/facts?subjectPublicId&subjectType&orderPublicId&factKind` | — | `200` قائمةٌ **من الأحدث** (سقف 200) |
| 3 | `GET /reputation/scores/{subjectType}/{subjectPublicId}` | — | `200` نتيجة · `404` لمن لا دفترَ له |
| 4 | `POST /reputation/scores/{subjectType}/{subjectPublicId}/recompute` | **نعم** | `200` نتيجةٌ مُعادُ حسابُها (لا `201`: لا شيءَ أُنشئ) |
| 5 | `POST /reputation/ratings` | **نعم** | `201` `{rating, fact, score}` · إعادة ⇒ `200` |
| 6 | `GET /reputation/ratings?subjectPublicId&orderPublicId` | — | `200` قائمةٌ من الأحدث (سقف 200) |
| 7 | `GET /reputation/fraud-signals?subjectPublicId&subjectType&ruleCode&severity` | — | `200` قائمةٌ من الأحدث (سقف 200) |
| 8 | `GET /reputation/rulesets` · `GET /reputation/rulesets/{rulesetVersion}` | — | `200` (سقف 100) · `404` لنسخةٍ لا وجودَ لها |
| 9 | `POST /reputation/tick` | **نعم** | `200` عدّاداتُ النبضة |
| 10 | `GET /health` | — | `200` دائماً بحالتين |

**القوائمُ تُرجَع من الأحدث** لأنّ العقدَ يقول ذلك، بينما المنافذُ تُعيد تصاعديّاً (وهو
عقدُ المجال — [PERSISTENCE §8-ز](../02-architecture/REPUTATION_PERSISTENCE.md)). فالطبقةُ
تقصّ **ثمّ** تعكس (`newestFirst`): العكسُ قبل القصّ كان سيُعيد أقدمَ مئتين مرتّبةً بالمقلوب،
وهي إجابةٌ تبدو صحيحةً في اختبارٍ صغيرٍ وتكذب على بياناتٍ حقيقيّة.

---

## 3. منع التكرار: القرارُ للمجال، والجوابُ **مُخزَّنٌ** لا مُعاد بناؤه

هذه المراجعةُ **تسدّ الدَّين (د)** المُعلَن في
[REPUTATION_PERSISTENCE §8](../02-architecture/REPUTATION_PERSISTENCE.md): كان
`response_status = 200` و`response_body = {}` قيمتين محفوظتين مؤقّتاً لأنّ العمودين
`NOT NULL` ولا طبقةَ HTTP بعد. الآن:

1. المعالجُ يمرّر إلى حالة الاستخدام دالّةً تبني **الجوابَ المستحقَّ لمن يُعيد المفتاح**
   (`status: 200` والحمولةُ نفسُها مع `duplicate: true`).
2. حالةُ الاستخدام تحفظه في صفّ `reputation_idempotency` **داخل نفس المعاملة**.
3. عند إعادة المفتاح تُعيد حالةُ الاستخدام `replayedResponse`، والمعالجُ **يُرسله كما هو**.

فالمُعيد يأخذ **نفس البايتات** لا جسماً مُعاد بناؤه من حالةٍ تغيّرت بعده. والفرقُ عمليّ: لو
أُعيد البناء، لكانت نتيجةُ الشخص قد تحرّكت بواقعةٍ أخرى بين المحاولتين، فيرى العميلُ
جوابين مختلفين لطلبٍ واحدٍ أرسله مرّتين — وهو بالضبط ما تَعِدُ به ترويسةُ التفرّد بألّا يحدث.

> **الحقلُ اسمُه `payload` لا `body`.** حارسُ النقاء يمنع أيَّ حقلٍ باسم `body:` في مصدر
> الخدمة (منعُ النصّ الحرّ — ADR-014 القرار 5)، وتسميةُ حمولةِ الجواب `body` كانت ستُسقطه
> فيصير أرخصُ إصلاحٍ هو **إضعافُ الحارس**. الاسمُ في السلك يبقى ما يقوله العقد.

### 3.1 لماذا `409` لا يُستعمل للإعادة

`REPUTATION_IDEMPOTENCY_KEY_REUSED` (409) لمفتاحٍ **أُعيد استعماله على حمولةٍ مختلفة** —
وهو خطأُ مُتَّصلٍ حقيقيّ. أمّا نفسُ الحمولة فليست خطأً بل إعادةُ محاولةٍ ناجحة، وجوابُها
`200`. ولو جُمعا لصار كلُّ عميلٍ يُعيد المحاولة عند مهلةٍ كاذبة يرى فشلاً على عملٍ نجح.

---

## 4. التحقّق: مفاتيحُ مُعلَنة، وكتالوجاتُ **وقتِ تشغيل**

- `onlyKeys(payload, KEYS)` على **كلّ** جسمٍ ومُرشِّح: مفتاحٌ غيرُ مُعلَنٍ ⇒ `400` بـ
  `details.field`. والعقدُ نفسُه يقول `additionalProperties: false`، فهذا تنفيذُ ما كُتب لا
  تشديدٌ زائد. وقبولُ الزائد كان أخطر من ردّه: مفتاحٌ مكتوبٌ خطأً (`subject_typ`) كان
  سيُهمَل بصمتٍ ويُسجَّل صفٌّ بحقلٍ افتراضيّ.
- **لا `as` للتحقّق.** العضوُ المعدود يُتحقَّق منه بكتالوجات وقتِ التشغيل من حزمة العقود
  (`REPUTATION_SUBJECT_TYPES` · `REPUTATION_FACT_KINDS` · `FRAUD_RULE_CODES` · `FRAUD_SEVERITIES` …)
  عبر مُتحقّقات `domain/validation.ts` نفسِها التي يستعملها المجال. و`value as SubjectType`
  كان سيمرّ في `tsc` ويسقط في القاعدة — أي يُحوّل خطأَ مُتَّصلٍ إلى `503`.
- `Idempotency-Key`: 8..128، و**ترويسةٌ مكرّرةٌ تُرفَض** (`Array.isArray` ⇒ `400`) لا يُؤخَذ
  أوّلُها؛ ترويستان مختلفتان تعنيان نيّتين ولا يجوز تخمينُ أيِّهما.
- `x-request-id`: ≤128 محرفاً، ويصير `trace_id` في كلّ جسم خطأ. وحين تغيب يُولّد Fastify
  واحداً، فلا `trace_id` فارغٌ أبداً.
- **جسمٌ فارغٌ مع `content-type: application/json` ليس خطأً**: مسارا إعادةِ الحساب والنبضة لا
  `requestBody` لهما في العقد، وأكثرُ العملاء يضع الترويسةَ افتراضيّاً. فمُحلِّلٌ مخصّصٌ
  يُحوّل الفراغَ إلى `undefined`، وJSON المكسور يبقى `400`.

---

## 5. `/health` — بحالتيه، و`200` دائماً

```json
{ "status": "ok", "persistence": "postgres", "last_tick_at": "2026-03-01T12:00:00.000Z" }
{ "status": "degraded", "persistence": "memory", "last_tick_at": null }
```

مُهيّئُ الذاكرة يُعطي `degraded` **قصداً**: خدمةٌ تعمل بمخزنٍ يذوب عند إعادة التشغيل تُجيب
النداءات، لكنّ تسميتَها `ok` كانت ستجعل المراقبةَ تُطمئن على نشرةٍ فقدت دفترَ الوقائع.
و`last_tick_at` يُقرأ من حالةِ عمليّةٍ يُحدّثها مسارُ النبضة، ويبقى `null` قبل أوّل نبضة —
لا يُختلَق زمنُ إقلاعٍ مكانَه، لأنّ «متى آخرُ نبضة» سؤالٌ تُبنى عليه تنبيهات.

---

## 6. خريطة الأخطاء (17 رمزاً منشوراً · بلا `502`)

| الصنف | الحالة | الرموز |
|---|---:|---|
| `validation_error` | 400 | `VALIDATION_FAILED` · `IDEMPOTENCY_KEY_REQUIRED` · `FILTER_REQUIRED` |
| `not_found` | 404 | `SCORE_NOT_FOUND` · `RULESET_NOT_FOUND` |
| `conflict` | 409 | `IDEMPOTENCY_KEY_REUSED` · `FACT_ALREADY_RECORDED` · `RATING_ALREADY_SUBMITTED` · `SCORE_STALE` |
| `unprocessable` | 422 | `RULESET_NOT_FROZEN` · `RULE_WEIGHT_MISSING` · `SOURCE_EVENT_STALE` · `ORDER_NOT_COMPLETED` · `RATING_SELF_FORBIDDEN` · `RATING_PARTY_MISMATCH` · `RATING_WINDOW_CLOSED` |
| `service_unavailable` | 503 | `REPUTATION_UNAVAILABLE` |

الرمزُ **لا يُختار في الطبقة**: `httpStatusForReputationError(code)` من حزمة العقود هو
المرجع، فلا موضعان يقرّران الحالةَ لرمزٍ واحد.

### 6.1 `500` و`REPUTATION_INTERNAL_ERROR` غائبان عن العقد قصداً

القيدُ الذي يرفعه المحرّك ولا يستطيع مُتَّصلٌ فعلَ شيءٍ حياله ليس حالةً يُتعاقد عليها. فحين
يُلتقَط اسمُ قيدٍ في سلسلة `cause` تُرسَل **`500`** برمزٍ `REPUTATION_INTERNAL_ERROR`
و`details.constraint` — **وهذا الرمزُ غيرُ موجودٍ في `REPUTATION_ERROR_CODES`**، وحارسٌ
يُثبت غيابَه. الفرقُ الذي يُحمى هنا: `503` تعني «لم نعرف شيئاً، أعد المحاولة»، و`500` تعني
«عرفنا أنّ شيئاً كُسر عندنا، لا تُعد». وجمعُهما كان سيجعل عميلاً يُعيد المحاولة أبداً على
عيبٍ لن يُصلحه الوقت.

و**لا `502` في أيّ فرع**، ويقرأ ذلك حارسٌ من مصدر `http/errors.ts` بعد إسقاط التعليقات.

---

## 7. الانحرافاتُ والحدودُ المُعلَنة في هذه المراجعة

**أ) `500` انحرافٌ مُعلَنٌ عن قائمة حالات العقد.** العقدُ يُعلن سبعَ حالاتٍ ولا `500` فيها،
والطبقةُ تُرسلها في حالةٍ واحدةٍ موصوفةٍ أعلاه. والمُختار: ألّا يُوسَّع العقدُ (فهو مُجمَّد
منذ 1/6، وإعلانُ `500` يجعلها حالةً يعتمد عليها مستهلك)، وألّا تُكتَم بـ`503` (فهي كذبٌ على
المُتَّصل). والحارسُ يُثبت أنّ **كلَّ حالةٍ في العقد** مذكورةٌ في القائمة المنشورة — لا العكس.

**ب) `http/server.ts` هو الموضعُ الوحيد الذي يقرأ `process.env`**، و`infrastructure/runtime.ts`
هو الموضعُ الوحيد الذي يقرأ ساعةَ النظام. الاثنان استثناءان **مُسمّيان** في
`purity.test.ts`، ولكلٍّ منهما **اختبارٌ موجَبٌ** يُحسب من المصدر: مجموعةُ من يقرأ البيئة =
هذا الملفُّ بالضبط، ومجموعةُ من يقرأ الساعة = ذاك بالضبط. فالقائمةُ لا تتّسع بالإهمال ولا
تبقى بعد حذف صاحبها. **وهذا توسيعُ نطاقٍ لا تضييقُ حدّ**، على سنّة المراجعة 3/6
([PERSISTENCE §8-و](../02-architecture/REPUTATION_PERSISTENCE.md)).

**ج) `http/server.ts` أُدرج في `DB_DRIVER_FILES`** لأنّه يستورد نوعَ `Pool` وحدَه ليُغلق
المسبحَ عند الإطفاء. والحارسُ الموجَبُ يُحسب من المصدر، فإخفاؤه كان يلزم تعميةَ الحارس.

**د) ما ليس هنا بقرار:** لا مصادقةَ ولا تخويل (بوّابةُ Phase 18/19) · ولا ترقيمَ صفحاتٍ
بمؤشّر (سقفٌ ثابتٌ كما في العقد) · ولا مستهلكَ أحداثٍ ولا ناشرَ صندوقِ صادر — **تلك 5/6** ·
ولا مُشغّلَ نبضةٍ دوريّاً: `POST /reputation/tick` هو الموضعُ المُعلَن الوحيد لتقديم الزمن.

---

## 8. الأدلّة (لا «Done» بلا دليل)

| المجموعة | العدد | تحتاج قاعدة؟ |
|---|---:|---|
| `src/__tests__/http.test.ts` — الوقائع والنتائج والتقييمات وإشارات الاحتيال والنسخ والنبضة و`/health` والتتبّع وترجمةُ الخطأ على `app.inject` | **44** | لا |
| `src/__tests__/http-drift.test.ts` — العقدُ من القرص ⇄ ما سجّله Fastify فعلاً **في الاتجاهين** · عددُ المسارات · تساويها مع `REPUTATION_API_PATHS` · مفاتيحُ الأجسام والمُرشِّحات = حقولُ العقد · الحالاتُ والرموز | **13** | لا |
| مجموعةُ الخدمة كاملةً (بعد المراجعة) | **225 في 11 ملفّاً** | لا |
| `test:integration` (بلا تغييرٍ في هذه المراجعة) | **52 في 3 ملفّات** | نعم |

**المقيس محلّيّاً (2026-08-23):**

```text
pnpm --filter @wasla/reputation-service test          ⇒ 225 passed · 11 files · 0 failed
pnpm --filter @wasla/reputation-service typecheck     ⇒ exit 0
DATABASE_URL=… pnpm --filter … test:integration       ⇒ 52 passed · 3 files (PostgreSQL 18.4)
pnpm -r typecheck                                     ⇒ exit 0 · 34 مشروعاً
pnpm -r test                                          ⇒ 2787 passed + 1 skipped · 33 حزمة · 0 failed
```

الأساسُ قبل المراجعة: الخدمة **166 في 9 ملفّات** والمستودع **2728 + 1**. الفرقُ **+59**
(57 اختباراً جديداً + اختباران موجَبان أُضيفا إلى حارس النقاء).

> **تنبيه صدق:** كلُّ ما أعلاه **تشغيلٌ محلّيّ**. أنبوب GitLab لم يُشغّل شيئاً منه لأنّ حصّةَ
> دقائق CI منتهية ([HANDOFF §2-أ](../16-progress/HANDOFF_NEXT_STEPS.md)). ووظائفُ الأنبوب
> موجودةٌ وجاهزةٌ وغيرُ مُنفَّذةٍ بعد.

### تشغيلها محلياً

```bash
pnpm --filter @wasla/reputation-service test
pnpm --filter @wasla/reputation-service dev     # بلا DATABASE_URL ⇒ ذاكرة و degraded
DATABASE_URL=postgres://postgres@127.0.0.1:5432/wasla_reputation pnpm --filter @wasla/reputation-service start
curl -s localhost:8092/health
```

---

## 9. ماذا بعد (MR 5/6)

**مستهلكُ حدثَي محرّك الطلب وناشرُ `reputation_outbox`:**

1. مستهلكٌ لـ`order.status_changed` و`order.assignment_resolved` يُحوّلهما إلى وقائع عبر
   **نفس** `POST /reputation/facts` أو نفس حالة الاستخدام — و`source_event_id` **يجب أن يكون
   UUID الحدث** لا مُعرّفاً مُركّباً ([PERSISTENCE §8-هـ](../02-architecture/REPUTATION_PERSISTENCE.md)).
2. ناشرٌ يُرحّل صندوقَ الصادر (دَينُ الأطوار 06 · 07 · 08 نفسُه).
3. ثمّ **6/6**: بوابةُ الخروج في `packages/reputation-e2e`.

الشرطُ الملزم في [HANDOFF §16](../16-progress/HANDOFF_NEXT_STEPS.md).

## 10. Rating amendment and retraction (ADR-078 · 12 Dec 2026)

| Route | Scope | Binding | Success |
|---|---|---|---|
| `POST /reputation/ratings/{ratingId}/amend` | `reputation:rating:write` | `obo` = the rater (otherwise 404 `REPUTATION_RATING_NOT_FOUND`) | 200 `RatingRevisionResult` |
| `POST /reputation/ratings/{ratingId}/retract` | `reputation:rating:write` | `obo` = the rater | 200 `RatingRevisionResult` (with the compensating `rating_retracted` fact) |
| `POST /reputation/ratings/{ratingId}/admin-revisions` | `reputation:rating:moderate` | `obo` = the administrator → `actor_reference` | 200 `RatingRevisionResult` |
| `GET /reputation/ratings/{ratingId}/revisions` | `reputation:rating:read` | internal | 200 `RatingRevisionList` |

- Every write route requires `Idempotency-Key` and `expected_revision`. A replay returns the stored body with 200.
- The self-service window comes from `REPUTATION_RATING_REVISION_WINDOW_HOURS`. When it is unset, self-service gets 422 `REPUTATION_RATING_REVISION_DISABLED`. After the window it gets 422 `REPUTATION_RATING_REVISION_WINDOW_CLOSED`.
- New error codes: `REPUTATION_RATING_NOT_FOUND` (404), `REPUTATION_RATING_RETRACTED` (409), `REPUTATION_RATING_REVISION_STALE` (409, `details.current_revision`), `REPUTATION_RATING_REVISION_DISABLED` (422), `REPUTATION_RATING_REVISION_WINDOW_CLOSED` (422, `details.revision_window_hours`).
- The rating wire shape gains `status`, `revision`, `revised_at`, and `retracted_at`. These are additive.
- Tests: `src/__tests__/revise-rating.http.test.ts` (14).
