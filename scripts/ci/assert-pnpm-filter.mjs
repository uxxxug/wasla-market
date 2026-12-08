#!/usr/bin/env node
// assert-pnpm-filter.mjs — مُرشِّحُ pnpm الذي لا يُطابِقُ حزمةً إخفاقٌ لا خضرة (M0-42).
//
// قِيسَ (pnpm 9.15.9): `pnpm --filter @wasla/لا-وجود test:integration` يطبعُ
// «No projects matched the filters» ويخرجُ **0**. فساقُ مصفوفةٍ في ci.yml حُذِفَت
// حزمتُها أو انجرفَ اسمُها تُعلَنُ **SUCCESS** ولم يُشغَّل اختبارٌ واحد — خضرةٌ صامتة.
// `scripts/run-tests.sh --verify-filters` يحرسُ شِقَّيه (M0-42)، لكنّ سيقانَ مصفوفاتِ
// `db-integration` و`exit-gate-e2e` و`run-shared-db-integration.sh` لم يحرسْها شيء.
//
// طبقتان مستقلّتان:
//   --static              بلا pnpm ولا تثبيت: كلُّ اسمِ حزمةٍ حرفيٍّ في سيرِ العملِ
//                         (`pkg: "@x/y"` · `--filter @x/y` · `--filter ./مسار`) وفي سيقانِ
//                         `scripts/ci/*.sh` (`"leg|@x/y"`) يجبُ أن يكونَ حزمةً في المستودع.
//   --runtime <name>...   داخلَ الساقِ بعدَ التثبيت: `pnpm -r list` يجبُ أن يحويَ الاسمَ.
//   --self-test           اختبارٌ سالب: اسمٌ زائلٌ يُرفَض، والصحيحُ يمرّ، والجردُ الفارغُ يُرفَض.
//
// الخروج: 0 = كلُّ مُرشِّحٍ يُطابِق · 1 = مُرشِّحٌ لا يُطابِق أو جردٌ لا يُقرأ (fail-closed).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function walkPackages(root) {
  const names = new Set();
  const dirs = new Set();
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name === "package.json") {
        try {
          const j = JSON.parse(fs.readFileSync(p, "utf8"));
          if (j.name) names.add(j.name);
          dirs.add(path.relative(root, d).split(path.sep).join("/") || ".");
        } catch { /* package.json غيرُ مقروءٍ لا يُحتسَبُ حزمة */ }
      }
    }
  }
  return { names, dirs };
}

// يستخرجُ المراجعَ الحرفيّةَ فقط؛ ما فيه `${{` أو `$` يُحَلُّ وقتَ التشغيلِ وتحرسُه --runtime.
export function extractRefs(text) {
  const refs = [];
  // سطورُ التعليقِ وثائقُ لا أوامر، و`<pkg>` عنصرٌ نائبٌ لا اسم.
  text = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const push = (r) => { if (r && !r.includes("$") && !r.includes("<")) refs.push(r); };
  for (const m of text.matchAll(/^\s*-?\s*pkg:\s*["']?([^\s"'#]+)["']?/gm)) push(m[1]);
  for (const m of text.matchAll(/--filter(?:=|\s+)["']?([^\s"';|&)]+)["']?/g)) push(m[1]);
  for (const m of text.matchAll(/^\s*"[a-z0-9_-]+\|(@[^"\s]+)"\s*$/gm)) push(m[1]);
  return refs;
}

export function staticCheck(root) {
  const { names, dirs } = walkPackages(root);
  const files = [];
  for (const sub of [".github/workflows", "scripts/ci"]) {
    const d = path.join(root, sub);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d).sort()) {
      if (/\.(ya?ml|sh)$/.test(f)) files.push(path.join(sub, f));
    }
  }
  const bad = [];
  let total = 0;
  for (const rel of files) {
    const refs = extractRefs(fs.readFileSync(path.join(root, rel), "utf8"));
    for (const r of refs) {
      total++;
      const ok = r.startsWith("./")
        ? dirs.has(r.replace(/^\.\//, "").replace(/\/$/, ""))
        : names.has(r);
      if (!ok) bad.push(`${rel}: ${r}`);
    }
  }
  return { total, bad, files: files.length };
}

export function runtimeCheck(wanted, listJson) {
  let list;
  try { list = JSON.parse(listJson); } catch { return { bad: ["(pnpm list: JSON غيرُ مقروء)"] }; }
  if (!Array.isArray(list) || list.length === 0) return { bad: ["(pnpm list: جردٌ فارغ)"] };
  const have = new Set(list.map((e) => e && e.name).filter(Boolean));
  return { bad: wanted.filter((w) => !have.has(w)) };
}

function selfTest() {
  let fails = 0;
  const expect = (cond, label) => {
    console.log(`  ${cond ? "✓" : "✗"} ${label}`);
    if (!cond) fails++;
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pnpm-filter-"));
  try {
    fs.mkdirSync(path.join(tmp, ".github/workflows"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "scripts/ci"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "services/a"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "services/a/package.json"), '{"name":"@t/a"}');
    const wf = path.join(tmp, ".github/workflows/ci.yml");
    const sh = path.join(tmp, "scripts/ci/legs.sh");
    fs.writeFileSync(wf, 'jobs:\n  x:\n    strategy:\n      matrix:\n        include:\n          - leg: a\n            pkg: "@t/a"\n    steps:\n      - run: pnpm --filter ${{ matrix.pkg }} test\n      - run: pnpm --filter ./services/a test\n');
    fs.writeFileSync(sh, 'LEGS=(\n  "a|@t/a"\n)\n');
    let r = staticCheck(tmp);
    expect(r.bad.length === 0 && r.total === 3, `control: موجودٌ يمرّ (${r.total} مراجع)`);
    fs.appendFileSync(wf, '          - leg: gone\n            pkg: "@t/gone"\n');
    r = staticCheck(tmp);
    expect(r.bad.some((b) => b.endsWith("@t/gone")), "ساقُ مصفوفةٍ لحزمةٍ زائلةٍ تُرفَض");
    fs.writeFileSync(wf, "steps:\n  - run: pnpm --filter @t/renamed exec playwright test\n");
    r = staticCheck(tmp);
    expect(r.bad.some((b) => b.endsWith("@t/renamed")), "`--filter` حرفيٌّ بلا حزمةٍ يُرفَض");
    fs.writeFileSync(wf, "steps:\n  - run: pnpm --filter ./services/b test\n");
    r = staticCheck(tmp);
    expect(r.bad.some((b) => b.endsWith("./services/b")), "`--filter ./مسار` بلا حزمةٍ يُرفَض");
    fs.writeFileSync(wf, "steps: []\n");
    fs.writeFileSync(sh, 'LEGS=(\n  "gone|@t/gone"\n)\n');
    r = staticCheck(tmp);
    expect(r.bad.some((b) => b.endsWith("@t/gone")), "ساقُ سكربتٍ مشترَكٍ لحزمةٍ زائلةٍ تُرفَض");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const list = JSON.stringify([{ name: "@t/a", path: "/x" }]);
  expect(runtimeCheck(["@t/a"], list).bad.length === 0, "runtime: الاسمُ في الجردِ يمرّ");
  expect(runtimeCheck(["@t/gone"], list).bad.length === 1, "runtime: اسمٌ ليس في الجردِ يُرفَض");
  expect(runtimeCheck(["@t/a"], "[]").bad.length === 1, "runtime: جردٌ فارغٌ يُرفَض لا يُقرأُ نجاحاً");
  expect(runtimeCheck(["@t/a"], "").bad.length === 1, "runtime: جردٌ غيرُ مقروءٍ يُرفَض");
  return fails;
}

const [mode, ...rest] = process.argv.slice(2);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
if (mode === "--self-test") {
  const f = selfTest();
  console.log(f ? `✗ الاختبارُ السالبُ: ${f} حالةً لم تُرفَض كما يجب` : "✓ الاختبارُ السالبُ نجح: المُرشِّحُ الذي لا يُطابِقُ يُرفَض.");
  process.exit(f ? 1 : 0);
} else if (mode === "--static") {
  const r = staticCheck(rest[0] ? path.resolve(rest[0]) : root);
  for (const b of r.bad) console.log(`  ✗ مُرشِّحٌ لا يُطابِقُ حزمةً: ${b}`);
  console.log(`  المراجعُ الحرفيّةُ المفحوصة: ${r.total} في ${r.files} ملفّاً · غيرُ المطابِقة: ${r.bad.length}`);
  if (r.total === 0) { console.log("✗ لا مراجعَ مفحوصة — لا يُقرأُ الفراغُ نجاحاً."); process.exit(1); }
  console.log(r.bad.length ? "✗ مُرشِّحاتُ pnpm: إخفاق." : "✓ كلُّ مُرشِّحاتِ pnpm الحرفيّةِ تُطابِقُ حزمةً.");
  process.exit(r.bad.length ? 1 : 0);
} else if (mode === "--runtime" && rest.length) {
  let out = "";
  try {
    out = execFileSync("pnpm", ["-r", "list", "--depth", "-1", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  } catch (e) {
    console.log(`✗ pnpm list أخفقَ (${e.status ?? e.message}) — لا يُقرأُ العُطلُ نجاحاً.`);
    process.exit(1);
  }
  const r = runtimeCheck(rest, out);
  for (const b of r.bad) console.log(`  ✗ المُرشِّحُ «${b}» لا يُطابِقُ حزمةً في جردِ pnpm — الساقُ كانت ستُخضِرُ ولم تُشغِّلْ شيئاً.`);
  if (!r.bad.length) console.log(`✓ المُرشِّحُ يُطابِق: ${rest.join(" ")}`);
  process.exit(r.bad.length ? 1 : 0);
} else {
  console.error("usage: assert-pnpm-filter.mjs --static [root] | --runtime <name>... | --self-test");
  process.exit(2);
}
