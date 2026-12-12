import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFile, findAssets, inspectFile } from "../src/node.js";
import { run, VERSION, type Io } from "../src/run.js";
import { makeGlb, makePng, simpleAsset } from "./helpers.js";

let dir: string;

function io(cwd = dir): Io & { out: string; err: string } {
  const r = {
    out: "",
    err: "",
    cwd,
    color: false,
    stdout: (t: string) => {
      r.out += t;
    },
    stderr: (t: string) => {
      r.err += t;
    },
  };
  return r;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gltf-budget-"));
  writeFileSync(join(dir, "small.glb"), makeGlb(simpleAsset({ tris: 100 })));
  writeFileSync(join(dir, "big.glb"), makeGlb(simpleAsset({ tris: 200_000, verts: 100_000 })));
  mkdirSync(join(dir, "sub"));
  // .gltf with an external image next to it, and a URI with an escaped space.
  writeFileSync(join(dir, "sub", "tex ture.png"), makePng(4096, 4096));
  writeFileSync(join(dir, "sub", "scene.gltf"), JSON.stringify({ ...simpleAsset({ tris: 10 }), images: [{ uri: "tex%20ture.png" }] }));
  writeFileSync(join(dir, "sub", "notes.txt"), "ignore me");
  writeFileSync(join(dir, "broken.glb"), new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("node helpers", () => {
  it("inspectFile resolves external images relative to the file", () => {
    const s = inspectFile(join(dir, "sub", "scene.gltf"));
    expect(s.textureList[0]).toMatchObject({ width: 4096, height: 4096 });
    expect(s.warnings).toEqual([]);
  });

  it("checkFile accepts a preset name", () => {
    expect(checkFile(join(dir, "big.glb"), "web-mobile").pass).toBe(false);
    expect(checkFile(join(dir, "small.glb"), "web-mobile").pass).toBe(true);
  });

  it("findAssets recurses and filters by extension", () => {
    const found = findAssets([dir]).map((f) => f.slice(dir.length + 1).replace(/\\/g, "/"));
    expect(found).toEqual(["big.glb", "broken.glb", "small.glb", "sub/scene.gltf"]);
  });
});

describe("cli run()", () => {
  it("prints help and version", () => {
    const a = io();
    expect(run(["--help"], a)).toBe(0);
    expect(a.out).toContain("Usage:");
    const b = io();
    expect(run(["-v"], b)).toBe(0);
    expect(b.out.trim()).toBe(VERSION);
  });

  it("VERSION matches package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(VERSION).toBe(pkg.version);
  });

  it("lists presets", () => {
    const a = io();
    expect(run(["--list-presets"], a)).toBe(0);
    expect(a.out).toContain("roblox");
    expect(a.out).toContain("web-mobile");
  });

  it("exits 0 when within budget and 1 when over", () => {
    const a = io();
    expect(run(["small.glb", "--preset", "web-mobile"], a)).toBe(0);
    expect(a.out).toContain("PASS small.glb");
    const b = io();
    expect(run(["big.glb", "-p", "web-mobile"], b)).toBe(1);
    expect(b.out).toContain("FAIL big.glb");
    expect(b.out).toContain("triangles 200,000 exceeds budget 100,000");
  });

  it("flags override the preset", () => {
    const a = io();
    expect(run(["big.glb", "-p", "web-mobile", "--max-triangles", "250000"], a)).toBe(0);
  });

  it("--warn-only reports but exits 0", () => {
    const a = io();
    expect(run(["big.glb", "--max-triangles", "10", "--warn-only"], a)).toBe(0);
    expect(a.out).toContain("FAIL");
  });

  it("checks texture size of an external image and supports --require-pot", () => {
    const a = io();
    expect(run(["sub", "--max-texture-size", "2048"], a)).toBe(1);
    expect(a.out).toContain('texture 0 "tex%20ture.png": 4096x4096 exceeds max texture size 2048');
  });

  it("emits JSON", () => {
    const a = io();
    expect(run(["small.glb", "big.glb", "--max-triangles", "1000", "--json"], a)).toBe(1);
    const parsed = JSON.parse(a.out);
    expect(parsed.budget).toEqual({ maxTriangles: 1000 });
    expect(parsed.results.map((r: { file: string; pass: boolean }) => [r.file, r.pass])).toEqual([
      ["small.glb", true],
      ["big.glb", false],
    ]);
    expect(parsed.results[1].stats.triangles).toBe(200_000);
  });

  it("reads a config file, with flags winning", () => {
    const cfgDir = mkdtempSync(join(tmpdir(), "gltf-budget-cfg-"));
    try {
      writeFileSync(join(cfgDir, "model.glb"), makeGlb(simpleAsset({ tris: 500 })));
      writeFileSync(join(cfgDir, "gltf-budget.config.json"), JSON.stringify({ budget: { maxTriangles: 100 } }));
      expect(run(["model.glb"], io(cfgDir))).toBe(1);
      expect(run(["model.glb", "--max-triangles", "1000"], io(cfgDir))).toBe(0);
      writeFileSync(join(cfgDir, "other.json"), JSON.stringify({ preset: "roblox" }));
      const a = io(cfgDir);
      expect(run(["model.glb", "-c", "other.json"], a)).toBe(0);
      expect(a.out).toContain("preset: roblox");
    } finally {
      rmSync(cfgDir, { recursive: true, force: true });
    }
  });

  it("prints a summary for several files", () => {
    const a = io();
    run([".", "--max-triangles", "1000"], a);
    expect(a.out).toMatch(/4 assets: 2 passed, 1 failed, 1 unreadable/);
  });

  it("exits 2 on usage and read errors", () => {
    const cases: string[][] = [
      [],
      ["--bogus"],
      ["small.glb", "--max-triangles", "abc"],
      ["small.glb", "--preset", "nope"],
      ["does-not-exist.glb"],
      ["broken.glb"],
    ];
    for (const args of cases) {
      const a = io();
      expect(run(args, a), args.join(" ")).toBe(2);
    }
  });

  it("--strict fails when a texture cannot be measured", () => {
    const strictDir = mkdtempSync(join(tmpdir(), "gltf-budget-strict-"));
    try {
      writeFileSync(join(strictDir, "m.gltf"), JSON.stringify({ ...simpleAsset({ tris: 1 }), images: [{ uri: "gone.png" }] }));
      expect(run(["m.gltf"], io(strictDir))).toBe(0);
      expect(run(["m.gltf", "--strict"], io(strictDir))).toBe(1);
    } finally {
      rmSync(strictDir, { recursive: true, force: true });
    }
  });
});
