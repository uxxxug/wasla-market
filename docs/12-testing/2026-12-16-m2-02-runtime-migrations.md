# M2-02 — الهجرات من الصورة المنشورة: البوابات والأدلة (CLM-0779، متابعة مراجعة #71)

## البوابات المضافة أو المعدّلة
- **القاعدة 4 في البوابة 11** (`migrate_problems` في `scripts/checks/lib/runtime_artifacts.py`)، ضمن الفحص 19. ترفض:
  - حزمة لها `db:migrate` بلا `db:migrate:runtime`
  - `db:migrate:runtime` يحمّل `tsx`
  - أمرًا يخالف `node --conditions=wasla-runtime [--import @wasla/ownership/gate] dist/db/migrate-cli.js`، والبوابة حاضرة بالضبط حين تعتمد الحزمة على `@wasla/ownership`
  - حزمة مجمّدة في سجل الملكية لا تعتمد على `@wasla/ownership`
  - غياب `src/db/migrate-cli.ts` أو سكربت `build`
- **حالات الحوكمة** (`gov-cases-container-image.sh`): خمس طفرات جديدة، 11هـ إلى 11ط، وكل واحدة يجب أن تُسقط الفحص:
  - `tsx`
  - غياب السكربت
  - مجمّد بلا بوابة
  - مجمّد بلا اعتماد
  - بوابة على حزمة نشطة لا تعتمد عليها
- **`scripts/container/verify-image-migrations.sh`** (جديد، غير موصول بـCI بعد):
  - يشغّل الهجرة داخل الصورة لكل حزمة.
  - النشطة والمجمّدة جزئيًا تُشغَّل مرّتين.
  - المجمّدة يجب أن تخرج بالرمز 78 دون جدول جديد.
  - قاعدة لا تجيب، وغياب `DATABASE_URL`، يجب أن يعطيا فشلًا صريحًا؛ الرموز 124 إلى 127 مرفوضة لأنها تعني أن الهجرة لم تُجرَّب.
- **`verify-image-contract.sh`:** خطوة «الإقلاع» صارت تُسمّى «فحص ربط وحدات». هي تقبل أي خروج بلا خطأ حلّ، فليست إثبات إقلاع.
- **اختبار `services/partners/src/__tests__/schema-idempotency.integration.test.ts`:** كل `CREATE` محروس بـ`IF NOT EXISTS`، والتطبيق الثاني يحفظ الصفوف والفهارس.

## الأدلة المحلية (Node 26.15.0، pnpm 9.15.9، Docker، PostgreSQL 17.12 و18.7)

| الأمر | النتيجة |
|---|---|
| `MIGRATE_DATABASE_URL=… scripts/container/verify-image-migrations.sh wasla-market:mig` (PG 17.12) | خروج 0: 16 حزمة؛ 5 هاجرت مرّتين، و11 خرجت بـ78 دون جدول جديد، وقاعدة لا تجيب ⇒ 1، وبلا `DATABASE_URL` ⇒ 1 |
| السكربت نفسه (PG 18.7) | خروج 0 بالنتائج نفسها |
| إقلاع بعد الهجرة | `marketplace` `/health` ⇒ 200، و`search` `/search/health` ⇒ 200 |
| `services/partners`: `vitest run --config vitest.integration.config.ts` | 18/18 (4 ملفات) |
| `services/partners`: `vitest run` · `tsc --noEmit` | 68/68 · خروج 0 |
| الاختبار الجديد على `schema.sql` القديم | 2/2 فاشلًا (كما يُتوقع) |
| `bash scripts/checks/test-governance.sh` | 843 ✓ / 1 ✗ قبل إعادة توليد الأساس (`test_files_tracked` 603→604)، ثم `validate-baseline.sh` أخضر |
| `bash scripts/checks/verify-governance.sh` | خروج 0 |

## عيبان كشفهما القياس
1. فرض البوابة على كل حزمة أسقط النشطة بـ`ERR_MODULE_NOT_FOUND`، لأنها لا تعتمد على `@wasla/ownership`.
2. `partners` لم يكن قابلًا لإعادة التشغيل: `relation "idx_credentials_tenant" already exists`.

## غير مُثبت محليًا
- بُنيت الصورة من `Dockerfile` مع سطرين لشهادة وسيط TLS في بيئة البناء، فليست مطابقة حرفيًا لـ`Dockerfile` المستودع. الحكم على الصورة الحقيقية لـ`image-supply-chain` في CI.
- لم يُثبت ترتيب الهجرات بين الخدمات، ولا هجرة فوق بيانات حقيقية، ولا فصل دور الهجرة عن دور التشغيل.
