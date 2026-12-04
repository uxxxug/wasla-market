# CLM-0703 — عميلُ CORE الرسميُّ والتحقّقُ من الجلسةِ والصلاحيّاتِ عبرَ CORE

**التاريخ:** 2026-12-04 · **البند:** M8-02 · **الفرع:** `core-integration/clm-0703-core-client`.

## النتائجُ المحليّة (ليست CI)

| الفحص | النتيجة |
| --- | --- |
| `scripts/verify.sh` كاملًا على `a223750e` (`raw/verify.log`) | الأنواعُ ✓ · الاختباراتُ ✓ · الحوكمةُ ✗ |
| `packages/core-client` | 23/23 وحدة · 13/13 أمامَ CORE حقيقيٍّ (`73f14672`) بقاعدةٍ منفصلة |
| `services/customers` · `bots/customer-bot` | 154/154 · 62/62 |

## ما كشفَتْه الحوكمةُ فأُصلِح (بعدَ `a223750e`)

- **1/3)** سطرُ `Work Item(s)` في السجلِّ انتهى بنقطةٍ (`M8-02.`) فلم يُطابِق اللوحة.
- **12)** `packages/core-client/src/http.ts` جالبٌ خامٌ خارجَ السجلّ ⇒ أُعلِنَ في `SERVICE_AUTH_ENFORCEMENT.md` حدًّا خارجيًّا إلى CORE باعتمادِ CORE.
- **18)** متغيّراتُ `WASLA_CORE_*` وقرّاءُ `NODE_ENV` الجددُ غيرُ مسجَّلين، وتحليلٌ رقميٌّ عارٍ للمهلة ⇒ سُجِّلت في `env-registry.json` (والمولَّدانِ) وقُرئت المهلةُ بـ`readIntEnv`.
- **26)** خطرٌ مذكورٌ بلا رقم ⇒ سُجِّلَ RISK-0073 (`open`).

بعدَ الإصلاح: `validate-config-schema.sh` ✓ · `validate-service-auth-coverage.sh` ✓ · `validate-launch-board.sh` ✓ · `core-client` 23/23 و`tsc` ✓ — ولم يُعَد `verify.sh` كاملًا لأنّ الإصلاحاتِ لا تُضيفُ اختبارًا ولا حزمة.

## الإخفاقاتُ القائمةُ قبلَ الدفعة

9) ثغرتا `i18next`/`ws` · 10) 26 تاريخَ مراجعةٍ منتهيًا في سجلِّ المخاطر.

## إعادةُ توليدِ الأساس

`packages` 75→76 · `packages_with_test` 75→76 · `packages_with_typecheck` 71→72 (`@wasla/core-client`) · `test_files_tracked` 589→593 (أربعةُ ملفّاتِ اختبار) · بصمةُ `pnpm-lock.yaml`.
