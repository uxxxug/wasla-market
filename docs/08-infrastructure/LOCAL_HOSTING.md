# LOCAL_HOSTING — حزمةُ Market على خادمٍ مملوك (CLM-0791 · M6-18B)

> **الحالة:** حزمةٌ مُختبَرةٌ آليّاً على مُشغِّلٍ (CI) وعلى مضيفِ تطويرٍ؛ **ليست READY FOR LOCAL
> DEPLOYMENT**. ذاك يحتاجُ مواصفاتِ الخادمِ الفعليِّ وتشغيلاً مُثبَتاً عليه (توجيهُ المالكِ 2026-12-17).
> Render خارجَ الخطّة ([ADR-073](../15-decisions/ADR-073-render-test-environment-only.md)).

## 1. ما يُشغَّلُ ولماذا هذا فقط

المصدرُ `packages/ownership/component-ownership.json`؛ المُجمَّدُ ملكُ Core/Move ولا يُشغَّلُ من Market.

| الحزمة | الحالة | في الحزمة المحلّيّة | السببُ المقيس |
|---|---|---|---|
| `@wasla/marketplace-service` | active | ✓ خدمةٌ + هجرة | يُقلِعُ في production؛ `/health` = `{"mode":"postgres","status":"ok"}` |
| `@wasla/search-service` | active | ✓ خدمةٌ + هجرة | يحتاجُ `pg_trgm` (يُنشِئُه المشرفُ في `10-app-role.sh`) |
| `@wasla/delivery-service` | partially-frozen | ✓ خدمةٌ + هجرة | يرفضُ الإقلاعَ بلا `WASLA_CORE_ORGANIZATION_ID` (ADR-077) |
| `@wasla/partners-service` | active | هجرةٌ فقط | **لا `start` ولا `start:runtime` في بيانِه** — `resolve-package` يرفضُه (خروج 70). عيبٌ مفتوح |
| `@wasla/customers-service` | partially-frozen | ملفُّ `core-identity` فقط | يرفضُ الإقلاعَ في production بقصد: `IdentityVerificationUnavailableError` (ADR-076) حتّى يُوصَلَ تحقّقُ الهويّةِ من Core |
| 11 حزمةً مُجمَّدة | frozen | ✗ | هجرتُها من الصورةِ تخرجُ 78 بلا كتابة (`verify-image-migrations.sh`) |

## 2. الحدود الأمنيّة (يفرضُها `scripts/checks/validate-local-stack.sh`)

1. كلُّ صورةٍ خارجيّةٍ ببصمة: `postgres:17.12-alpine@sha256:af0fdbc8…8428` · `caddy:2.10.2-alpine@sha256:4c6e91c6…530d`.
   وصورةُ Market من `WASLA_MARKET_IMAGE` بلا افتراضٍ (Compose يرفضُ الإقلاعَ بدونِه).
2. منفذٌ منشورٌ واحدٌ: الحافّة (80/443). PostgreSQL والخدماتُ على شبكةٍ `internal: true`.
3. خدماتُ Market: `read_only` · `tmpfs /tmp` · `cap_drop: [ALL]` · `no-new-privileges` · مستخدمُ الصورةِ `node` غيرُ جذر.
4. قاعدةٌ واحدةٌ `wasla_market`؛ المشرفُ `wasla_admin` للتهيئةِ والنسخِ وحدَهما، والخدماتُ والهجراتُ بـ`wasla_app`
   (NOSUPERUSER · NOCREATEDB · NOCREATEROLE · NOREPLICATION · NOBYPASSRLS · CONNECTION LIMIT 40)؛
   `REVOKE CREATE ON SCHEMA public FROM PUBLIC`؛ و`initdb --data-checksums --auth-host=scram-sha-256`.
5. الأسرارُ: ملفّاتُ Compose secrets لكلمتَي مرورِ PostgreSQL (مجموعة 70، 0640)، و`market.env` (0600) لبقيّتِها؛ كلاهما في `.gitignore`.
6. الحافّة: HSTS · nosniff · no-referrer · إسقاطُ `Server` · سجلُّ JSON · `admin off`. `/health` وكلُّ `/*/health` `/*/ready` `/*/metrics` غيرُ مكشوفةٍ خارجيّاً.

## 3. النسخُ والاستعادة

- `docker compose --profile backup run --rm backup` ⇒ `pg_dump -Fc` كاملٌ + `.sha256` + `pg_restore --list` قبلَ إعادةِ التسمية.
- `restore-drill.sh <dump>` ⇒ تحقُّقُ sha256 أوّلاً ثمَّ استعادةٌ في postgres بالبصمةِ نفسِها و`--network none` وبصمةُ محتوى
  (`postgres/fingerprint.sql`: عددُ الصفوفِ وmd5 لكلِّ جدول) تُقارَنُ بـ`EXPECT_FP`.
- **مقيسٌ (مضيفُ تطويرٍ، 2026-12-17، بياناتٌ اصطناعيّة 5,201 صفّاً في 47 جدولاً):** نسخةٌ 427 KB في ≈1.2 ث؛ استعادةٌ مطابقةٌ في 2.85–2.89 ث؛
  نسخةٌ مُعبَثٌ ببايتٍ واحدٍ رُفِضَت قبلَ الاستعادة؛ البصمةُ ثابتةٌ بعدَ `down`/`up`. **هذا ليسَ RTO إنتاجيّاً**: حجمُ البياناتِ والخادمُ غيرُ ممثَّلَين.
- **غيرُ مُنجَزٍ هنا (قرارُ المالك):** النقلُ خارجَ الموقعِ، المزوّدُ، الموقعُ الجغرافيّ، مدّةُ الاحتفاظِ، التشفيرُ عندَ النقل. والجدولةُ
  مؤقّتُ systemd على المضيفِ يُشغِّلُ أمرَ `backup` (لا يُفترَضُ مضيفٌ قبلَ مواصفاتِه).

## 4. البرهانُ الآليّ

`scripts/local/stack-smoke.sh` (سيرُ العملِ `.github/workflows/local-stack.yml`) يقيسُ 22 ادّعاءً ويفشلُ عند أوّلِ مخالفةٍ — التفصيلُ في
[`docs/12-testing/2026-12-17-clm-0791-local-stack.md`](../12-testing/2026-12-17-clm-0791-local-stack.md).

## 5. فجواتٌ مفتوحة (لا تُغلَقُ بهذا الملفّ)

| # | الفجوة | المالك |
|---|---|---|
| G1 | partners بلا أمرِ تشغيل | Market |
| G2 | customers يحتاجُ تحقّقَ هويّةٍ من Core (ADR-076) | Core + Market |
| G3 | marketplace/delivery يحتاجانِ Core حيّاً (`WASLA_CORE_URL` https) — الاختبارُ يشيرُ إلى `core.invalid` | Core |
| G4 | التطبيقاتُ الثابتة (customer/driver mini-app · admin-portal) والبوتات والمراقبة (`services/observability`) غيرُ مُدرَجة | Market |
| G5 | مواصفاتُ الخادم · DNS · شهادةُ TLS الحقيقيّة · النسخُ خارجَ الموقع | المالك |
| G6 | الحزمةُ تعتمدُ على `db:migrate:runtime` من PR #75 — لا تُدمَجُ قبلَه | — |
