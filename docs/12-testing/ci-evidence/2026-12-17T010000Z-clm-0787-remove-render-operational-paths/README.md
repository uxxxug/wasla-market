# CLM-0787 — إزالةُ مساراتِ Render التشغيليّة المتبقّية من Market

- **القرار:** المالك، 2026-12-17. التفاصيل في `docs/08-infrastructure/RENDER_OPERATIONAL_PATHS_REMOVAL_2026-12-17.md`.
- **لا اتصالَ بـRender، ولا تشغيلَ لأيِّ workflow، ولا تغييرَ في خدمةٍ حيّة.**
- **القياس المحلّيّ على هذا الفرع:**
  - `validate-render-host-sources.sh` ✓ (23 ملفًّا مصنّفًا؛ 3 أدواتِ كتابةٍ قديمة ترفض؛ 7/7 طفرات).
  - `validate-workflow-supply-chain.sh` ✓ (17 سيرَ عمل).
  - `validate-observability-targets.sh` ✓ (10/10 طفرات).
  - `validate-render-config.sh` ✓.
  - بصمةُ DER SHA-256 لـ`infra/tls/supabase-root-2021-ca.pem` المحسوبة بـnode `X509Certificate` = `807025ad50d4ed219d2c9c7d299c004f824eb00cf7f65afef607d07b72e6cafa`،
    وتطابقُ ما في `infra/tls/supabase-root-2021-ca.pem.sha256`.
- **غيرُ المقيس:** vitest لـ`packages/resilience` (لا `node_modules` محلّيًّا)، وCI على هذا الرأس.
