# CLM-0795 — القيمُ الاحتياطيّةُ لاسمِ المستودع في سكربتاتِ CI والتشغيل

**السياق:** ملاحظةُ المراجع في الجولة 7 على #87. ثلاثةُ سكربتات تأخذُ اسمَ المستودع من `GITHUB_REPOSITORY`، وتعودُ إلى `uxxxug/wasla-market` حين يغيب. وهذا الاسمُ قديمٌ محوَّلٌ منذُ نقلِ المستودع (F-07).

**التغيير:** صارت القيمةُ الاحتياطيّةُ `waslah-app/market` في ثلاثةِ مواضع:
- `scripts/ci-evidence.sh:85`: `CI_EVIDENCE_REPO` ثمّ `GITHUB_REPOSITORY`.
- `scripts/checks/validate-platform-branch-freshness.sh:100`: `WASLA_REPO_SLUG` ثمّ `GITHUB_REPOSITORY`.
- `scripts/ops/merge-on-approved-head.sh:17,21`: `REPO` ثمّ `GITHUB_REPOSITORY`.

ترتيبُ المتغيّرات لم يتغيّر. على GitHub يكونُ `GITHUB_REPOSITORY` معرَّفًا دائمًا، فلا يتغيّرُ سلوكُ CI.

**لم يُمَسّ:**
- تعليقا «Canonical policy» في `.github/workflows/doc-gate.yml` و`doc-gate-integrity.yml`، لأنهما مثبّتان بالبصمة ويحتاجان بروتوكولَ الخطوتين كما في core#144.
- `tools/doc-gate/policy.json`.
- نصوصُ الاختبار التي تستعملُ الاسمَ القديمَ مثالًا.
- حارسُ منعِ العودة، فهو في #74 (CLM-0777).

**القياس (محلّيّ):**
- `bash -n` ناجحٌ على الثلاثة.
- `rg uxxxug/wasla-market scripts/` بلا نتائج.
- `validate-{launch-board,work-claims,state-sync,workflow-supply-chain,ci-mandatory}.sh` ناجحة.
