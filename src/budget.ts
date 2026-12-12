import type { AssetStats } from "./inspect.js";

/** Limits for one asset. Every field is optional; unset fields are not checked. */
export interface Budget {
  /** Triangles drawn by the default scene, counting instances. */
  maxTriangles?: number;
  /** Triangles in any single mesh (one instance). Useful for engines with per-mesh import limits. */
  maxTrianglesPerMesh?: number;
  /** Vertices drawn by the default scene, counting instances. */
  maxVertices?: number;
  /** Estimated draw calls (primitives x mesh nodes). */
  maxDrawCalls?: number;
  maxMaterials?: number;
  /** Number of images. */
  maxTextures?: number;
  /** Largest allowed texture width or height, in pixels. */
  maxTextureSize?: number;
  /** Require every texture's width and height to be a power of two. */
  requirePowerOfTwoTextures?: boolean;
  /** Estimated total texture GPU memory with mipmaps, in MiB. */
  maxTextureMemoryMB?: number;
  /** Size of the .glb/.gltf file itself, in MiB. */
  maxFileSizeMB?: number;
  maxNodes?: number;
  maxJointsPerSkin?: number;
  maxMorphTargets?: number;
  maxAnimations?: number;
  /** Extensions that must not appear in `extensionsUsed` (for example ones a target engine cannot load). */
  disallowExtensions?: string[];
}

export type BudgetRule = keyof Budget;

export interface Violation {
  rule: BudgetRule;
  message: string;
  actual: number | string;
  limit: number | string | boolean;
  /** The mesh or texture the violation is about, when it is about one item. */
  subject?: string;
}

export interface BudgetResult {
  pass: boolean;
  violations: Violation[];
  /** Measurement gaps that may hide violations (copied from the stats). */
  warnings: string[];
  budget: Budget;
  stats: AssetStats;
}

export interface Preset {
  description: string;
  budget: Budget;
}

/**
 * Built-in per-asset starting points. These are opinionated defaults for a single
 * hero asset (character, vehicle, large prop), not official engine limits, except where noted.
 * Override any field with your own numbers.
 */
export const presets: Record<string, Preset> = {
  "web-mobile": {
    description: "Single asset for a mobile browser (three.js, Babylon.js, <model-viewer>)",
    budget: {
      maxTriangles: 100_000,
      maxDrawCalls: 30,
      maxMaterials: 8,
      maxTextureSize: 2048,
      maxTextureMemoryMB: 64,
      maxFileSizeMB: 5,
    },
  },
  "web-desktop": {
    description: "Single asset for a desktop browser",
    budget: {
      maxTriangles: 500_000,
      maxDrawCalls: 100,
      maxMaterials: 24,
      maxTextureSize: 4096,
      maxTextureMemoryMB: 256,
      maxFileSizeMB: 25,
    },
  },
  "mobile-game": {
    description: "Hero asset for a native mobile game (Unity, Godot, Unreal mobile)",
    budget: {
      maxTriangles: 50_000,
      maxDrawCalls: 10,
      maxMaterials: 4,
      maxTextureSize: 2048,
      requirePowerOfTwoTextures: true,
      maxTextureMemoryMB: 48,
      maxJointsPerSkin: 75,
    },
  },
  "vr-standalone": {
    description: "Hero asset for standalone VR headsets (mobile-class GPU, rendered twice)",
    budget: {
      maxTriangles: 75_000,
      maxDrawCalls: 15,
      maxMaterials: 4,
      maxTextureSize: 2048,
      requirePowerOfTwoTextures: true,
      maxTextureMemoryMB: 48,
    },
  },
  "pc-console": {
    description: "Hero asset for a PC or console game (Unity, Unreal, Godot)",
    budget: {
      maxTriangles: 300_000,
      maxDrawCalls: 50,
      maxMaterials: 16,
      maxTextureSize: 4096,
      requirePowerOfTwoTextures: true,
      maxTextureMemoryMB: 512,
    },
  },
  roblox: {
    description:
      "Roblox import: 20,000 triangles per mesh (larger meshes are decimated) and 1024px SurfaceAppearance/PBR maps, per the Roblox Creator docs (Dec 2026). Plain textures may go up to 4096px: override maxTextureSize if you don't use PBR.",
    budget: {
      maxTrianglesPerMesh: 20_000,
      maxTextureSize: 1024,
    },
  },
};

export class UnknownPresetError extends Error {
  constructor(name: string) {
    super(`Unknown preset "${name}". Available: ${Object.keys(presets).join(", ")}`);
    this.name = "UnknownPresetError";
  }
}

/** Combine a preset (optional) with overrides. Overrides win; `undefined` values are ignored. */
export function resolveBudget(preset?: string, overrides: Budget = {}): Budget {
  let base: Budget = {};
  if (preset !== undefined) {
    const p = presets[preset];
    if (!p) throw new UnknownPresetError(preset);
    base = { ...p.budget };
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (base as Record<string, unknown>)[key] = value;
  }
  return base;
}

const MiB = 1024 * 1024;

function fmt(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return n >= 1 ? n.toFixed(2) : String(Number(n.toPrecision(3)));
}

/** Check stats against a budget. */
export function checkBudget(stats: AssetStats, budget: Budget): BudgetResult {
  const violations: Violation[] = [];

  const max = (rule: BudgetRule, label: string, actual: number, limit: number | undefined, subject?: string) => {
    if (limit === undefined || actual <= limit) return;
    violations.push({
      rule,
      actual,
      limit,
      subject,
      message: `${subject ? `${subject}: ` : ""}${label} ${fmt(actual)} exceeds budget ${fmt(limit)}`,
    });
  };

  max("maxTriangles", "triangles", stats.triangles, budget.maxTriangles);
  if (budget.maxTrianglesPerMesh !== undefined) {
    for (const m of stats.meshList) {
      max("maxTrianglesPerMesh", "triangles", m.triangles, budget.maxTrianglesPerMesh, `mesh ${m.index}${m.name ? ` "${m.name}"` : ""}`);
    }
  }
  max("maxVertices", "vertices", stats.vertices, budget.maxVertices);
  max("maxDrawCalls", "draw calls", stats.drawCalls, budget.maxDrawCalls);
  max("maxMaterials", "materials", stats.materials, budget.maxMaterials);
  max("maxTextures", "textures", stats.textures, budget.maxTextures);
  max("maxNodes", "nodes", stats.nodes, budget.maxNodes);
  max("maxJointsPerSkin", "joints in one skin", stats.maxJointsPerSkin, budget.maxJointsPerSkin);
  max("maxMorphTargets", "morph targets on one primitive", stats.maxMorphTargets, budget.maxMorphTargets);
  max("maxAnimations", "animations", stats.animations, budget.maxAnimations);

  if (budget.maxFileSizeMB !== undefined) {
    max("maxFileSizeMB", "file size MiB", stats.fileBytes / MiB, budget.maxFileSizeMB);
  }
  if (budget.maxTextureMemoryMB !== undefined) {
    max("maxTextureMemoryMB", "estimated texture memory MiB", stats.textureGpuBytes / MiB, budget.maxTextureMemoryMB);
  }

  for (const t of stats.textureList) {
    if (t.width === null || t.height === null) continue;
    const subject = `texture ${t.index}${t.name ? ` "${t.name}"` : t.source !== "embedded" ? ` "${t.source}"` : ""}`;
    const largest = Math.max(t.width, t.height);
    if (budget.maxTextureSize !== undefined && largest > budget.maxTextureSize) {
      violations.push({
        rule: "maxTextureSize",
        actual: `${t.width}x${t.height}`,
        limit: budget.maxTextureSize,
        subject,
        message: `${subject}: ${t.width}x${t.height} exceeds max texture size ${budget.maxTextureSize}`,
      });
    }
    if (budget.requirePowerOfTwoTextures && t.powerOfTwo === false) {
      violations.push({
        rule: "requirePowerOfTwoTextures",
        actual: `${t.width}x${t.height}`,
        limit: true,
        subject,
        message: `${subject}: ${t.width}x${t.height} is not a power of two`,
      });
    }
  }

  if (budget.disallowExtensions && budget.disallowExtensions.length > 0) {
    const banned = new Set(budget.disallowExtensions);
    for (const ext of stats.extensionsUsed) {
      if (banned.has(ext)) {
        violations.push({
          rule: "disallowExtensions",
          actual: ext,
          limit: budget.disallowExtensions.join(", "),
          message: `extension ${ext} is not allowed`,
        });
      }
    }
  }

  return { pass: violations.length === 0, violations, warnings: [...stats.warnings], budget, stats };
}
