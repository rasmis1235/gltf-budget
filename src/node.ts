import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { checkBudget, resolveBudget, type Budget, type BudgetResult } from "./budget.js";
import { inspect, type AssetStats } from "./inspect.js";

const ASSET_EXTENSIONS = new Set([".glb", ".gltf"]);

function toBytes(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Inspect a .glb or .gltf file on disk. External buffers and images are read relative to the file. */
export function inspectFile(path: string): AssetStats {
  const dir = dirname(resolve(path));
  const data = toBytes(readFileSync(path));
  return inspect(data, {
    resolveUri(uri) {
      let decoded = uri;
      try {
        decoded = decodeURIComponent(uri);
      } catch {
        // keep the raw URI
      }
      const full = resolve(dir, decoded);
      if (!existsSync(full)) return undefined;
      return toBytes(readFileSync(full));
    },
  });
}

/** Inspect a file and check it against a budget or preset. */
export function checkFile(path: string, budget: Budget | string): BudgetResult {
  const resolved = typeof budget === "string" ? resolveBudget(budget) : budget;
  return checkBudget(inspectFile(path), resolved);
}

/**
 * Expand files and directories into a list of .glb/.gltf paths. Files keep the order given;
 * directories are searched recursively in sorted order. Duplicates are dropped.
 */
export function findAssets(paths: string[]): string[] {
  const out = new Set<string>();
  const visit = (p: string, explicit: boolean) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const entry of readdirSync(p).sort()) {
        if (entry === "node_modules" || entry.startsWith(".")) continue;
        visit(join(p, entry), false);
      }
    } else if (explicit || ASSET_EXTENSIONS.has(extname(p).toLowerCase())) {
      out.add(p);
    }
  };
  for (const p of paths) visit(p, true);
  return [...out];
}

export interface BudgetConfig {
  preset?: string;
  budget?: Budget;
}

export const DEFAULT_CONFIG_FILE = "gltf-budget.config.json";

/** Read a JSON config file ({ "preset": "...", "budget": { ... } }). */
export function loadConfig(path: string): BudgetConfig {
  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path}: config must be a JSON object`);
  }
  const cfg = parsed as BudgetConfig;
  if (cfg.preset !== undefined && typeof cfg.preset !== "string") throw new Error(`${path}: "preset" must be a string`);
  if (cfg.budget !== undefined && (typeof cfg.budget !== "object" || cfg.budget === null)) {
    throw new Error(`${path}: "budget" must be an object`);
  }
  return cfg;
}

export * from "./index.js";
