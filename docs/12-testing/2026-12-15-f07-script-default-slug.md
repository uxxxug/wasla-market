# F-07 — الاسم الافتراضيّ للمستودع في سكربتات التشغيل (2026-12-15، CLM-0775)

**الحقيقة (main `0f332c4c`):** ثلاثة سكربتات تعود إلى `uxxxug/wasla-market` حين لا يوجد `GITHUB_REPOSITORY`، أي عند التشغيل المحلّيّ أو اليدويّ:

| الملفّ:السطر | قبل | بعد |
| --- | --- | --- |
| `scripts/ops/merge-on-approved-head.sh:17,21` | `${GITHUB_REPOSITORY:-uxxxug/wasla-market}` | `${GITHUB_REPOSITORY:-waslah-app/market}` |
| `scripts/ci-evidence.sh:85` | كذلك | كذلك |
| `scripts/checks/validate-platform-branch-freshness.sh:100` | كذلك | كذلك |

**الأثر:**
- في CI لا يتغيّر شيء، لأنّ `GITHUB_REPOSITORY` موجود دائماً.
- خارجه كان الاسم القديم يعمل عبر إعادة التوجيه فقط. لو أُعيد إنشاء الاسم القديم، لاستهدف السكربت مستودعاً آخر، ومنه سكربت دمج.

**ما لم يُغيَّر عمداً:**
- أدلّة `docs/12-testing/ci-evidence/**` و`MERGE_BLOCKING.json` (`measured_from`)، لأنّها سجلّ تاريخيّ لما قيس يومها.
- ملاحظات `infra/secrets/secret-inventory.json`.
- محرّك `tools/doc-gate/*` المثبّت بالبصمة، الذي يتبع إصدار Core.
- مراجع `.github/workflows/*`، التي تحتاج تحديث تثبيت منفصلاً.

**التحقّق:**
- `bash -n` للسكربتات الثلاثة.
- `bash scripts/checks/test-ci-evidence.sh` ناجح.
