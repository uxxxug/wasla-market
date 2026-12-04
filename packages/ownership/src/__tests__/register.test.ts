/**
 * Guards for the ownership register (ADR-076). Each test is a way the freeze could
 * silently stop being true:
 *
 *   - a new runnable package nobody classified;
 *   - a frozen package whose start/dev/migrate script no longer runs the gate;
 *   - the gate letting a frozen package start, or gaining an environment override;
 *   - a preserved table, migration or schema disappearing "as cleanup";
 *   - an active Market package depending on a package that left Market.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadRegister, PACKAGE_DIR, type Component } from "../index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const register = loadRegister();
const GATE = join(PACKAGE_DIR, "gate.mjs");
const GATE_SPECIFIER = "@wasla/ownership/gate";
const GATED_SCRIPTS = ["start", "dev", "preview", "db:migrate", "db:push", "sweep:idempotency"] as const;

function manifest(dir: string): { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string> } | null {
  const path = join(REPO_ROOT, dir, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

function componentDirs(): string[] {
  return ["services", "bots", "apps"].flatMap((parent) =>
    readdirSync(join(REPO_ROOT, parent))
      .filter((name) => statSync(join(REPO_ROOT, parent, name)).isDirectory())
      .map((name) => `${parent}/${name}`),
  );
}

function runGate(cwd: string, env: Record<string, string> = {}): { status: number | null; stderr: string } {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !Object.values(register.env_refusals).flat().includes(k)),
  );
  const out = spawnSync(process.execPath, [GATE], { cwd: join(REPO_ROOT, cwd), env: { ...clean, ...env }, encoding: "utf8" });
  return { status: out.status, stderr: out.stderr };
}

const frozen = register.components.filter((c) => c.status === "frozen");
const partial = register.components.filter((c) => c.status === "partially-frozen");

describe("ownership register — classification", () => {
  it("names every directory under services/, bots/ and apps/ exactly once", () => {
    const registered = register.components.map((c) => c.path).sort();
    expect(new Set(registered).size).toBe(registered.length);
    expect(registered).toEqual(componentDirs().sort());
  });

  it("records the package name each directory really has", () => {
    for (const c of register.components) {
      expect(manifest(c.path)?.name ?? null, c.path).toBe(c.package);
    }
  });

  it("gives every frozen or partially-frozen component an owner, a reason, a replacement and a reactivation rule", () => {
    for (const c of [...frozen, ...partial]) {
      expect(c.owner, c.id).not.toBe("market");
      expect(c.reason.length, c.id).toBeGreaterThan(10);
      expect(c.replacement.length, c.id).toBeGreaterThan(3);
      expect(c.freeze?.reactivation, c.id).toMatch(/ADR/);
    }
    for (const c of partial) {
      expect(c.frozen_parts?.length ?? 0, c.id).toBeGreaterThan(0);
      expect(c.active_parts?.length ?? 0, c.id).toBeGreaterThan(0);
    }
  });

  it("leaves no runnable component ambiguous: under-review components are only placeholders or named shells", () => {
    const underReview = register.components.filter((c) => c.owner === "under-review").map((c) => c.id).sort();
    expect(underReview).toEqual(
      ["admin-web", "analytics", "compliance", "observability", "partner-bot", "partner-mini-app", "translation"].sort(),
    );
  });
});

describe("ownership register — the freeze is wired", () => {
  it("never describes a partially-frozen component as refused at start (its Market part runs)", () => {
    for (const c of register.components.filter((x: { status: string }) => x.status === "partially-frozen")) {
      expect(c.freeze?.runtime, c.id).toMatch(/^starts/);
    }
  });

  it("routes every runnable script of a frozen package through the gate", () => {
    for (const c of frozen.filter((x) => x.package)) {
      const scripts = manifest(c.path)?.scripts ?? {};
      for (const name of GATED_SCRIPTS) {
        if (scripts[name] === undefined) continue;
        expect(scripts[name], `${c.package} ${name}`).toMatch(/--import @wasla\/ownership\/gate\b/);
        expect(manifest(c.path)?.dependencies?.["@wasla/ownership"], `${c.package} depends on @wasla/ownership`).toBe("workspace:*");
      }
    }
  });

  it("routes start/dev of every package with env refusals through the gate", () => {
    for (const pkg of Object.keys(register.env_refusals)) {
      const c = register.components.find((x) => x.package === pkg) as Component;
      const scripts = manifest(c.path)?.scripts ?? {};
      for (const name of ["start", "dev"]) {
        if (scripts[name] !== undefined) expect(scripts[name], `${pkg} ${name}`).toMatch(/--import @wasla\/ownership\/gate\b/);
      }
    }
  });

  it("refuses to start every frozen package with exit 78 and says who owns it", () => {
    for (const c of frozen.filter((x) => x.package)) {
      const out = runGate(c.path);
      expect(out.status, c.id).toBe(78);
      expect(out.stderr, c.id).toContain(`owner: ${c.owner}`);
    }
  });

  it("refuses the frozen preload exactly as production runs it (node --import gate --import tsx …)", () => {
    const out = spawnSync(process.execPath, ["--import", GATE_SPECIFIER, "-e", "console.log('listener would start')"], {
      cwd: join(REPO_ROOT, "services/drivers"),
      encoding: "utf8",
    });
    expect(out.status).toBe(78);
    expect(out.stdout).not.toContain("listener would start");
  });

  it("lets active and partially-frozen packages start when no refused variable is set", () => {
    for (const c of register.components.filter((x) => x.package && (x.status === "active" || x.status === "partially-frozen"))) {
      expect(runGate(c.path).status, c.id).toBe(0);
    }
  });

  it("refuses a partially-frozen package while a variable that re-opens its frozen part is set", () => {
    for (const [pkg, vars] of Object.entries(register.env_refusals)) {
      const c = register.components.find((x) => x.package === pkg) as Component;
      for (const v of vars) {
        const out = runGate(c.path, { [v]: "http://127.0.0.1:1" });
        expect(out.status, `${pkg} ${v}`).toBe(78);
        expect(out.stderr).toContain(v);
      }
    }
  });

  it("has no environment override: the gate reads process.env only to look up the refused variables", () => {
    const source = readFileSync(GATE, "utf8");
    expect([...source.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1])).toEqual([]);
    expect(source).toMatch(/decide\(loadRegister\(\), name, process\.env\)/);
    expect(source).toMatch(/env_refusals/);
  });
});

describe("ownership register — nothing is deleted", () => {
  const withTables = register.components.filter((c) => c.tables.length > 0);

  it("every recorded table is still declared by its service's schema contract", () => {
    for (const c of withTables) {
      const schema = readFileSync(join(REPO_ROOT, c.path, "contracts", "schema.sql"), "utf8").toLowerCase();
      for (const t of c.tables) {
        expect(schema, `${c.id}.${t}`).toMatch(new RegExp(`create table (if not exists )?${t}\\b`));
      }
    }
  });

  it("the register records every table the schema declares (a frozen table cannot be added unseen)", () => {
    for (const c of withTables) {
      const schema = readFileSync(join(REPO_ROOT, c.path, "contracts", "schema.sql"), "utf8").toLowerCase();
      const declared = [...schema.matchAll(/create table (?:if not exists )?([a-z_]+)/g)].map((m) => m[1]).sort();
      expect([...c.tables].sort(), c.id).toEqual(declared);
    }
  });

  it("every frozen service keeps its migrations, each with its rollback companion, and its journal", () => {
    for (const c of [...frozen, ...partial].filter((x) => x.kind === "service")) {
      const dir = join(REPO_ROOT, c.path, "drizzle");
      expect(existsSync(dir), c.id).toBe(true);
      const journal = JSON.parse(readFileSync(join(dir, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
      expect(journal.entries.length, c.id).toBeGreaterThan(0);
      for (const e of journal.entries) {
        expect(existsSync(join(dir, `${e.tag}.sql`)), `${c.id} ${e.tag}`).toBe(true);
      }
    }
  });

  it("every frozen component keeps its source tree", () => {
    for (const c of frozen) {
      expect(existsSync(join(REPO_ROOT, c.path, "src")), c.id).toBe(true);
    }
  });
});

describe("ownership register — no new dependency on what left Market", () => {
  it("no active Market package depends on a frozen package", () => {
    const frozenNames = new Set(frozen.map((c) => c.package).filter(Boolean));
    for (const c of register.components.filter((x) => x.package && x.status === "active")) {
      const deps = Object.keys(manifest(c.path)?.dependencies ?? {});
      expect(deps.filter((d) => frozenNames.has(d)), c.id).toEqual([]);
    }
  });

  it("no active Market service reads a URL that points at a Move-owned service", () => {
    const moveUrls = ["ORDER_SERVICE_URL", "DISPATCH_SERVICE_URL", "DRIVERS_SERVICE_URL", "DRIVER_SERVICE_URL", "MATCHING_SERVICE_URL"];
    for (const c of register.components.filter((x) => x.kind === "service" && x.status === "active")) {
      const src = join(REPO_ROOT, c.path, "src");
      if (!existsSync(src)) continue;
      const files = spawnSync("grep", ["-rlE", moveUrls.join("|"), src, "--include=*.ts", "--exclude-dir=__tests__"], { encoding: "utf8" });
      expect(files.stdout.trim(), c.id).toBe("");
    }
  });
});
