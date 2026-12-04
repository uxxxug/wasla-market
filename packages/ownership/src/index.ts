/**
 * @wasla/ownership — typed view of packages/ownership/component-ownership.json.
 *
 * The register is the single answer to "who owns this Market component, and may it
 * run?" (ADR-076). The runtime decision lives in packages/ownership/gate.mjs (`@wasla/ownership/gate`) so that
 * a package's start command can apply it before any TypeScript loads; this module
 * only types and reads the same file for tests and tooling.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Owner = "market" | "core" | "move" | "under-review" | `${string}+${string}`;
export type Status = "active" | "partially-frozen" | "frozen" | "empty-placeholder";

export interface FrozenPart {
  readonly part: string;
  readonly owner: string;
  readonly state: string;
}

export interface Component {
  readonly id: string;
  readonly path: string;
  readonly package: string | null;
  readonly kind: "service" | "bot" | "app" | "placeholder";
  readonly classification: "A" | "B" | "C" | "D" | "E";
  readonly owner: Owner;
  readonly status: Status;
  readonly tables: readonly string[];
  readonly reason: string;
  readonly replacement: string;
  readonly freeze?: { readonly runtime: string; readonly writes: string; readonly reactivation: string };
  readonly frozen_parts?: readonly FrozenPart[];
  readonly active_parts?: readonly string[];
}

export interface Register {
  readonly version: number;
  readonly updated: string;
  readonly components: readonly Component[];
  readonly env_refusals: Readonly<Record<string, readonly string[]>>;
}

/** The register ships inside this package so every consumer's closure contains it. */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTER_PATH = join(PACKAGE_DIR, "component-ownership.json");

export function loadRegister(path: string = REGISTER_PATH): Register {
  return JSON.parse(readFileSync(path, "utf8")) as Register;
}
