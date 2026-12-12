import { describe, expect, it } from "vitest";
import { checkBudget, presets, resolveBudget, UnknownPresetError } from "../src/budget.js";
import { formatResult } from "../src/format.js";
import { inspect } from "../src/inspect.js";
import { makeGlb, makePng, pack, simpleAsset } from "./helpers.js";

function assetWithTexture(w: number, h: number) {
  const png = makePng(w, h);
  const { data } = pack([png]);
  const json = {
    ...simpleAsset({ tris: 30_000, verts: 20_000, nodes: 2, materials: 3 }),
    buffers: [{ byteLength: data.length }],
    bufferViews: [{ buffer: 0, byteLength: png.length }],
    images: [{ name: "diffuse", bufferView: 0 }],
  };
  return inspect(makeGlb(json, data));
}

describe("checkBudget", () => {
  const stats = assetWithTexture(3000, 2048);

  it("passes when every limit is met", () => {
    const r = checkBudget(stats, { maxTriangles: 60_000, maxDrawCalls: 2, maxMaterials: 3, maxTextureSize: 4096 });
    expect(r.pass).toBe(true);
    expect(r.violations).toEqual([]);
  });

  it("passes an empty budget", () => {
    expect(checkBudget(stats, {}).pass).toBe(true);
  });

  it("reports each exceeded limit", () => {
    const r = checkBudget(stats, {
      maxTriangles: 59_999,
      maxTrianglesPerMesh: 20_000,
      maxVertices: 1000,
      maxDrawCalls: 1,
      maxMaterials: 2,
      maxTextures: 0,
      maxTextureSize: 2048,
      requirePowerOfTwoTextures: true,
      maxTextureMemoryMB: 1,
      maxFileSizeMB: 0.000001,
      maxNodes: 1,
    });
    expect(r.pass).toBe(false);
    const rules = r.violations.map((v) => v.rule).sort();
    expect(rules).toEqual(
      [
        "maxDrawCalls",
        "maxFileSizeMB",
        "maxMaterials",
        "maxNodes",
        "maxTextureMemoryMB",
        "maxTextureSize",
        "maxTextures",
        "maxTriangles",
        "maxTrianglesPerMesh",
        "maxVertices",
        "requirePowerOfTwoTextures",
      ].sort(),
    );
    const tex = r.violations.find((v) => v.rule === "maxTextureSize")!;
    expect(tex.subject).toBe('texture 0 "diffuse"');
    expect(tex.actual).toBe("3000x2048");
    const perMesh = r.violations.find((v) => v.rule === "maxTrianglesPerMesh")!;
    expect(perMesh.message).toBe('mesh 0 "body": triangles 30,000 exceeds budget 20,000');
  });

  it("limits are inclusive", () => {
    expect(checkBudget(stats, { maxTriangles: 60_000, maxTrianglesPerMesh: 30_000 }).pass).toBe(true);
  });

  it("checks joints, morph targets, animations and disallowed extensions", () => {
    const json = simpleAsset({ tris: 1 });
    json.skins = [{ joints: Array.from({ length: 100 }, (_, i) => i) }];
    json.meshes![0]!.primitives![0]!.targets = [{}, {}];
    json.animations = [{}, {}, {}];
    json.extensionsUsed = ["KHR_draco_mesh_compression", "KHR_materials_volume"];
    const s = inspect(makeGlb(json));
    const r = checkBudget(s, {
      maxJointsPerSkin: 75,
      maxMorphTargets: 1,
      maxAnimations: 2,
      disallowExtensions: ["KHR_draco_mesh_compression"],
    });
    expect(r.violations.map((v) => v.rule).sort()).toEqual(
      ["disallowExtensions", "maxAnimations", "maxJointsPerSkin", "maxMorphTargets"].sort(),
    );
  });

  it("does not fail texture rules for textures of unknown size, but keeps the warning", () => {
    const json = { ...simpleAsset({ tris: 1 }), images: [{ uri: "nowhere.png" }] };
    const r = checkBudget(inspect(JSON.stringify(json)), { maxTextureSize: 16, requirePowerOfTwoTextures: true });
    expect(r.pass).toBe(true);
    expect(r.warnings).toHaveLength(1);
  });
});

describe("presets", () => {
  it("every preset has a description and at least one limit", () => {
    for (const [name, p] of Object.entries(presets)) {
      expect(p.description.length, name).toBeGreaterThan(0);
      expect(Object.keys(p.budget).length, name).toBeGreaterThan(0);
    }
  });

  it("roblox flags meshes over 20k triangles and textures over 1024", () => {
    const r = checkBudget(assetWithTexture(2048, 2048), resolveBudget("roblox"));
    expect(r.violations.map((v) => v.rule).sort()).toEqual(["maxTextureSize", "maxTrianglesPerMesh"]);
  });

  it("resolveBudget merges overrides over the preset and ignores undefined", () => {
    const b = resolveBudget("web-mobile", { maxTriangles: 1, maxMaterials: undefined });
    expect(b.maxTriangles).toBe(1);
    expect(b.maxMaterials).toBe(presets["web-mobile"]!.budget.maxMaterials);
    // Does not mutate the preset.
    expect(presets["web-mobile"]!.budget.maxTriangles).toBe(100_000);
  });

  it("resolveBudget without a preset returns just the overrides", () => {
    expect(resolveBudget(undefined, { maxDrawCalls: 5 })).toEqual({ maxDrawCalls: 5 });
  });

  it("throws for unknown presets", () => {
    expect(() => resolveBudget("nope")).toThrow(UnknownPresetError);
  });
});

describe("formatResult", () => {
  it("renders pass/fail, limits and violations without colour codes by default", () => {
    const r = checkBudget(assetWithTexture(4096, 4096), { maxTriangles: 1000, maxTextureSize: 2048 });
    const text = formatResult("hero.glb", r, { label: "preset: test", verbose: true });
    expect(text).toMatch(/^FAIL hero\.glb {2}\(preset: test\)/);
    expect(text).toContain("OVER triangles");
    expect(text).toContain("60,000 / 1,000");
    expect(text).toContain('texture 0 "diffuse": 4096x4096 exceeds max texture size 2048');
    expect(text).toContain("#0 body: 30,000 tris");
    expect(text).not.toContain("\x1b[");
  });

  it("adds ANSI colours when asked", () => {
    const r = checkBudget(assetWithTexture(16, 16), {});
    expect(formatResult("a.glb", r, { color: true })).toContain("\x1b[32mPASS");
  });
});
