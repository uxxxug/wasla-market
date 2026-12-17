# 2026-12-17 — CLM-0791 — برهانُ حزمةِ الاستضافةِ المحلّيّة (infra/local)

**القاعدة:** فرعُ PR #75 (`feat/m2-02-runtime-migrations` @ `2790d98c`) — يحتاجُ `db:migrate:runtime` منه.
**الأدوات:** Docker 29.1.3 · Compose v2.40.3 · `postgres:17.12-alpine@sha256:af0fdbc8…8428` · `caddy:2.10.2-alpine@sha256:4c6e91c6…530d`.

## ما يقيسُه `scripts/local/stack-smoke.sh` (26 ادّعاءً، 26/26 محلّياً)

| # | الادّعاء | المقيسُ محلّياً |
|---|---|---|
| 1 | الحزمةُ تُقلِعُ بالترتيب postgres → migrate → 3 خدمات (healthy) → edge | ✓ |
| 2 | `migrate` يخرجُ 0 للحزمِ الخمسِ بدورِ `wasla_app` | ✓ |
| 3 | `wasla_app` بلا SUPERUSER/CREATEDB/CREATEROLE/BYPASSRLS/REPLICATION | ✓ |
| 4 | كلُّ جداولِ `public` (47) يملكُها `wasla_app` | ✓ |
| 5 | PostgreSQL بلا منفذٍ منشور | ✓ |
| 6 | marketplace `/health` = `{"mode":"postgres","status":"ok"}` في NODE_ENV=production | ✓ |
| 7–12 | `/stores` `/products` `/categories` `/search` `/delivery` `/store-orders` ⇒ 401 (وصلَتِ الخدمةَ وهويّةُ الخدمةِ مفروضة) | ✓ |
| 13–14 | `/customers` `/partners` ⇒ 503 صريح | ✓ |
| 15–22 | `/identity` `/orders` (مُجمَّدة) و`/health` `/search/health` `/delivery/health` `/delivery/ready` `/partners/ready` `/metrics` ⇒ 404 عبرَ الحافّة (أُضيفت الخمسةُ الأخيرةُ في 2026-12-17 بعدَ مراجعةِ المسارات: كانت الحافّةُ تمرّرُ `/search*` `/delivery*` `/partners*` كاملةً) | ✓ |
| 23 | بصمةُ المصدرِ بعدَ البذرِ الاصطناعيّ: 5,201 صفّاً · 47 جدولاً | ✓ |
| 24 | نسخةٌ (427,037 بايت) → استعادةٌ `--network none` ⇒ بصمةٌ مطابقة · 2.85 ث | ✓ |
| 25 | نسخةٌ مُعبَثٌ ببايتٍ ⇒ `sha256sum -c` يفشلُ قبلَ الاستعادة | ✓ |
| 26 | البصمةُ نفسُها بعدَ `down` ثمَّ `up` | ✓ |
| — | خروجُ السكربت 0 (`rc=0`) | ✓ |

و`scripts/checks/validate-local-stack.sh`: اختبارٌ ذاتيٌّ 9/9 طفرات (صورةٌ بلا بصمة · postgres منشور · بلا read_only ·
خدمةٌ مُجمَّدة · توجيهٌ خاطئ · بادئةٌ بلا handle · شبكةٌ غيرُ internal · market.env غيرُ مُتجاهَل) ثمَّ «سليم» على الحزمةِ الفعليّة.
و`validate-workflow-supply-chain.sh`: 22 سيرَ عملٍ مُعلَناً.

## ما كشفَه التشغيلُ لا الكتابة

1. كلمةُ مرورِ السرِّ بوضعِ 0600 لا يقرؤها `postgres` (uid 70) فيموتُ سكربتُ التهيئةِ صامتاً ويُعيدُ `restart` الإقلاعَ بلا دور ⇒ المجموعة 70 و0640، وموثَّقٌ في README.
2. `search` يطلبُ `CREATE EXTENSION pg_trgm` ⇒ يُنشِئُه المشرفُ عند التهيئة بدلاً من منحِ التطبيقِ `CREATE` على القاعدة.
3. `partners` لا أمرَ تشغيلٍ له (exit 70) و`customers` يرفضُ production بقصدٍ (ADR-076) و`delivery` يتطلّبُ Core (ADR-077) و`WASLA_CORE_URL` يجبُ أن يكونَ https.

## غيرُ المقيس / حدودُ البيئة

- **بيئةُ القياسِ المحلّيّةِ بلا iptables:** DNS المدمجُ في Docker لا يعملُ فيها، فشُغِّلَ السكربتُ بملفِّ تجاوزٍ **خارجَ المستودع**
  (`COMPOSE_OVERRIDE`: عناوينُ ثابتةٌ و`extra_hosts`) و`EDGE_URL` على عنوانِ الحافّة؛ وبُنيَتِ الصورةُ بنسخةٍ من `Dockerfile` تضيفُ
  شهادةَ وسيطِ TLS للبيئة. **الحكمُ على الملفّاتِ كما هي لـ`local-stack.yml` في CI** (Docker كاملُ الشبكة، `build-image.sh` بلا تعديل).
- لا خادمَ حقيقيّ ولا Core حيّ ولا TLS حقيقيّ ولا نقلَ خارجَ الموقع ⇒ لا READY FOR LOCAL DEPLOYMENT.
