import type { Budget, BudgetResult } from "./budget.js";

export interface FormatOptions {
  color?: boolean;
  /** Also list every mesh and texture. */
  verbose?: boolean;
  /** Label shown next to the file name, for example the preset name. */
  label?: string;
}

const MiB = 1024 * 1024;

function n(v: number): string {
  return v.toLocaleString("en-US");
}
function mb(bytes: number): string {
  return (bytes / MiB).toFixed(2);
}

/** Human-readable report for one asset. */
export function formatResult(file: string, result: BudgetResult, options: FormatOptions = {}): string {
  const c = options.color ?? false;
  const paint = (code: number, s: string) => (c ? `\x1b[${code}m${s}\x1b[0m` : s);
  const red = (s: string) => paint(31, s);
  const green = (s: string) => paint(32, s);
  const yellow = (s: string) => paint(33, s);
  const dim = (s: string) => paint(2, s);

  const { stats, budget } = result;
  const failed = new Set(result.violations.map((v) => v.rule));
  const lines: string[] = [];
  const status = result.pass ? green("PASS") : red("FAIL");
  lines.push(`${status} ${file}${options.label ? dim(`  (${options.label})`) : ""}`);

  const rows: [string, string, keyof Budget | undefined, string | undefined][] = [
    ["triangles", n(stats.triangles), "maxTriangles", budget.maxTriangles !== undefined ? n(budget.maxTriangles) : undefined],
    [
      "largest mesh tris",
      n(Math.max(0, ...stats.meshList.map((m) => m.triangles))),
      "maxTrianglesPerMesh",
      budget.maxTrianglesPerMesh !== undefined ? n(budget.maxTrianglesPerMesh) : undefined,
    ],
    ["vertices", n(stats.vertices), "maxVertices", budget.maxVertices !== undefined ? n(budget.maxVertices) : undefined],
    ["draw calls", n(stats.drawCalls), "maxDrawCalls", budget.maxDrawCalls !== undefined ? n(budget.maxDrawCalls) : undefined],
    ["materials", n(stats.materials), "maxMaterials", budget.maxMaterials !== undefined ? n(budget.maxMaterials) : undefined],
    ["textures", n(stats.textures), "maxTextures", budget.maxTextures !== undefined ? n(budget.maxTextures) : undefined],
    [
      "max texture size",
      stats.maxTextureSize ? `${stats.maxTextureSize}px` : "-",
      "maxTextureSize",
      budget.maxTextureSize !== undefined ? `${budget.maxTextureSize}px` : undefined,
    ],
    [
      "texture memory",
      `${mb(stats.textureGpuBytes)} MiB`,
      "maxTextureMemoryMB",
      budget.maxTextureMemoryMB !== undefined ? `${budget.maxTextureMemoryMB} MiB` : undefined,
    ],
    ["file size", `${mb(stats.fileBytes)} MiB`, "maxFileSizeMB", budget.maxFileSizeMB !== undefined ? `${budget.maxFileSizeMB} MiB` : undefined],
    ["nodes", n(stats.nodes), "maxNodes", budget.maxNodes !== undefined ? n(budget.maxNodes) : undefined],
    [
      "joints per skin",
      n(stats.maxJointsPerSkin),
      "maxJointsPerSkin",
      budget.maxJointsPerSkin !== undefined ? n(budget.maxJointsPerSkin) : undefined,
    ],
    ["animations", n(stats.animations), "maxAnimations", budget.maxAnimations !== undefined ? n(budget.maxAnimations) : undefined],
  ];

  for (const [label, actual, rule, limit] of rows) {
    const over = rule !== undefined && failed.has(rule);
    const mark = limit === undefined ? "    " : over ? red("OVER") : green("ok  ");
    const limitText = limit === undefined ? "" : dim(` / ${limit}`);
    lines.push(`  ${mark} ${label.padEnd(18)} ${actual}${limitText}`);
  }
  if (failed.has("requirePowerOfTwoTextures")) lines.push(`  ${red("OVER")} ${"power-of-two".padEnd(18)} required`);
  if (failed.has("disallowExtensions")) lines.push(`  ${red("OVER")} ${"extensions".padEnd(18)} disallowed extension used`);

  if (result.violations.length > 0) {
    lines.push("");
    for (const v of result.violations) lines.push(`  ${red("x")} ${v.message}`);
  }
  if (result.warnings.length > 0) {
    lines.push("");
    for (const w of result.warnings) lines.push(`  ${yellow("!")} ${w}`);
  }

  if (options.verbose) {
    if (stats.meshList.length > 0) {
      lines.push("", dim("  meshes:"));
      for (const m of stats.meshList) {
        lines.push(
          `    #${m.index} ${m.name ?? "(unnamed)"}: ${n(m.triangles)} tris, ${n(m.vertices)} verts, ${m.primitives} prims, x${m.instances}`,
        );
      }
    }
    if (stats.textureList.length > 0) {
      lines.push("", dim("  textures:"));
      for (const t of stats.textureList) {
        const size = t.width !== null ? `${t.width}x${t.height}` : "unknown size";
        lines.push(`    #${t.index} ${t.name ?? t.source}: ${size} ${t.format ?? t.mimeType ?? ""}`.trimEnd());
      }
    }
    if (stats.extensionsUsed.length > 0) lines.push("", dim(`  extensions: ${stats.extensionsUsed.join(", ")}`));
  }

  return lines.join("\n");
}
