# إخراجُ Render من التشغيل — 2026-12-17 (CLM-0786، الشريحة الأولى)

## قرارُ المالك (نصًّا، 2026-12-17)

> «Market وRender — أوافق على تعطيل GitHub Actions workflow التالي فورًا: service-health.yml … بعد التعطيل:
> افتح PR لإزالة الفحص المجدول ومسارات Render التشغيلية المتبقية. أزل أي اعتماد تشغيلي على Render من Market.
> احتفظ بالأدلة التاريخية اللازمة للتدقيق. لا تعطّل بقية GitHub Actions. لا تتصل بـRender ولا تشغّل أي
> workflow يستهدفه. هذا الإجراء لا يعني تجميد تطوير Market.»

الهدفُ الاستضافيُّ المعتمدُ خادمٌ محلّيٌّ مملوك؛ Render خارجَ الخطّة (توجيهُ التسليمِ الهندسيِّ 2026-12-16).

## ما نُفِّذ

| الخطوة | الأثر | الدليل |
|---|---|---|
| تعطيلُ `service-health.yml` (المعرّف 440724543) | `disabled_manually` منذ `2026-12-16T21:19:17Z`؛ لا تشغيلَ بعدَه | `gh api repos/waslah-app/market/actions/workflows/440724543` |
| حذفُ الملفّ (هذا الطلب) | لا جدولةَ `23 */6 * * *` ولا GET `/health` على خدماتِ Render الأربعَ عشرة | الفرق في هذا الطلب |

**الملفُّ المحذوفُ محفوظٌ للتدقيق في التاريخ:** `.github/workflows/service-health.yml` على main `4f283dfa`
(blob `72734a28f45f211f143fcf4d9a7854ceef3ea213`). يُستعادُ بـ`git show 4f283dfa:.github/workflows/service-health.yml`.

**آخرُ التشغيلات (من GitHub، بلا اتصالٍ بـRender):** 49906463003 (2026-12-16T21:14Z، failure)،
49755921737، 49559562056، 49309896127 (failure)، 49169182376 (2026-12-13، success).

## ما لم يُحذف بعد، وسببُه

هذه مساراتٌ تشغيليّةٌ إلى Render، وكلُّها `workflow_dispatch` فقط ولا تجري تلقائيًّا (ADR-073). تُزالُ في شريحةٍ
ثانيةٍ مستقلّةٍ لأنّ حرّاسًا في `scripts/verify.sh` تقرؤها:

- `render-deploy.yml` مع `scripts/deploy/render-sync.py` و`render_plan.py` و`runtime_reads.py` و`runtime-reads.json` و
  `infra/render/deploy-target.json`، والحارسانِ `validate-render-deploy-target.sh` و`validate-render-deploy-plan.sh`.
- `dr-render-cutover.yml` و`risk-0056-cutover.yml` و`risk-0060-render-tls.yml` مع سكربتاتها
  (`render-dr-cutover.py` و`render-cutover.py` و`render-tls-activate.py`)، و`infra/render/host-sources.json`
  و`validate-render-host-sources.sh`، و`pool-tls-coverage.test.ts` الذي يقرأُ بصمةَ CA من `render-tls-activate.py`.
- أهدافُ المراقبة (`infra/observability/targets/render-*.targets`) تصفُ مضيفاتِ Render؛ تُستبدَلُ بأهدافِ الخادمِ المحلّيِّ
  عندَ إعدادِه، ولا تُحذَفُ قبلَ ذلك حتّى لا تبقى المراقبةُ بلا هدف.

`risk-0060-plaintext-probe.yml` لا يمسُّ Render (يقيسُ رفضَ الاتصالِ غيرِ المشفَّرِ بقاعدةِ البيانات) فيبقى.

## ما بقيَ في الحرّاس

- `validate-observability-targets.sh`: القاعدة 7 صارت «`check-health.py` بلا اسمِ مضيف» وحدَها؛ حُذفت طفرةُ
  «health workflow watches a non-owner» لأنّ موضوعَها لم يَعُد موجودًا (9/9 طفراتٍ مرصودة).
- `validate-workflow-supply-chain.sh`: حُذف سطرُ `service-health.yml` من الجرد (20 سيرَ عملٍ، الجردُ مطابِق).
- `scripts/ops/health/check-health.py` باقٍ أداةً يدويّةً بلا اسمِ مضيف؛ لا يستدعيه شيءٌ مجدول.
- نمطا المسارِ في `tools/doc-gate/policy.json` و`scripts/checks/lib/state-sync-map.json` باقيانِ بلا تغيير: نمطٌ بلا ملفٍّ
  لا يُطابقُ شيئًا، وتعديلُ سياسةِ البوّابةِ خارجَ نطاقِ هذه الشريحة.

## الرجوع

`git revert` لهذا الطلب يعيدُ الملفَّ، ثمّ يلزمُ تفعيلُه يدويًّا (`gh workflow enable 440724543`) — ولا يُفعَلُ ذلك إلا بقرارِ المالك.
