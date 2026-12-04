// Ownership gate — refuses to start a Market component whose ownership left Market.
//
// Governing: ADR-076 (docs/15-decisions/ADR-076-integration-through-wasla-core-ownership-freeze.md)
// and Move ADR 0339. Register: infra/ownership/component-ownership.json.
//
// Two ways in, one decision:
//   node --import ../../scripts/ownership/gate.mjs --import tsx src/http/server.ts   (preload)
//   node ../../scripts/ownership/gate.mjs && tsx watch src/http/server.ts            (CLI)
//
// The package is the one whose package.json is in the working directory (pnpm and
// the container entrypoint both cd into the package first). A frozen component
// exits 78 (EX_CONFIG) before any listener, pool or worker exists, so it can write
// nothing. A partially-frozen component starts, but not while an environment
// variable that would re-open its frozen part is set.
//
// There is deliberately no environment override: reactivation is a reviewed change
// of the register backed by an ADR, never a flag set on one host.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT_FROZEN = 78;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const REGISTER_PATH = join(ROOT, "infra", "ownership", "component-ownership.json");

export function loadRegister(path = REGISTER_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Pure decision, exported for tests: { allowed, reason }. */
export function decide(register, packageName, env) {
  const component = register.components.find((c) => c.package === packageName);
  if (!component) {
    return { allowed: false, reason: `${packageName} is not in the ownership register — every runnable package must be classified before it runs` };
  }
  if (component.status === "frozen") {
    return {
      allowed: false,
      reason: `${packageName} is frozen (owner: ${component.owner}). ${component.reason}. Replacement: ${component.replacement}. Reactivation: ${component.freeze?.reactivation ?? "ADR"}`,
    };
  }
  const refused = (register.env_refusals?.[packageName] ?? []).filter((name) => (env[name] ?? "") !== "");
  if (refused.length > 0) {
    return {
      allowed: false,
      reason: `${packageName} is partially frozen and ${refused.join(", ")} would re-open a frozen part (${(component.frozen_parts ?? []).map((p) => `${p.part} → ${p.owner}`).join("; ")}). Unset ${refused.join(", ")}.`,
    };
  }
  return { allowed: true, reason: `${packageName}: ${component.status}` };
}

function packageInCwd() {
  const manifest = join(process.cwd(), "package.json");
  if (!existsSync(manifest)) return null;
  return JSON.parse(readFileSync(manifest, "utf8")).name ?? null;
}

const name = packageInCwd();
const verdict = name ? decide(loadRegister(), name, process.env) : { allowed: false, reason: "no package.json in the working directory" };
if (!verdict.allowed) {
  console.error(JSON.stringify({ level: "fatal", component: "ownership-gate", package: name, message: verdict.reason }));
  process.exit(EXIT_FROZEN);
}
