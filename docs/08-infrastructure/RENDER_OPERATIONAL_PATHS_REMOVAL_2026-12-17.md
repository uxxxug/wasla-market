# إزالةُ مساراتِ Render التشغيليّة من Market — 2026-12-17 (CLM-0787، الشريحة الثانية)

**القرار:** المالك، 2026-12-17: «افتح PR لإزالة الفحص المجدول ومسارات Render التشغيلية المتبقية. أزل أي اعتماد تشغيلي على
Render من Market. احتفظ بالأدلة التاريخية اللازمة للتدقيق … لا تتصل بـRender ولا تشغّل أي workflow يستهدفه.»
الشريحة الأولى (CLM-0786) حذفت الفحصَ المجدولَ `service-health.yml`.

## المحذوف (يُقرأ من التاريخ على `4f283dfad6e38aa46559fc37e671542ef6ee52b9`)

| الملف | ما كان يفعله | آليّة التشغيل |
|---|---|---|
| `.github/workflows/render-deploy.yml` | نشرُ التزامٍ إلى خدماتِ Render (بيئة اختبار، ADR-073) | `workflow_dispatch` فقط |
| `.github/workflows/dr-render-cutover.yml` | تحويلُ Render مؤقّتًا إلى مشروعِ DR لقياسِ RTO (M6-18B) | `workflow_dispatch` فقط |
| `.github/workflows/risk-0056-cutover.yml` | نقلُ متغيّراتِ قاعدةِ البيانات في Render (CLM-0429) | `workflow_dispatch` فقط |
| `.github/workflows/risk-0060-render-tls.yml` | ضبطُ TLS المُتحقَّق على Render (CLM-0454) | `workflow_dispatch` فقط |
| `scripts/deploy/render-sync.py` و`render_plan.py` و`runtime_reads.py` و`runtime-reads.json` | أداةُ النشرِ الانتقائيّ | من `render-deploy.yml` |
| `scripts/ops/m6-18b-dr/render-dr-cutover.py` و`scripts/ops/risk-0056/render-cutover.py` و`scripts/ops/risk-0060/render-tls-activate.py` | أدواتُ كتابةٍ على Render API | من سيرِ العمل أعلاه |
| `scripts/checks/validate-render-deploy-target.sh` و`validate-render-deploy-plan.sh` | حارسا أداةِ النشر | من `scripts/verify.sh` |

روابطُ أدلّةِ CI التاريخيّة في `docs/12-testing/ci-evidence/` إلى هذه الملفّات تبقى كما هي: هي سجلٌّ لا يُعاد كتابتُه،
والملفّاتُ تُقرأ بـ`git show 4f283dfa:<path>`.

## المُعدَّل

- `infra/tls/supabase-root-2021-ca.pem.sha256` (جديد): بصمةُ CA المُثبَّتة `807025ad…cafa` نُقلت من `render-tls-activate.py`
  كما هي، و`packages/resilience/src/__tests__/pool-tls-coverage.test.ts` يقرؤها من هناك. قيست البصمةُ محلّيًّا من الشهادة فطابقت.
- `infra/render/host-sources.json`: حُذفت الملفّاتُ الأربعةُ المحذوفة من التصنيف.
- `scripts/checks/validate-render-host-sources.sh`: طفرةُ «حذفُ حارسِ أداةِ الكتابة» تستهدفُ الآن `scripts/deploy/dr-drill.py`
  (ما زال `legacy_only`)، وحُذف الاستثناءُ الخاصّ بـ`render-tls-activate.py`. القياس: ✓، و7/7 طفرات.
- `scripts/checks/validate-workflow-supply-chain.sh`: حُذفت أسطرُ الجرد الأربعة. القياس: ✓ على 17 سيرَ عمل (بعد دمج CLM-0786 يصير العدد 16).
- `scripts/verify.sh`: حُذفت خطوتا الحارسَين المحذوفَين.
- `infra/render/deploy-target.json`: بقي الملفّ، وحُدِّث تعليقُه فقط. لا يقرؤه أيُّ مسارِ نشر؛ يبقى سجلًّا تاريخيًّا، وعلامةَ جذرِ
  المستودع لأدواتِ `scripts/ops`، ومُدخَلَ «المالك المجمَّد» لـ`validate-render-host-sources.sh`.

## ما بقيَ عمدًا (وسببُه)

- `risk-0060-plaintext-probe.yml`: يقيسُ رفضَ الاتصالِ غيرِ المشفَّر بقاعدةِ البيانات، ولا يمسُّ Render.
- `render.yaml` و`validate-render-config.sh` و`infra/terraform/*` وأهدافُ `infra/observability/targets/render-*.targets`: وصفٌ
  لبنيةٍ لا يُطبَّق آليًّا، وتُستبدَل بإعداداتِ الخادمِ المحلّيِّ عند إعداده (WASLA_LOCAL_HOSTING_PLAN). حذفُها قبل ذلك يترك المراقبةَ بلا هدف.
- أدواتُ الحفرِ القديمة (`dr-drill.py` و`m3-07-*-drill.py`) ترفض التشغيل ما دام المالكُ القديمُ مجمَّدًا (exit 3)، فلا تمثّل مسارًا تشغيليًّا.

## الرجوع

`git revert` لهذا الطلب. لا يُشغَّل أيُّ سيرِ عملٍ مُعاد إلا بقرارِ المالك.
