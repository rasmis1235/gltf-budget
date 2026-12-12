import { describe, expect, it } from "vitest";
import { decodeDataUri, GltfParseError, isGlb, parseAsset, parseGlb } from "../src/parse.js";
import { makeGlb } from "./helpers.js";

describe("parseGlb", () => {
  it("reads the JSON and BIN chunks", () => {
    const bin = new Uint8Array([1, 2, 3, 4, 5]);
    const glb = makeGlb({ asset: { version: "2.0" }, meshes: [] }, bin);
    const parsed = parseGlb(glb);
    expect(parsed.container).toBe("glb");
    expect(parsed.json.asset?.version).toBe("2.0");
    // BIN chunk is padded to 8 bytes; the first five are ours.
    expect([...parsed.bin!.subarray(0, 5)]).toEqual([1, 2, 3, 4, 5]);
  });

  it("works on a subarray with a non-zero byteOffset", () => {
    const glb = makeGlb({ asset: { version: "2.0" } });
    const host = new Uint8Array(glb.length + 7);
    host.set(glb, 7);
    expect(parseGlb(host.subarray(7)).json.asset?.version).toBe("2.0");
  });

  it("rejects bad magic, wrong version, truncation and missing JSON", () => {
    expect(() => parseGlb(new Uint8Array(24))).toThrow(GltfParseError);
    expect(() => parseGlb(makeGlb({}, undefined, { version: 1 }))).toThrow(/version 1/);
    const glb = makeGlb({ asset: { version: "2.0" } });
    expect(() => parseGlb(glb.subarray(0, glb.length - 4))).toThrow(/truncated/);
    expect(() => parseGlb(new Uint8Array(5))).toThrow(/too short/);
  });

  it("reports invalid JSON inside a GLB", () => {
    const glb = makeGlb({ a: 1 });
    // Corrupt the first JSON byte.
    glb[20] = 0x41;
    expect(() => parseGlb(glb)).toThrow(/Invalid glTF JSON/);
  });
});

describe("parseAsset", () => {
  it("detects GLB vs glTF JSON", () => {
    expect(parseAsset(makeGlb({ asset: { version: "2.0" } })).container).toBe("glb");
    const text = JSON.stringify({ asset: { version: "2.0" } });
    expect(parseAsset(text).container).toBe("gltf");
    expect(parseAsset(new TextEncoder().encode(text)).container).toBe("gltf");
    expect(isGlb(new TextEncoder().encode(text))).toBe(false);
  });

  it("strips a UTF-8 BOM and rejects non-object JSON", () => {
    expect(parseAsset('﻿{"asset":{"version":"2.0"}}').json.asset?.version).toBe("2.0");
    expect(() => parseAsset("[1,2]")).toThrow(/must be an object/);
  });
});

describe("decodeDataUri", () => {
  it("decodes base64 and plain data URIs", () => {
    expect([...decodeDataUri("data:application/octet-stream;base64,AQID")!]).toEqual([1, 2, 3]);
    expect(new TextDecoder().decode(decodeDataUri("data:text/plain,hi%20there")!)).toBe("hi there");
    expect(decodeDataUri("model.bin")).toBeUndefined();
  });
});
