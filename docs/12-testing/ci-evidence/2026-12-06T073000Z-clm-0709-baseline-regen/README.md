# إعادةُ توليدِ الأساسِ بعدَ دمجِ `main` (CLM-0709 · CLM-0711)

**السببُ المقيس:** دمجُ `origin/main` (PR #8 — `doc-gate-integrity`) أضافَ
`tools/doc-gate/integrity.test.mjs`، فصارَ `test_files_tracked` الحيّ **597**
مقابلَ **596** في الأساسِ الملتزمِ. البابُ 2 من `validate-baseline.sh` رفضَ
الفرقَ، فسقطَ الفحصُ 11 ومن ورائِه `verify` و`حزمةُ اختبارِ الحوكمة` في
`governance-guard` — **عيبٌ واحدٌ بثلاثةِ مظاهرَ**، لا ثلاثةُ عيوبٍ.

**الأرقامُ الحركيّةُ من قياسٍ لا من وراثة:** `tests_passed` 6358 ·
`test_files_executed` 449 · `governance_suite_cases` 827 — وهي نفسُ أرقامِ
الأساسِ السابقِ، فالتغييرُ في العدَّادِ الساكنِ وحدَه.

**الحدُّ المُعلَن:** السجلُّ `raw/verify-local-before-fix.log` هو تشغيلُ
`bash scripts/verify.sh` على الشجرةِ **قبلَ** تصحيحِ الأساس، فحكمُهُ
`verify_overall=failed` لأنّ الفحصَ 11 نفسَه هو الذي كانَ يسقط. الأساسُ
الملتزمُ النهائيُّ يُولَّدُ من سجلِّ التشغيلِ **بعدَ** التصحيح
(`raw/verify-local-after-fix.log`) ولا يُحرَّرُ رقمٌ بيد.
