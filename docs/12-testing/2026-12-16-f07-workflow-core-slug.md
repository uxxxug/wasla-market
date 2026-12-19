# F-07 — مرجعُ CORE في سيرِ العملِ والإحالاتُ الحيّةُ إلى مستودعاتٍ سابقة (2026-12-16، CLM-0777)

**الحقيقة (main `0f332c4c`):** سيرا عملٍ يسحبانِ CORE بالاسمِ القديم، فيعملانِ عبرَ إعادةِ توجيهِ GitHub وحدَها:

| الملفّ:السطر | قبل | بعد |
| --- | --- | --- |
| `.github/workflows/ci.yml:1099` (وظيفةُ `core-e2e`) | `repository: uxxxug/wasla-core` | `repository: waslah-app/core` |
| `.github/workflows/ci.yml:1058` (تعليق) | `github.com/uxxxug/wasla-core` | `github.com/waslah-app/core` |
| `.github/workflows/core-pin-freshness.yml:33` | `repository: uxxxug/wasla-core` | `repository: waslah-app/core` |
| `packages/ownership/component-ownership.json:2` (`$comment`) | `Governing: uxxxug/waslah-move docs/adr/0339…` | `Governing: waslah-app/move-pro docs/adr/0339…` |
| `docs/00-rules/PUSH_DOCUMENTATION_RULE.md:28` | رابطُ `uxxxug/wasla-core/…/DOCUMENTATION_RULE.md` | رابطُ `waslah-app/core/…/DOCUMENTATION_RULE.md` |
| `docs/15-decisions/ADR-076-…:7` | — | سطرُ تصحيحٍ بالإضافة؛ سطرُ `Related` الأصليُّ باقٍ كما هو |

**القياسُ (2026-12-16، `gh api repos/<slug> --jq .full_name`، قراءةٌ فقط):**
- `uxxxug/wasla-core` يُحالُ إلى `waslah-app/core`.
- `uxxxug/wasla-market` يُحالُ إلى `waslah-app/market`.
- `uxxxug/waslah-move` **مستودعٌ قائمٌ بذاته** وليس إحالةً. وهو المستودعُ السابقُ الممنوعُ مصدراً للتنفيذ.

**الأثر:**
- لا يتغيّرُ سلوكُ CI اليوم، فالإحالةُ تصلُ إلى المستودعِ نفسِه، والبصمةُ `WASLA_CORE_SHA` لم تتغيّر.
- كانت سلامةُ سلسلةِ التوريدِ معلّقةً على الإحالة. لو أُنشئَ `uxxxug/wasla-core` من جديد، لسحبَ `core-e2e` و`core-pin-freshness` مستودعاً آخر بلا أيِّ تنبيه.
- وسجلُّ الملكيّة كان يسمّي `uxxxug/waslah-move` مرجعاً حاكماً، مع أنّه المستودعُ الممنوع.

**ما لم يُغيَّر عمداً، وسببُه:**
- **أدلّةٌ تاريخيّة**، لأنّها تسجّلُ ما قيسَ يومَها ولا تُمحى:
  - `docs/12-testing/ci-evidence/**`
  - `MERGE_BLOCKING.json` (`measured_from`)
  - `DEPENDABOT.md:11`
  - `DR_ISOLATED_RESTORE_PROOF.md:53`
  - `STATE_SYNC_RULE.md:178`
  - `HA_CAPACITY_DR.md:267-268`
  - `BRANCH_EVIDENCE.md`
  - `TASK_LOG.md` و`ROADMAP.md` و`LAUNCH_EXECUTION_BOARD.md`
- **ملفّاتٌ يعدّلُها #71** المنتظرُ للمراجعة، وتُصحَّحُ بعد دمجه منعاً للتعارض:
  - `docs/12-testing/CROSS_SYSTEM_E2E.md:10,19,40`، والسطرُ 40 أمرُ `git clone` حيّ
  - `docs/02-architecture/CORE_INTEGRATION.md:84`
- **ملفّاتٌ يعدّلُها #66 و#69**: `docs/14-runbooks/DB_BACKUP_SECRETS.md:76-80,102-104`، وفيها أوامرُ المالكِ `gh secret set/workflow run -R uxxxug/wasla-market`. تُصحَّحُ بعد دمجهما.
- **ملفّاتٌ مثبّتةٌ بالبصمة** في `tools/doc-gate/WORKFLOW_PINS.json`، فتغييرُها يحتاجُ طلبين أو إصداراً من Core:
  - `tools/doc-gate/*`، ومنها `policy.json:3` `"repository": "uxxxug/wasla-market"`
  - تعليقاتُ `.github/workflows/doc-gate*.yml`
- **ملاحظاتُ `infra/secrets/secret-inventory.json`** بأنّ «`uxxxug/wasla-core` is private»: هذه الملاحظاتُ متقادمة، لأنّ CORE عامّ. تُصحَّحُ في طلبٍ مستقلّ، لأنّها تمسُّ تصنيفَ الأمان.
- **السكربتاتُ الثلاثة**: يغطّيها #72 (CLM-0775).

**الحارسُ الدائم (منعُ العودة):**
- `scripts/checks/validate-workflow-supply-chain.sh` البابُ 8: يُسقِطُ كلَّ سطرٍ حيٍّ في `.github/workflows/*.yml` يطابقُ `(repository:\s*["']?|uses:\s*|github\.com[/:])(uxxxug|skyosv10-art)/`. التعليقاتُ (السطرُ الذي يبدأُ بـ`#`) لا تُعَدّ، فالسجلُّ التاريخيُّ في التعليقاتِ باقٍ.
- الطفراتُ في `scripts/checks/test-governance.sh` [ط2]: أربعُ طفراتٍ تُسقِطُ الحارسَ، وضابطٌ موجبٌ يمرّ. كلُّها ✓ محلّيّاً (2026-12-16).
- مقيس: الحارسُ نفسُه على شجرةِ `origin/main` (`0f332c4c`) يُسقِطُ `ci.yml` و`core-pin-freshness.yml`، ويمرُّ على هذا الفرع.

**التحقّق:**
- `rg -n --hidden 'uxxxug/' .github packages` بعد التغيير: لم يبقَ إلّا تعليقُ `doc-gate*.yml` المثبَّت.
- `bash scripts/checks/verify-governance.sh` و`bash scripts/checks/validate-state-sync.sh origin/main HEAD`.
- الحكمُ الفعليُّ لوظيفتَي `core-e2e` و`core-pin-freshness` في CI. تسحبانِ CORE الآن من `waslah-app/core` مباشرةً.

## إضافةٌ مؤرّخة (2026-12-18، دمجُ main `ed091807` في هذا الفرع)

- **FACT:** تصحيحُ مستودعِ CORE في `ci.yml:1058,1099` و`core-pin-freshness.yml:33` وصلَ `main` عبرَ #87 (CLM-0794، `fb325c9a`)، والقيمُ الاحتياطيّةُ في السكربتاتِ الثلاثةِ وصلتْ عبرَ #88 (CLM-0795، `0b46b86f`). فبعدَ الدمجِ لا يغيّرُ هذا الطلبُ أيَّ سيرِ عمل.
- **ما بقيَ في نطاقِ هذا الطلب:** البابُ 8 في `validate-workflow-supply-chain.sh` وطفراتُه الخمسُ في `test-governance.sh` [ط2] (حارسُ منعِ العودة)، و`component-ownership.json` (`waslah-app/move-pro`)، و`PUSH_DOCUMENTATION_RULE.md:28`، وسطرُ التصحيحِ في ADR-076.
- جدولُ «قبل/بعد» أعلاه يبقى سجلًّا لما قيسَ على `0f332c4c`.
