# M2-02 — تشغيل الصورة من dist المترجم: البوابات والأدلة (CLM-0774)

## البوابات المضافة أو المعدّلة
- **البوابة 11 (`gate_compiled_runtime`)** في `scripts/checks/lib/runtime_artifacts.py`، ضمن الفحص 19 (`container_image_gates.py`). ترفض:
  - تصديرًا لـ`src/*.ts` بلا شرط `wasla-runtime`، أو شرطًا لا يسبق `import`/`default`
  - `main` بلا `exports`
  - شرط `wasla-runtime` في حزمة بلا سكربت `build`
  - حزمة لها `start` بلا `start:runtime`
  - `start:runtime` يحمّل `tsx` أو يخالف الأمر المشتق من `start`
  - طبقة بناء في Dockerfile لا تعيد التثبيت بـ`pnpm install --prod --frozen-lockfile`
- **`scripts/container/verify-image-contract.sh`:** يفحص غياب أدوات التطوير (`tsx`، `esbuild`) من `node_modules/.pnpm`. ويُقلع كل حزمة إقلاعًا حقيقيًا، ويفشل عند `ERR_MODULE_NOT_FOUND` و`ERR_PACKAGE_PATH_NOT_EXPORTED` و`ERR_UNKNOWN_FILE_EXTENSION` و`ERR_UNSUPPORTED_DIR_IMPORT` و`Cannot find module/package`.
- **حالات الحوكمة** (`gov-cases-container-image.sh`):
  - حالات البوابة 10 صارت تعدّل مُدخلًا اختباريًا (`CVE-2099-0001`، `RISK-0049`، انتهاء اليوم+30)، لأن ملف الاستثناءات صار فارغًا.
  - أضيفت أربع طفرات للبوابة 11، وكل طفرة يجب أن تُسقطها.

## الأدلة المحلية (رأس `1d858714`، Node 26.15.0، pnpm 9.15.9، PostgreSQL 18.7؛ لا Docker)

| الأمر | النتيجة |
|---|---|
| `bash scripts/checks/test-governance.sh` | 839 ✓ / 0 ✗، خروج 0 |
| `bash scripts/checks/verify-governance.sh` | خروج 0 |
| `pnpm -r typecheck` | خروج 0 |
| `pnpm -r test` | 6397 ناجحًا / 0 فاشلًا / 166 متخطى (مطابق لـ main بالعدّ نفسه) |
| إقلاع المداخل الـ18 عبر entrypoint (محاكاة `/app`) | 11 خرجت بالرمز 78 و7 بأخطاء إعداد صريحة؛ 0 أخطاء حل وحدات |

## غير مُثبت محليًا
بناء الصورة وTrivy وSBOM وقابلية إعادة البناء: يشهد عليها `image-supply-chain` في CI على رأس الطلب.
