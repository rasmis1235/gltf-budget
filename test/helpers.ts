import type { GltfJson } from "../src/parse.js";

function pad4(n: number): number {
  return (4 - (n % 4)) % 4;
}

/** Build a GLB container from JSON and an optional binary chunk. */
export function makeGlb(json: GltfJson | object, bin?: Uint8Array, opts: { version?: number } = {}): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad4(jsonBytes.length);
  const binPad = bin ? pad4(bin.length) : 0;
  const total = 12 + 8 + jsonBytes.length + jsonPad + (bin ? 8 + bin.length + binPad : 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, opts.version ?? 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonBytes.length + jsonPad, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  if (bin) {
    const at = 20 + jsonBytes.length + jsonPad;
    v.setUint32(at, bin.length + binPad, true);
    v.setUint32(at + 4, 0x004e4942, true);
    out.set(bin, at + 8);
  }
  return out;
}

export function makePng(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(out.buffer);
  v.setUint32(8, 13);
  out.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  v.setUint32(16, width);
  v.setUint32(20, height);
  out[24] = 8; // bit depth
  out[25] = 6; // RGBA
  return out;
}

export function makeJpeg(width: number, height: number): Uint8Array {
  // SOI, APP0 (JFIF, 16 bytes), a DQT stub, SOF0
  const bytes = [
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xdb, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03,
    0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ];
  return new Uint8Array(bytes);
}

function riff(fourcc: string, payload: number[]): Uint8Array {
  const out = new Uint8Array(20 + payload.length);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(out.buffer).setUint32(4, 12 + payload.length, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  for (let i = 0; i < 4; i++) out[12 + i] = fourcc.charCodeAt(i);
  new DataView(out.buffer).setUint32(16, payload.length, true);
  out.set(payload, 20);
  return out;
}

export function makeWebpLossy(width: number, height: number): Uint8Array {
  // frame tag (3) + start code (3) + width (2) + height (2)
  return riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, width & 0xff, (width >> 8) & 0x3f, height & 0xff, (height >> 8) & 0x3f]);
}

export function makeWebpLossless(width: number, height: number): Uint8Array {
  const w = width - 1;
  const h = height - 1;
  const bits = (w & 0x3fff) | ((h & 0x3fff) << 14);
  return riff("VP8L", [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff, 0, 0, 0, 0, 0]);
}

export function makeWebpExtended(width: number, height: number): Uint8Array {
  const w = width - 1;
  const h = height - 1;
  return riff("VP8X", [0, 0, 0, 0, w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff]);
}

export function makeKtx2(width: number, height: number): Uint8Array {
  const out = new Uint8Array(80);
  out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(out.buffer);
  v.setUint32(20, width, true);
  v.setUint32(24, height, true);
  return out;
}

/** Concatenate byte arrays, 4-byte aligned, returning the data and each part's offset. */
export function pack(parts: Uint8Array[]): { data: Uint8Array; offsets: number[] } {
  const offsets: number[] = [];
  let size = 0;
  for (const p of parts) {
    offsets.push(size);
    size += p.length + pad4(p.length);
  }
  const data = new Uint8Array(size);
  parts.forEach((p, i) => data.set(p, offsets[i]!));
  return { data, offsets };
}

/**
 * A simple asset: one mesh with one indexed triangle-list primitive
 * (`tris` triangles over `verts` vertices), referenced by `nodes` nodes in the default scene.
 */
export function simpleAsset(opts: { tris: number; verts?: number; nodes?: number; materials?: number } = { tris: 12 }): GltfJson {
  const nodeCount = opts.nodes ?? 1;
  return {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: Array.from({ length: nodeCount }, (_, i) => i) }],
    nodes: Array.from({ length: nodeCount }, () => ({ mesh: 0 })),
    meshes: [{ name: "body", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    accessors: [{ count: opts.verts ?? 8 }, { count: opts.tris * 3 }],
    materials: Array.from({ length: opts.materials ?? 1 }, (_, i) => ({ name: `m${i}` })),
  };
}
