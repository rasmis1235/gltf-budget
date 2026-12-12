/**
 * Read image dimensions from file headers without decoding pixels.
 * Supports PNG, JPEG, WebP (VP8, VP8L, VP8X) and KTX2.
 */

export type ImageFormat = "png" | "jpeg" | "webp" | "ktx2";

export interface ImageSize {
  width: number;
  height: number;
  format: ImageFormat;
}

const KTX2_ID = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(data: Uint8Array, bytes: number[], at = 0): boolean {
  if (data.length < at + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) if (data[at + i] !== bytes[i]) return false;
  return true;
}

function be16(d: Uint8Array, i: number): number {
  return ((d[i] ?? 0) << 8) | (d[i + 1] ?? 0);
}
function be32(d: Uint8Array, i: number): number {
  return (((d[i] ?? 0) << 24) | ((d[i + 1] ?? 0) << 16) | ((d[i + 2] ?? 0) << 8) | (d[i + 3] ?? 0)) >>> 0;
}
function le16(d: Uint8Array, i: number): number {
  return (d[i] ?? 0) | ((d[i + 1] ?? 0) << 8);
}
function le24(d: Uint8Array, i: number): number {
  return (d[i] ?? 0) | ((d[i + 1] ?? 0) << 8) | ((d[i + 2] ?? 0) << 16);
}
function le32(d: Uint8Array, i: number): number {
  return (le24(d, i) | ((d[i + 3] ?? 0) << 24)) >>> 0;
}

function pngSize(d: Uint8Array): ImageSize | null {
  if (!startsWith(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
  if (d.length < 24) return null;
  return { width: be32(d, 16), height: be32(d, 20), format: "png" };
}

function jpegSize(d: Uint8Array): ImageSize | null {
  if (!(d[0] === 0xff && d[1] === 0xd8)) return null;
  let i = 2;
  while (i + 3 < d.length) {
    if (d[i] !== 0xff) return null;
    let marker = d[i + 1] ?? 0;
    // Skip fill bytes.
    while (marker === 0xff && i + 2 < d.length) {
      i++;
      marker = d[i + 1] ?? 0;
    }
    // Standalone markers have no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > d.length) return null;
      return { height: be16(d, i + 5), width: be16(d, i + 7), format: "jpeg" };
    }
    const len = be16(d, i + 2);
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function webpSize(d: Uint8Array): ImageSize | null {
  // "RIFF" .... "WEBP"
  if (!startsWith(d, [0x52, 0x49, 0x46, 0x46]) || !startsWith(d, [0x57, 0x45, 0x42, 0x50], 8)) return null;
  if (d.length < 30) return null;
  const fourcc = String.fromCharCode(d[12] ?? 0, d[13] ?? 0, d[14] ?? 0, d[15] ?? 0);
  if (fourcc === "VP8 ") {
    return { width: le16(d, 26) & 0x3fff, height: le16(d, 28) & 0x3fff, format: "webp" };
  }
  if (fourcc === "VP8L") {
    if (d[20] !== 0x2f) return null;
    const b0 = d[21] ?? 0;
    const b1 = d[22] ?? 0;
    const b2 = d[23] ?? 0;
    const b3 = d[24] ?? 0;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height, format: "webp" };
  }
  if (fourcc === "VP8X") {
    return { width: 1 + le24(d, 24), height: 1 + le24(d, 27), format: "webp" };
  }
  return null;
}

function ktx2Size(d: Uint8Array): ImageSize | null {
  if (!startsWith(d, KTX2_ID) || d.length < 28) return null;
  return { width: le32(d, 20), height: Math.max(1, le32(d, 24)), format: "ktx2" };
}

/** Return the pixel size of an encoded image, or null if the format is unknown. */
export function imageSize(data: Uint8Array): ImageSize | null {
  return pngSize(data) ?? jpegSize(data) ?? webpSize(data) ?? ktx2Size(data);
}

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * Rough GPU memory estimate for one texture, including a full mip chain (x4/3).
 * Uncompressed formats are assumed to upload as RGBA8 (4 bytes/pixel).
 * KTX2 (Basis Universal) is assumed to transcode to a 1 byte/pixel block format (BC7/ASTC 4x4).
 */
export function estimateGpuBytes(size: ImageSize): number {
  const bytesPerPixel = size.format === "ktx2" ? 1 : 4;
  return Math.round((size.width * size.height * bytesPerPixel * 4) / 3);
}
