// M6-18B · CLM-0720 — synthetic data for the ISOLATED backup/restore proof.
//
// Usage: node scripts/ops/dr-drill/seed-synthetic.mjs <report.json>
// Env:   SEED_DB_URL     the DISPOSABLE source database (refused unless it is 127.0.0.1/localhost)
//        SEED_BASE_ROWS  base row count per table (default 2000; hot tables get a multiplier)
//
// What it does: reads the catalog of schema `public` (after the real Market migrations ran),
// orders tables by foreign key, and inserts deterministic synthetic rows that satisfy every
// NOT NULL, FOREIGN KEY, UNIQUE and the CHECK patterns used by the Market schemas (value lists,
// regexes, length and numeric bounds). Values are synthetic only — no production data, no PII.
//
// Triggers are bypassed while seeding (session_replication_role=replica) because several
// triggers model state machines that synthetic rows cannot walk. That does NOT weaken the proof:
// pg_dump re-creates triggers and FOREIGN KEY constraints AFTER the data on restore, so a
// restore with an invalid parent reference would fail — and every FK value here is drawn from
// rows that exist in the parent table.
//
// A table the generator cannot satisfy is reported (never hidden) in the report's `skipped`.
// Nothing here ever connects to a remote host.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("services/delivery/package.json"));
const pg = require("pg");

const url = process.env.SEED_DB_URL;
const [reportFile] = process.argv.slice(2);
if (!url || !reportFile) {
  console.error("usage: SEED_DB_URL=postgresql://…@127.0.0.1:…/db seed-synthetic.mjs <report.json>");
  process.exit(2);
}
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  console.error(`seed-synthetic: refusing non-local host (${host}) — this tool seeds disposable databases only`);
  process.exit(2);
}
const BASE = Number.parseInt(process.env.SEED_BASE_ROWS || "2000", 10);

// Hot-table multipliers: commercial order lines, transitions, outboxes and inventory movements
// dominate a marketplace database; reference tables stay small.
const MULTIPLIERS = [
  [/checkpoint/, 0.005],
  [/order_items$/, 60],
  [/(transitions|adjustments|_outbox|consumed_events|_inbox|observations|_events)$/, 40],
  [/^(products|product_inventory|search_product_index|search_marketplace_product_state)$/, 25],
  [/(store_orders|customer_order_requests|delivery_tasks|reservations|_stops)$/, 20],
  [/(reviews|idempotency|idempotency_keys|saved_places)$/, 10],
];
const targetRows = (t) => {
  for (const [re, m] of MULTIPLIERS) if (re.test(t)) return Math.max(1, Math.round(BASE * m));
  return BASE;
};

const client = new pg.Client({ connectionString: url });
await client.connect();
const q = async (sql, params) => (await client.query(sql, params)).rows;
await client.query("SET session_replication_role = replica");

// ---------- catalog ----------
const tables = (
  await q(`SELECT c.oid, c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' ORDER BY 2`)
).map((r) => ({ oid: r.oid, name: r.relname }));
const byOid = new Map(tables.map((t) => [t.oid, t]));
const cols = await q(`
  SELECT a.attrelid, a.attnum, a.attname, a.attnotnull, a.atthasdef, a.attgenerated, a.attidentity,
         format_type(a.atttypid, a.atttypmod) AS fmt, t.typtype, t.typname, t.typcategory,
         CASE WHEN t.typtype='e' THEN (SELECT array_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid=t.oid) END AS labels
  FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid JOIN pg_class c ON c.oid=a.attrelid
  WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
  ORDER BY a.attrelid, a.attnum`);
const cons = await q(`
  SELECT conrelid, contype, conkey, confrelid, confkey, pg_get_constraintdef(oid) AS def
  FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype IN ('c','f','u','p')`);
for (const t of tables) {
  t.cols = cols.filter((c) => c.attrelid === t.oid);
  t.fks = cons.filter((c) => c.conrelid === t.oid && c.contype === "f");
  t.uniques = cons.filter((c) => c.conrelid === t.oid && (c.contype === "u" || c.contype === "p"));
  t.checks = cons.filter((c) => c.conrelid === t.oid && c.contype === "c").map((c) => c.def);
}

// ---------- FK order (self references and cycles broken through nullable FKs) ----------
const order = [];
const done = new Set();
const visiting = new Set();
function visit(t) {
  if (done.has(t.oid) || visiting.has(t.oid)) return;
  visiting.add(t.oid);
  for (const fk of t.fks) if (fk.confrelid !== t.oid) visit(byOid.get(fk.confrelid));
  visiting.delete(t.oid);
  done.add(t.oid);
  order.push(t);
}
tables.forEach(visit);

// ---------- regex sampler (covers the anchored patterns used by the Market schemas) ----------
function expandClass(body) {
  const out = [];
  for (let i = 0; i < body.length; i++) {
    let ch = body[i];
    if (ch === "\\") { ch = body[++i]; out.push(ch); continue; }
    if (body[i + 1] === "-" && i + 2 < body.length) {
      const a = ch.charCodeAt(0), b = body.charCodeAt(i + 2);
      for (let k = a; k <= b; k++) out.push(String.fromCharCode(k));
      i += 2;
    } else out.push(ch);
  }
  // alphanumerics first so a leading class never yields punctuation
  return [...new Set(out)].sort((x, y) => (/[A-Za-z0-9]/.test(y) ? 1 : 0) - (/[A-Za-z0-9]/.test(x) ? 1 : 0));
}
function sampleRegex(re, g) {
  let s = re.replace(/^\^/, "").replace(/\$$/, "");
  let out = "";
  let n = g;
  let i = 0;
  while (i < s.length) {
    let atom;
    if (s[i] === "(") {
      const j = s.indexOf(")", i);
      const alts = s.slice(i + 1, j).split("|");
      atom = { lit: alts[g % alts.length] };
      i = j + 1;
    } else if (s[i] === "[") {
      const j = s.indexOf("]", i + 1);
      atom = { set: expandClass(s.slice(i + 1, j)) };
      i = j + 1;
    } else if (s[i] === "\\") {
      const c = s[i + 1];
      atom = c === "d" ? { set: "0123456789".split("") } : { lit: c };
      i += 2;
    } else {
      atom = { lit: s[i] };
      i += 1;
    }
    let min = 1, max = 1;
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(s.slice(i));
    if (m) { min = +m[1]; max = m[2] === undefined ? min : m[2] === "" ? min + 12 : +m[2]; i += m[0].length; }
    else if (s[i] === "+") { min = 1; max = 12; i++; }
    else if (s[i] === "*") { min = 0; max = 12; i++; }
    else if (s[i] === "?") { min = 0; max = 1; i++; }
    if (atom.lit !== undefined) { out += atom.lit.repeat(Math.max(min, 1)); continue; }
    // fill with base-|set| digits of the row number (unique per row), padded to `min`
    const base = atom.set.length;
    let digits = "";
    let v = n;
    do { digits = atom.set[v % base] + digits; v = Math.floor(v / base); } while (v > 0 && digits.length < max);
    n = v; // remaining entropy goes to the next variable atom
    while (digits.length < min) digits = atom.set[0] + digits;
    out += digits.slice(-max);
  }
  return out;
}

// ---------- per-column rules from CHECK constraints ----------
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function rulesFor(t, col) {
  const r = { col };
  const c = esc(col);
  for (const def of t.checks) {
    if (!new RegExp(`\\b${c}\\b`).test(def)) continue;
    let m = new RegExp(`\\(?${c} = ANY \\(+ARRAY\\[([^\\]]*)\\]`).exec(def);
    if (m) {
      const quoted = [...m[1].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replaceAll("''", "'"));
      r.list = quoted.length ? quoted : m[1].split(",").map((x) => Number(x.trim()));
    }
    m = new RegExp(`\\(${c} = '((?:[^']|'')*)'::`).exec(def);
    if (m) r.list = [m[1]];
    m = new RegExp(`\\(${c} ~ '((?:[^']|'')*)'::`).exec(def);
    if (m) r.regex = m[1].replaceAll("''", "'");
    for (const [, op, v] of def.matchAll(new RegExp(`\\(char_length\\(${c}\\) (>=|<=|=|>|<) (\\d+)\\)`, "g"))) {
      const n = +v;
      if (op === ">=") r.minLen = n; if (op === ">") r.minLen = n + 1;
      if (op === "<=") r.maxLen = n; if (op === "<") r.maxLen = n - 1;
      if (op === "=") { r.minLen = n; r.maxLen = n; }
    }
    for (const [, op, v] of def.matchAll(new RegExp(`\\(${c} (>=|<=|>|<) \\(?'?(-?[\\d.]+)'?(?:::\\w+)?\\)?(?:::numeric)?\\)`, "g"))) {
      const n = Number(v);
      if (op === ">=") r.min = n; if (op === ">") r.min = n + 1;
      if (op === "<=") r.max = n; if (op === "<") r.max = n - 1;
    }
    if (new RegExp(`jsonb_typeof\\(${c}\\) = 'array'`).test(def)) r.jsonArray = true;
    m = new RegExp(`\\(${c} <> (\\w+)\\)`).exec(def);
    if (m) r.differs = m[1];
  }
  return r;
}

const uuidOf = (s) => {
  const h = createHash("md5").update(s).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const AR = ["متجر", "منتج", "طلب", "توصيل", "عميل", "وصلة", "سوق", "حي"];
const base = Date.UTC(2026, 0, 1);

function value(t, col, r, g, ci) {
  const k = g + ci; // per-column offset so sibling list columns rarely coincide
  if (r.list) return r.list[(r.differs ? k + 1 : k) % r.list.length];
  if (col.labels) return col.labels[k % col.labels.length];
  if (r.regex) {
    const v = sampleRegex(r.regex, g);
    return v;
  }
  const f = col.fmt;
  if (f === "uuid") return uuidOf(`${t.name}.${col.attname}.${g}`);
  if (f === "uuid[]") return [uuidOf(`${t.name}.${col.attname}.${g}.a`)];
  if (f === "boolean") return g % 2 === 0;
  if (f === "smallint" || f === "integer" || f === "bigint") {
    const lo = r.min ?? (f === "smallint" ? 0 : 1);
    const hi = r.max ?? (f === "smallint" ? 32000 : lo + 2_000_000_000);
    return lo + (g % (hi - lo + 1));
  }
  const nm = /^numeric\((\d+),(\d+)\)$/.exec(f);
  if (nm || f === "numeric") {
    const p = nm ? +nm[1] : 12, s = nm ? +nm[2] : 2;
    const lo = r.min ?? 0;
    const hi = r.max ?? 10 ** (p - s) - 1;
    const span = Math.max(1, Math.floor((hi - lo) * 10 ** s));
    return (lo + (g * 7919 % span) / 10 ** s).toFixed(s);
  }
  if (f === "timestamp with time zone") return new Date(base + g * 60_000).toISOString();
  if (f === "date") return new Date(base + (g % 3650) * 86_400_000).toISOString().slice(0, 10);
  if (f === "jsonb") {
    if (r.jsonArray) return JSON.stringify([{ n: g }]);
    return JSON.stringify({ synthetic: true, n: g, table: t.name, note: `CLM-0720 isolated proof row ${g}`, tags: ["a", "b"], amount_minor: g * 100 });
  }
  if (f === "text[]") return [`tag-${g % 50}`, `tag-${g}`];
  // text / varchar
  const minL = r.minLen ?? 1;
  const maxL = Math.min(r.maxLen ?? 120, (/\((\d+)\)/.exec(f) || [0, 120])[1] * 1);
  let s = /_ar$|name_ar|title_ar/.test(col.attname) ? `${AR[g % AR.length]} ${g}` : `${col.attname}-${g}`;
  if (s.length > maxL) s = `${g}`.slice(-maxL);
  if (s.length > maxL) s = s.slice(-maxL);
  while (s.length < minL) s = `x${s}`;
  return s;
}

// Per-table overrides for the Market commerce tables whose CHECKs tie several columns together
// (order totals, price mode, status coherence). Measured against the schemas on main; a schema
// change that breaks one shows up as a `skipped` table in the report, never as a silent pass.
const ts = (g) => new Date(base + g * 60_000).toISOString();
const itemsTotal = (g) => 1000 + ((g * 37) % 90000);
const fee = (g) => 500 + (g % 5) * 100;
const OVERRIDES = {
  store_categories: { depth: () => 1 },
  store_orders: {
    items_total_minor_units: itemsTotal,
    delivery_fee_minor_units: fee,
    total_minor_units: (g) => itemsTotal(g) + fee(g),
    placed_at: ts,
  },
  customer_order_requests: { price_mode: () => "negotiable", status: () => "submitted", submitted_at: ts },
  delivery_tasks: { state: (g) => ["eligible", "dispatch_requested", "driver_assigned", "in_transit"][g % 4] },
  product_reviews: { actor_type: () => "system", decision: () => "approved" },
  delivery_idempotency_keys: { expires_at: (g) => new Date(Date.now() + 86_400_000 + g * 1000).toISOString() },
  store_reviews: { actor_type: () => "system", decision: () => "approved" },
  store_order_items: {
    quantity: (g) => 1 + (g % 5),
    unit_price_minor_units: (g) => 100 + ((g * 13) % 5000),
    line_total_minor_units: (g) => (1 + (g % 5)) * (100 + ((g * 13) % 5000)),
  },
  delivery_inventory_conflicts: {
    quantity_delta: (g) => -1 - (g % 5),
    affected_order_count: () => 1,
    affected_order_public_ids: (g) => [`WS-${String(g).padStart(10, "0")}`],
  },
};

// ---------- seed ----------
const keys = new Map(); // oid -> { attnum -> values[] } for FK parents
async function loadKeys(t) {
  const need = new Set();
  for (const ch of tables) for (const fk of ch.fks) if (fk.confrelid === t.oid) fk.confkey.forEach((a) => need.add(a));
  if (!need.size) return;
  const names = [...need].map((a) => t.cols.find((c) => c.attnum === a).attname);
  const rows = await q(`SELECT ${names.map((n) => `"${n}"::text AS "${n}"`).join(",")} FROM public."${t.name}" ORDER BY ctid`);
  keys.set(t.oid, { names, rows });
}

const report = { base_rows: BASE, tables: {}, skipped: {} };
for (const t of order) {
  let n = targetRows(t.name);
  const fkCols = new Map(); // attnum -> { fk, idx }
  const oneToOne = [];
  let unsatisfiable = null;
  for (const fk of t.fks) {
    const parent = byOid.get(fk.confrelid);
    const pk = keys.get(fk.confrelid);
    const nullable = fk.conkey.every((a) => !t.cols.find((c) => c.attnum === a).attnotnull);
    if (fk.confrelid === t.oid || !pk || pk.rows.length === 0) {
      if (nullable) { fk.conkey.forEach((a) => fkCols.set(a, { nullFk: true })); continue; }
      unsatisfiable = `required FK to ${parent.name} has no parent rows`;
      break;
    }
    const covered = t.uniques.some((u) => u.conkey.every((a) => fk.conkey.includes(a)));
    if (covered) { oneToOne.push(fk); n = Math.min(n, pk.rows.length); }
    fk.conkey.forEach((a, i) => fkCols.set(a, { fk, pk, parentName: pk.names.indexOf(parent.cols.find((c) => c.attnum === fk.confkey[i]).attname) }));
  }
  if (unsatisfiable) { report.skipped[t.name] = unsatisfiable; report.tables[t.name] = 0; continue; }

  // Nullable columns stay NULL unless an override fills them: most cross-column CHECKs in the
  // Market schemas are "both NULL or both set" pairs that an all-NULL row satisfies.
  const ov = OVERRIDES[t.name] || {};
  const fill = t.cols.filter(
    (c) => !c.attgenerated && !c.attidentity && (c.attname in ov || (c.attnotnull && (fkCols.has(c.attnum) || !c.atthasdef))),
  );
  const rules = new Map(fill.map((c) => [c.attnum, rulesFor(t, c.attname)]));
  const fkIndex = (fk, g, i) => (oneToOne.includes(fk) ? g : (g * (2 * i + 1) * 7 + i) % keys.get(fk.confrelid).rows.length);
  const row = (g) =>
    fill.map((c, ci) => {
      if (c.attname in ov) return ov[c.attname](g);
      const f = fkCols.get(c.attnum);
      if (f?.nullFk) return null;
      if (f) {
        const pr = f.pk.rows[fkIndex(f.fk, g, t.fks.indexOf(f.fk))];
        return pr[f.pk.names[f.parentName]];
      }
      return value(t, c, rules.get(c.attnum), g, ci);
    });

  const colList = fill.map((c) => `"${c.attname}"`).join(",");
  const batch = Math.max(1, Math.min(1000, Math.floor(30000 / Math.max(1, fill.length))));
  let inserted = 0;
  let error = null;
  for (let start = 0; start < n && !error; start += batch) {
    const end = Math.min(n, start + batch);
    const params = [];
    const tuples = [];
    for (let g = start; g < end; g++) {
      const vals = row(g);
      tuples.push(`(${vals.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`);
    }
    const sql = fill.length
      ? `INSERT INTO public."${t.name}" (${colList}) VALUES ${tuples.join(",")}`
      : `INSERT INTO public."${t.name}" SELECT FROM generate_series(1, ${end - start})`;
    try {
      await client.query(sql, params);
      inserted += end - start;
    } catch (e) {
      error = `${e.code || ""} ${String(e.message).slice(0, 180)}`;
    }
  }
  report.tables[t.name] = inserted;
  if (error && inserted === 0) report.skipped[t.name] = error;
  else if (error) report.tables[`${t.name}__stopped_early`] = error;
  await loadKeys(t);
}
await client.query("SET session_replication_role = origin");
await client.query("ANALYZE");
const size = (await q("SELECT pg_database_size(current_database())::bigint AS b"))[0].b;
await client.end();

const counts = Object.entries(report.tables).filter(([k]) => !k.endsWith("__stopped_early"));
report.public_tables = tables.length;
report.seeded_tables = counts.filter(([, v]) => v > 0).length;
report.rows_total = counts.reduce((s, [, v]) => s + v, 0);
report.database_size_bytes = Number(size);
writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `seed-synthetic: ${report.seeded_tables}/${report.public_tables} tables seeded · ${report.rows_total} rows · ` +
    `${(report.database_size_bytes / 1048576).toFixed(1)} MiB · skipped=${Object.keys(report.skipped).length}`,
);
for (const [k, v] of Object.entries(report.skipped)) console.log(`  skipped ${k}: ${v}`);
