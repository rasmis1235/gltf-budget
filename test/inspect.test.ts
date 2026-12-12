import { describe, expect, it } from "vitest";
import { inspect } from "../src/inspect.js";
import { makeGlb, makeJpeg, makeKtx2, makePng, pack, simpleAsset } from "./helpers.js";

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

describe("geometry counts", () => {
  it("counts indexed triangle lists", () => {
    const s = inspect(makeGlb(simpleAsset({ tris: 12, verts: 24 })));
    expect(s.triangles).toBe(12);
    expect(s.vertices).toBe(24);
    expect(s.drawCalls).toBe(1);
    expect(s.meshes).toBe(1);
    expect(s.materials).toBe(1);
  });

  it("handles non-indexed lists, strips, fans, lines and points", () => {
    const json = {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 } }, // list, 9 verts -> 3 tris
            { attributes: { POSITION: 1 }, mode: 5 }, // strip, 6 verts -> 4 tris
            { attributes: { POSITION: 1 }, mode: 6 }, // fan, 6 verts -> 4 tris
            { attributes: { POSITION: 0 }, mode: 1 }, // lines -> 0
            { attributes: { POSITION: 0 }, mode: 0 }, // points -> 0
            { attributes: { POSITION: 2 }, mode: 5 }, // strip with 1 vert -> 0
          ],
        },
      ],
      accessors: [{ count: 9 }, { count: 6 }, { count: 1 }],
    };
    const s = inspect(makeGlb(json));
    expect(s.triangles).toBe(11);
    expect(s.drawCalls).toBe(6);
    expect(s.primitives).toBe(6);
  });

  it("multiplies by node instances and keeps unique counts separate", () => {
    const s = inspect(makeGlb(simpleAsset({ tris: 100, verts: 60, nodes: 3 })));
    expect(s.triangles).toBe(300);
    expect(s.vertices).toBe(180);
    expect(s.uniqueTriangles).toBe(100);
    expect(s.uniqueVertices).toBe(60);
    expect(s.drawCalls).toBe(3);
    expect(s.meshList[0]!.instances).toBe(3);
  });

  it("counts EXT_mesh_gpu_instancing as many triangles but one draw call", () => {
    const json = simpleAsset({ tris: 10 });
    json.nodes = [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }];
    json.accessors!.push({ count: 50 });
    const s = inspect(makeGlb(json));
    expect(s.triangles).toBe(500);
    expect(s.drawCalls).toBe(1);
  });

  it("walks children and ignores meshes outside the default scene", () => {
    const json = {
      asset: { version: "2.0" },
      scene: 1,
      scenes: [{ nodes: [3] }, { nodes: [0] }],
      nodes: [{ children: [1, 2] }, { mesh: 0 }, { children: [1] }, { mesh: 1 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }, { primitives: [{ attributes: { POSITION: 0 }, indices: 2 }] }],
      accessors: [{ count: 3 }, { count: 30 }, { count: 3000 }],
    };
    const s = inspect(makeGlb(json));
    // Scene 1: node0 -> node1 (mesh0), node2 -> node1 (mesh0) => mesh0 drawn twice, mesh1 not drawn.
    expect(s.triangles).toBe(20);
    expect(s.uniqueTriangles).toBe(1010);
    expect(s.drawCalls).toBe(2);
  });

  it("falls back to parentless nodes when there are no scenes", () => {
    const json = simpleAsset({ tris: 5, nodes: 2 });
    delete json.scenes;
    delete json.scene;
    expect(inspect(makeGlb(json)).triangles).toBe(10);
  });

  it("survives a cyclic node graph with a warning", () => {
    const json = simpleAsset({ tris: 5 });
    json.nodes = [{ mesh: 0, children: [1] }, { children: [0] }];
    json.scenes = [{ nodes: [0] }];
    const s = inspect(makeGlb(json));
    expect(s.triangles).toBe(5);
    expect(s.warnings.some((w) => w.includes("cycle"))).toBe(true);
  });

  it("reports skins, morph targets, animations and extensions", () => {
    const json = simpleAsset({ tris: 1 });
    json.meshes![0]!.primitives![0]!.targets = [{ POSITION: 0 }, { POSITION: 0 }, { POSITION: 0 }];
    json.skins = [{ joints: [0, 1, 2] }, { joints: Array.from({ length: 80 }, (_, i) => i) }];
    json.animations = [{}, {}];
    json.extensionsUsed = ["KHR_draco_mesh_compression"];
    const s = inspect(makeGlb(json));
    expect(s.skins).toBe(2);
    expect(s.maxJointsPerSkin).toBe(80);
    expect(s.maxMorphTargets).toBe(3);
    expect(s.animations).toBe(2);
    expect(s.extensionsUsed).toEqual(["KHR_draco_mesh_compression"]);
  });
});

describe("textures", () => {
  it("reads embedded GLB images through buffer views", () => {
    const png = makePng(2048, 2048);
    const jpg = makeJpeg(1000, 500);
    const { data, offsets } = pack([png, jpg]);
    const json = {
      ...simpleAsset({ tris: 1 }),
      buffers: [{ byteLength: data.length }],
      bufferViews: [
        { buffer: 0, byteOffset: offsets[0], byteLength: png.length },
        { buffer: 0, byteOffset: offsets[1], byteLength: jpg.length },
      ],
      images: [
        { name: "albedo", bufferView: 0, mimeType: "image/png" },
        { bufferView: 1, mimeType: "image/jpeg" },
      ],
    };
    const s = inspect(makeGlb(json, data));
    expect(s.textures).toBe(2);
    expect(s.maxTextureSize).toBe(2048);
    expect(s.textureList[0]).toMatchObject({ name: "albedo", width: 2048, height: 2048, format: "png", powerOfTwo: true });
    expect(s.textureList[1]).toMatchObject({ width: 1000, height: 500, format: "jpeg", powerOfTwo: false });
    const expected = Math.round((2048 * 2048 * 16) / 3) + Math.round((1000 * 500 * 16) / 3);
    expect(s.textureGpuBytes).toBe(expected);
    expect(s.warnings).toEqual([]);
  });

  it("reads data-URI images and buffers in .gltf JSON", () => {
    const ktx = makeKtx2(512, 512);
    const json = {
      ...simpleAsset({ tris: 1 }),
      buffers: [{ uri: `data:application/octet-stream;base64,${b64(ktx)}`, byteLength: ktx.length }],
      bufferViews: [{ buffer: 0, byteLength: ktx.length }],
      images: [{ uri: `data:image/png;base64,${b64(makePng(64, 32))}` }, { bufferView: 0, mimeType: "image/ktx2" }],
    };
    const s = inspect(JSON.stringify(json));
    expect(s.container).toBe("gltf");
    expect(s.textureList[0]).toMatchObject({ width: 64, height: 32, mimeType: "image/png" });
    expect(s.textureList[1]).toMatchObject({ width: 512, height: 512, format: "ktx2" });
  });

  it("uses resolveUri for external images and warns when one is missing", () => {
    const json = { ...simpleAsset({ tris: 1 }), images: [{ uri: "a.png" }, { uri: "missing.png" }] };
    const s = inspect(JSON.stringify(json), {
      resolveUri: (uri) => (uri === "a.png" ? makePng(300, 300) : undefined),
    });
    expect(s.textureList[0]).toMatchObject({ source: "a.png", width: 300 });
    expect(s.textureList[1]).toMatchObject({ source: "missing.png", width: null, powerOfTwo: null });
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/missing\.png/);
  });

  it("warns on unrecognised image formats", () => {
    const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const json = {
      ...simpleAsset({ tris: 1 }),
      buffers: [{ byteLength: 8 }],
      bufferViews: [{ buffer: 0, byteLength: 8 }],
      images: [{ bufferView: 0 }],
    };
    const s = inspect(makeGlb(json, junk));
    expect(s.textureList[0]!.width).toBeNull();
    expect(s.warnings[0]).toMatch(/unrecognised/);
  });
});

describe("fileBytes", () => {
  it("is the input size", () => {
    const glb = makeGlb(simpleAsset({ tris: 1 }));
    expect(inspect(glb).fileBytes).toBe(glb.byteLength);
  });
});
