import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkBudget, presets, resolveBudget, type Budget, type BudgetResult } from "./budget.js";
import { formatResult } from "./format.js";
import { DEFAULT_CONFIG_FILE, findAssets, inspectFile, loadConfig } from "./node.js";

export const VERSION = "0.1.0";

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  color: boolean;
}

/** Numeric budget fields and their CLI flags. */
const NUMERIC_FLAGS: [flag: string, key: keyof Budget][] = [
  ["max-triangles", "maxTriangles"],
  ["max-triangles-per-mesh", "maxTrianglesPerMesh"],
  ["max-vertices", "maxVertices"],
  ["max-draw-calls", "maxDrawCalls"],
  ["max-materials", "maxMaterials"],
  ["max-textures", "maxTextures"],
  ["max-texture-size", "maxTextureSize"],
  ["max-texture-memory", "maxTextureMemoryMB"],
  ["max-file-size", "maxFileSizeMB"],
  ["max-nodes", "maxNodes"],
  ["max-joints", "maxJointsPerSkin"],
  ["max-morph-targets", "maxMorphTargets"],
  ["max-animations", "maxAnimations"],
];

export const HELP = `gltf-budget ${VERSION}
Check glTF/GLB assets against performance budgets.

Usage:
  gltf-budget <file|dir>... [options]

Budget source (later wins): preset < config file < flags
  -p, --preset <name>          Start from a built-in preset (see --list-presets)
  -c, --config <file>          JSON config: { "preset": "...", "budget": { ... } }
                               (defaults to ./${DEFAULT_CONFIG_FILE} if present)

Limits:
  --max-triangles <n>          Triangles drawn by the default scene (instances counted)
  --max-triangles-per-mesh <n> Triangles in any single mesh
  --max-vertices <n>
  --max-draw-calls <n>         Estimated draw calls (primitives x mesh nodes)
  --max-materials <n>
  --max-textures <n>
  --max-texture-size <px>      Largest texture width/height
  --max-texture-memory <MiB>   Estimated GPU texture memory incl. mipmaps
  --max-file-size <MiB>
  --max-nodes <n>
  --max-joints <n>             Joints in any one skin
  --max-morph-targets <n>
  --max-animations <n>
  --require-pot                Textures must be power-of-two sized
  --disallow-extension <name>  Fail if the asset uses this extension (repeatable)

Output:
  --json                       Machine-readable output
  --verbose                    List every mesh and texture
  --no-color                   Disable ANSI colours (also honours NO_COLOR)
  --warn-only                  Report violations but exit 0
  --strict                     Treat measurement warnings (unreadable textures) as failures
  --list-presets               Show built-in presets and exit
  -h, --help                   Show this help
  -v, --version                Show version

Exit codes: 0 all assets within budget, 1 budget exceeded, 2 usage or read error.
`;

function listPresets(): string {
  const lines = ["Built-in presets (per-asset starting points; override any field):", ""];
  for (const [name, p] of Object.entries(presets)) {
    lines.push(`  ${name}`);
    lines.push(`    ${p.description}`);
    lines.push(`    ${JSON.stringify(p.budget)}`);
  }
  return lines.join("\n");
}

function parseNumber(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${flag} expects a non-negative number, got "${raw}"`);
  return value;
}

/** Run the CLI. Returns the process exit code. */
export function run(argv: string[], io: Io): number {
  const options = {
    preset: { type: "string", short: "p" },
    config: { type: "string", short: "c" },
    json: { type: "boolean" },
    verbose: { type: "boolean" },
    "no-color": { type: "boolean" },
    "warn-only": { type: "boolean" },
    strict: { type: "boolean" },
    "list-presets": { type: "boolean" },
    "require-pot": { type: "boolean" },
    "disallow-extension": { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
    ...Object.fromEntries(NUMERIC_FLAGS.map(([flag]) => [flag, { type: "string" }])),
  } as const;

  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: options as never, allowPositionals: true, strict: true });
  } catch (err) {
    io.stderr(`gltf-budget: ${(err as Error).message}\nRun "gltf-budget --help" for usage.\n`);
    return 2;
  }
  const values = parsed.values as Record<string, string | boolean | string[] | undefined>;
  const files = parsed.positionals;

  if (values.help) {
    io.stdout(HELP);
    return 0;
  }
  if (values.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (values["list-presets"]) {
    io.stdout(`${listPresets()}\n`);
    return 0;
  }
  if (files.length === 0) {
    io.stderr(`gltf-budget: no input files\nRun "gltf-budget --help" for usage.\n`);
    return 2;
  }

  // Build the budget: preset < config < flags.
  let budget: Budget;
  let label: string | undefined;
  try {
    let configPath = values.config as string | undefined;
    if (configPath === undefined && existsSync(resolve(io.cwd, DEFAULT_CONFIG_FILE))) configPath = DEFAULT_CONFIG_FILE;
    const config = configPath ? loadConfig(resolve(io.cwd, configPath)) : {};
    const presetName = (values.preset as string | undefined) ?? config.preset;
    const flags: Budget = {};
    for (const [flag, key] of NUMERIC_FLAGS) {
      const raw = values[flag];
      if (typeof raw === "string") (flags as Record<string, unknown>)[key] = parseNumber(flag, raw);
    }
    if (values["require-pot"]) flags.requirePowerOfTwoTextures = true;
    const disallow = values["disallow-extension"];
    if (Array.isArray(disallow)) flags.disallowExtensions = disallow;
    budget = resolveBudget(presetName, { ...(config.budget ?? {}), ...flags });
    label = presetName ? `preset: ${presetName}` : undefined;
  } catch (err) {
    io.stderr(`gltf-budget: ${(err as Error).message}\n`);
    return 2;
  }

  if (Object.keys(budget).length === 0) {
    io.stderr("gltf-budget: no budget given; showing stats only. Use --preset or --max-* flags to set limits.\n");
  }

  let assets: string[];
  try {
    assets = findAssets(files.map((f) => resolve(io.cwd, f)));
  } catch (err) {
    io.stderr(`gltf-budget: ${(err as Error).message}\n`);
    return 2;
  }
  if (assets.length === 0) {
    io.stderr("gltf-budget: no .glb or .gltf files found\n");
    return 2;
  }

  const strict = Boolean(values.strict);
  const results: { file: string; result?: BudgetResult; error?: string }[] = [];
  let anyFail = false;
  let anyError = false;
  for (const file of assets) {
    const display = file.startsWith(io.cwd) ? file.slice(io.cwd.length).replace(/^[\\/]/, "") || file : file;
    try {
      const result = checkBudget(inspectFile(file), budget);
      if (strict && result.warnings.length > 0) result.pass = false;
      if (!result.pass) anyFail = true;
      results.push({ file: display, result });
    } catch (err) {
      anyError = true;
      results.push({ file: display, error: (err as Error).message });
    }
  }

  if (values.json) {
    const out = results.map(({ file, result, error }) =>
      error
        ? { file, error }
        : {
            file,
            pass: result!.pass,
            violations: result!.violations,
            warnings: result!.warnings,
            stats: result!.stats,
          },
    );
    io.stdout(`${JSON.stringify({ budget, results: out }, null, 2)}\n`);
  } else {
    const color = io.color && !values["no-color"];
    const blocks = results.map(({ file, result, error }) =>
      error ? `ERROR ${file}\n  ${error}` : formatResult(file, result!, { color, verbose: Boolean(values.verbose), label }),
    );
    io.stdout(`${blocks.join("\n\n")}\n`);
    if (results.length > 1) {
      const failed = results.filter((r) => r.result && !r.result.pass).length;
      const errors = results.filter((r) => r.error).length;
      io.stdout(`\n${results.length} assets: ${results.length - failed - errors} passed, ${failed} failed${errors ? `, ${errors} unreadable` : ""}\n`);
    }
  }

  if (anyError) return 2;
  if (anyFail && !values["warn-only"]) return 1;
  return 0;
}
