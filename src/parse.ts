/**
 * Minimal, dependency-free glTF 2.0 container parsing (.glb and .gltf).
 * Only reads what is needed for budget statistics; it is not a validator.
 */

export interface GltfAccessor {
  count?: number;
  bufferView?: number;
}

export interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  targets?: Record<string, number>[];
}

export interface GltfMesh {
  name?: string;
  primitives?: GltfPrimitive[];
}

export interface GltfNode {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  extensions?: Record<string, unknown>;
}

export interface GltfImage {
  name?: string;
  uri?: string;
  mimeType?: string;
  bufferView?: number;
}

export interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
}

export interface GltfBuffer {
  uri?: string;
  byteLength?: number;
}

export interface GltfJson {
  asset?: { version?: string; generator?: string };
  scene?: number;
  scenes?: { name?: string; nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: GltfBuffer[];
  images?: GltfImage[];
  textures?: { source?: number; extensions?: Record<string, { source?: number }> }[];
  materials?: { name?: string }[];
  skins?: { joints?: number[] }[];
  animations?: unknown[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

export interface ParsedAsset {
  json: GltfJson;
  /** The GLB binary chunk, if the asset is a .glb with one. */
  bin?: Uint8Array;
  /** "glb" or "gltf". */
  container: "glb" | "gltf";
}

export class GltfParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GltfParseError";
  }
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

/** True when the bytes start with the GLB magic. */
export function isGlb(data: Uint8Array): boolean {
  if (data.byteLength < 4) return false;
  return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true) === GLB_MAGIC;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function parseJsonText(text: string): GltfJson {
  // Strip a UTF-8 BOM if present.
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let json: unknown;
  try {
    json = JSON.parse(clean);
  } catch (err) {
    throw new GltfParseError(`Invalid glTF JSON: ${(err as Error).message}`);
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw new GltfParseError("Invalid glTF JSON: top level must be an object");
  }
  return json as GltfJson;
}

/** Parse a binary .glb container. */
export function parseGlb(data: Uint8Array): ParsedAsset {
  if (data.byteLength < 20) throw new GltfParseError("GLB is too short");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new GltfParseError("Not a GLB file (bad magic)");
  const version = view.getUint32(4, true);
  if (version !== 2) throw new GltfParseError(`Unsupported GLB version ${version} (only 2 is supported)`);
  const declared = view.getUint32(8, true);
  const total = Math.min(declared, data.byteLength);
  if (declared > data.byteLength) {
    throw new GltfParseError(`GLB is truncated: header says ${declared} bytes, got ${data.byteLength}`);
  }

  let offset = 12;
  let json: GltfJson | undefined;
  let bin: Uint8Array | undefined;
  while (offset + 8 <= total) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + length;
    if (end > total) throw new GltfParseError("GLB chunk runs past end of file");
    const chunk = data.subarray(start, end);
    if (type === CHUNK_JSON && json === undefined) {
      json = parseJsonText(decodeUtf8(chunk));
    } else if (type === CHUNK_BIN && bin === undefined) {
      bin = chunk;
    }
    // Chunks are 4-byte aligned.
    offset = end + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new GltfParseError("GLB has no JSON chunk");
  return { json, bin, container: "glb" };
}

/** Parse either a .glb (binary) or .gltf (JSON text) asset. */
export function parseAsset(data: Uint8Array | string): ParsedAsset {
  if (typeof data === "string") return { json: parseJsonText(data), container: "gltf" };
  if (isGlb(data)) return parseGlb(data);
  return { json: parseJsonText(decodeUtf8(data)), container: "gltf" };
}

/** Decode a base64 `data:` URI. Returns undefined for anything else. */
export function decodeDataUri(uri: string): Uint8Array | undefined {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(uri);
  if (!match) return undefined;
  const payload = match[3] ?? "";
  if (!match[2]) {
    return new TextEncoder().encode(decodeURIComponent(payload));
  }
  const binary = atob(payload);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Mime type declared in a data URI, if any. */
export function dataUriMimeType(uri: string): string | undefined {
  const match = /^data:([^;,]+)/.exec(uri);
  return match?.[1];
}
