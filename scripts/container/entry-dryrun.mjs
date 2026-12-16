// entry-dryrun.mjs — يُقاسُ داخلَ الصورةِ: هل الحزمةُ محلولةٌ وملفُّ مدخلِها موجودٌ؟ (M2-01)
//
// يُشغَّلُ بعدَ أن يَحلَّ المدخلُ الحزمةَ بـ`resolve-package.mjs` ويدخلَ دليلَها،
// فمجرّدُ وصولِهِ إلى التنفيذِ يُثبِتُ أنَّ الحزمةَ موجودةٌ داخلَ الصورةِ ومحلولةٌ
// من بيانِ فضاءِ العملِ نفسِهِ لا من قائمةٍ مكتوبةٍ. ثمَّ يقرأُ `start`
// ويتحقّقُ من وجودِ الملفِّ الذي تُشيرُ إليهِ — لا من صحّةِ منطقِهِ.
//
// رموزُ الخروجِ مُفرَّقةٌ بقصدٍ: «لا أمرَ start» ≠ «أمرٌ غيرُ مفهومٍ» ≠ «ملفٌّ
// مفقودٌ»، فالفشلُ الواحدُ الغامضُ يُخفي ثلاثةَ أسبابٍ مختلفةِ العلاجِ.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const manifestPath = resolve(process.cwd(), "package.json");
if (!existsSync(manifestPath)) {
  console.error(`dryrun: لا package.json في ${process.cwd()}`);
  process.exit(69);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
// M2-02: the image declares WASLA_START_SCRIPT=start:runtime; the dry run measures
// the same script the entrypoint will exec, never a different one.
const scriptName = process.env.WASLA_START_SCRIPT || "start";
const start = manifest.scripts?.[scriptName];
if (!start) {
  console.error(`dryrun: ${manifest.name}: لا أمرَ ${scriptName}`);
  process.exit(70);
}
if (scriptName !== "start" && /\btsx\b/.test(start)) {
  console.error(`dryrun: ${manifest.name}: ${scriptName} still loads tsx — «${start}»`);
  process.exit(73);
}

// ADR-076: a frozen package's start runs the ownership gate first; the gate is not
// its entry file, so it is stripped before the entry is located.
const gated = /@wasla\/ownership\/gate\b/.test(start);
const match = start.replace(/--import\s+@wasla\/ownership\/gate(?:\s+-e\s+0\s*&&)?/g, "").match(/([\w./-]+\.(?:ts|mts|js|mjs|cjs))/);
if (!match) {
  console.error(`dryrun: ${manifest.name}: تعذّرَ استخراجُ ملفِّ المدخلِ من «${start}»`);
  process.exit(71);
}

const entry = resolve(process.cwd(), match[1]);
if (!existsSync(entry)) {
  console.error(`dryrun: ${manifest.name}: ملفُّ المدخلِ مفقودٌ داخلَ الصورةِ — ${match[1]}`);
  process.exit(72);
}

console.log(`dryrun ok: ${manifest.name} [${scriptName}] → ${match[1]}${gated ? " (ownership gate: frozen packages exit 78 at start)" : ""}`);
