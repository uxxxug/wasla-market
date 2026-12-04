# CLM-0704 — طلبُ المتجرِ يُنفَّذُ ميدانيًّا عبرَ WASLA CORE (ADR-077)

**التاريخ:** 2026-12-04 · **البند:** M8-03 · **الفرع:** `core-integration/clm-0704-core-fulfillment`.

## النتائجُ المحليّة (ليست CI)

| الفحص | النتيجة |
| --- | --- |
| `scripts/verify.sh` كاملًا على `cf452d01` (`raw/verify.log`) | الأنواعُ ✓ · الاختباراتُ ✓ (`services/delivery` 606/606) · الحوكمةُ ✗ (9 · 10 قائمتان؛ 11 · 26 تُحَلّانِ بهذا الدليلِ والأساس) |
| تكاملُ `services/delivery` على PostgreSQL منفصل (`delivery_it`) | 168/168 + 1 يُتخطّى بلا CORE |
| `core-bridge.integration.test.ts` أمامَ CORE حقيقيٍّ (`uxxxug/wasla-core@73f14672`) بقاعدةٍ منفصلة | 8/8 |
| `packages/ownership` | 18/18 |

## ما كشفَتْه الحوكمةُ فأُصلِح

- **الاختبارات)** `pool-tls-coverage` (RISK-0060): مجمّعُ `core-bridge` كان `new pg.Pool` عاريًا ⇒ صارَ `guardPgPool(withPgPoolDefaults(…))` (TLS ومهلٌ وقاطعُ دائرة).
- **12)** مستقبِلُ webhook في `core-bridge/main.ts` (`node:http`) خارجَ السجلّ ⇒ أُعلِنَ في `SERVICE_AUTH_ENFORCEMENT.md` حدًّا خارجيًّا بتوقيعِ CORE.
- **18)** `CORE_BRIDGE_PORT` و`WASLA_CORE_RELAY_INTERVAL_MS` بـ`Number()` عارٍ ⇒ `readPortEnv`/`readIntEnv` وسُجِّلت مع `WASLA_CORE_ORGANIZATION_ID` و`WASLA_CORE_REQUESTED_SERVICE`.

## الإخفاقاتُ القائمةُ قبلَ الدفعة

9) ثغرتا `i18next`/`ws` · 10) تواريخُ مراجعةٍ منتهيةٌ في سجلِّ المخاطر — كما على `main`.

## إعادةُ توليدِ الأساس

`test_files_tracked` +1 (`core-bridge.integration.test.ts`) · بصمةُ `pnpm-lock.yaml`.
