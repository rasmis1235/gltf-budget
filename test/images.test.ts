import { describe, expect, it } from "vitest";
import { estimateGpuBytes, imageSize, isPowerOfTwo } from "../src/images.js";
import { makeJpeg, makeKtx2, makePng, makeWebpExtended, makeWebpLossless, makeWebpLossy } from "./helpers.js";

describe("imageSize", () => {
  it("reads PNG", () => {
    expect(imageSize(makePng(2048, 1024))).toEqual({ width: 2048, height: 1024, format: "png" });
  });
  it("reads JPEG past APP and DQT segments", () => {
    expect(imageSize(makeJpeg(1920, 1080))).toEqual({ width: 1920, height: 1080, format: "jpeg" });
  });
  it("reads WebP lossy, lossless and extended", () => {
    expect(imageSize(makeWebpLossy(640, 480))).toEqual({ width: 640, height: 480, format: "webp" });
    expect(imageSize(makeWebpLossless(4096, 2048))).toEqual({ width: 4096, height: 2048, format: "webp" });
    expect(imageSize(makeWebpLossless(1, 16384))).toEqual({ width: 1, height: 16384, format: "webp" });
    expect(imageSize(makeWebpExtended(5000, 3000))).toEqual({ width: 5000, height: 3000, format: "webp" });
  });
  it("reads KTX2", () => {
    expect(imageSize(makeKtx2(1024, 512))).toEqual({ width: 1024, height: 512, format: "ktx2" });
  });
  it("returns null for unknown or truncated data", () => {
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(imageSize(makePng(4, 4).subarray(0, 20))).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0x00]))).toBeNull();
  });
});

describe("helpers", () => {
  it("isPowerOfTwo", () => {
    expect([1, 2, 512, 4096].every(isPowerOfTwo)).toBe(true);
    expect([0, 3, 1000, 1920].some(isPowerOfTwo)).toBe(false);
  });
  it("estimateGpuBytes includes mipmaps and treats KTX2 as 1 byte/pixel", () => {
    expect(estimateGpuBytes({ width: 1024, height: 1024, format: "png" })).toBe(Math.round((1024 * 1024 * 4 * 4) / 3));
    expect(estimateGpuBytes({ width: 1024, height: 1024, format: "ktx2" })).toBe(Math.round((1024 * 1024 * 4) / 3));
  });
});
