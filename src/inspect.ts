import { estimateGpuBytes, imageSize, isPowerOfTwo, type ImageFormat } from "./images.js";
import {
  dataUriMimeType,
  decodeDataUri,
  parseAsset,
  type GltfJson,
  type GltfPrimitive,
  type ParsedAsset,
} from "./parse.js";

export interface TextureStats {
  /** Index in the glTF `images` array. */
  index: number;
  name?: string;
  /** Where the image lives: "embedded" (buffer view or data URI) or the external URI. */
  source: string;
  mimeType?: string;
  format: ImageFormat | null;
  width: number | null;
  height: number | null;
  /** Encoded size in bytes, if the image bytes could be read. */
  bytes: number | null;
  powerOfTwo: boolean | null;
  /** Estimated GPU memory with mipmaps, see `estimateGpuBytes`. */
  estimatedGpuBytes: number | null;
}

export interface MeshStats {
  index: number;
  name?: string;
  primitives: number;
  /** Triangles for one instance of this mesh. */
  triangles: number;
  /** Vertices for one instance of this mesh. */
  vertices: number;
  /** How many times the default scene draws this mesh (node references x GPU instances). */
  instances: number;
  maxMorphTargets: number;
}

export interface AssetStats {
  container: "glb" | "gltf";
  /** Size of the input in bytes (the .glb or .gltf file itself, not external resources). */
  fileBytes: number;
  /** Triangles rendered by the default scene, counting every mesh instance. */
  triangles: number;
  /** Triangles across all meshes, each counted once, whether or not a scene uses it. */
  uniqueTriangles: number;
  /** Vertices rendered by the default scene, counting every mesh instance. */
  vertices: number;
  uniqueVertices: number;
  /**
   * Estimated draw calls for the default scene: one per primitive per mesh node.
   * GPU-instanced nodes (EXT_mesh_gpu_instancing) count once per primitive.
   */
  drawCalls: number;
  meshes: number;
  primitives: number;
  materials: number;
  /** Number of entries in the `images` array. */
  textures: number;
  /** Largest width or height across all readable textures (0 if none). */
  maxTextureSize: number;
  textureGpuBytes: number;
  nodes: number;
  skins: number;
  maxJointsPerSkin: number;
  /** Largest number of morph targets on any primitive. */
  maxMorphTargets: number;
  animations: number;
  extensionsUsed: string[];
  extensionsRequired: string[];
  meshList: MeshStats[];
  textureList: TextureStats[];
  /** Things that could not be measured (for example an external image that was not found). */
  warnings: string[];
}

export interface InspectOptions {
  /**
   * Load an external resource referenced by URI (a .bin buffer or an image).
   * Return undefined if it cannot be found. Not needed for .glb files with embedded data.
   */
  resolveUri?: (uri: string) => Uint8Array | undefined;
}

function primitiveCounts(json: GltfJson, prim: GltfPrimitive): { triangles: number; vertices: number } {
  const accessors = json.accessors ?? [];
  const posIndex = prim.attributes?.POSITION;
  const vertices = posIndex !== undefined ? accessors[posIndex]?.count ?? 0 : 0;
  const elements = prim.indices !== undefined ? accessors[prim.indices]?.count ?? 0 : vertices;
  const mode = prim.mode ?? 4;
  let triangles = 0;
  if (mode === 4) triangles = Math.floor(elements / 3);
  else if (mode === 5 || mode === 6) triangles = Math.max(0, elements - 2);
  return { triangles, vertices };
}

function gpuInstanceCount(json: GltfJson, ext: unknown): number {
  if (!ext || typeof ext !== "object") return 1;
  const attributes = (ext as { attributes?: Record<string, number> }).attributes;
  if (!attributes) return 1;
  for (const accessorIndex of Object.values(attributes)) {
    const count = json.accessors?.[accessorIndex]?.count;
    if (typeof count === "number") return count;
  }
  return 1;
}

/** Root nodes of the default scene; falls back to all parentless nodes if there are no scenes. */
function sceneRoots(json: GltfJson): number[] {
  const scenes = json.scenes ?? [];
  if (scenes.length > 0) {
    const scene = scenes[json.scene ?? 0] ?? scenes[0];
    return scene?.nodes ?? [];
  }
  const nodes = json.nodes ?? [];
  const isChild = new Set<number>();
  for (const n of nodes) for (const c of n.children ?? []) isChild.add(c);
  return nodes.map((_, i) => i).filter((i) => !isChild.has(i));
}

function createBufferReader(parsed: ParsedAsset, options: InspectOptions, warnings: string[]) {
  const cache = new Map<number, Uint8Array | undefined>();
  const json = parsed.json;
  function buffer(index: number): Uint8Array | undefined {
    if (cache.has(index)) return cache.get(index);
    const def = json.buffers?.[index];
    let data: Uint8Array | undefined;
    if (def) {
      if (def.uri === undefined) {
        if (parsed.container === "glb" && index === 0) data = parsed.bin;
      } else if (def.uri.startsWith("data:")) {
        data = decodeDataUri(def.uri);
      } else {
        data = options.resolveUri?.(def.uri);
        if (!data) warnings.push(`Buffer ${index} ("${def.uri}") could not be loaded`);
      }
    }
    cache.set(index, data);
    return data;
  }
  return function bufferView(index: number): Uint8Array | undefined {
    const view = json.bufferViews?.[index];
    if (!view) return undefined;
    const data = buffer(view.buffer ?? 0);
    if (!data) return undefined;
    const start = view.byteOffset ?? 0;
    const end = start + (view.byteLength ?? 0);
    if (end > data.byteLength) return undefined;
    return data.subarray(start, end);
  };
}

/** Compute budget-relevant statistics for a parsed glTF asset. */
export function inspectParsed(parsed: ParsedAsset, fileBytes: number, options: InspectOptions = {}): AssetStats {
  const json = parsed.json;
  const warnings: string[] = [];
  const meshes = json.meshes ?? [];
  const nodes = json.nodes ?? [];

  // Per-mesh counts for one instance.
  const meshList: MeshStats[] = meshes.map((mesh, index) => {
    let triangles = 0;
    let vertices = 0;
    let maxMorphTargets = 0;
    const prims = mesh.primitives ?? [];
    for (const prim of prims) {
      const c = primitiveCounts(json, prim);
      triangles += c.triangles;
      vertices += c.vertices;
      maxMorphTargets = Math.max(maxMorphTargets, prim.targets?.length ?? 0);
    }
    return { index, name: mesh.name, primitives: prims.length, triangles, vertices, instances: 0, maxMorphTargets };
  });

  // Walk the default scene to count instances and draw calls.
  let drawCalls = 0;
  const walk = (nodeIndex: number, path: Set<number>): void => {
    if (path.has(nodeIndex)) {
      warnings.push(`Node hierarchy has a cycle at node ${nodeIndex}`);
      return;
    }
    const node = nodes[nodeIndex];
    if (!node) return;
    if (node.mesh !== undefined) {
      const meshStats = meshList[node.mesh];
      if (meshStats) {
        const gpuInstances = gpuInstanceCount(json, node.extensions?.EXT_mesh_gpu_instancing);
        meshStats.instances += gpuInstances;
        drawCalls += meshStats.primitives;
      }
    }
    if (node.children && node.children.length > 0) {
      path.add(nodeIndex);
      for (const child of node.children) walk(child, path);
      path.delete(nodeIndex);
    }
  };
  for (const root of sceneRoots(json)) walk(root, new Set());

  let triangles = 0;
  let vertices = 0;
  let uniqueTriangles = 0;
  let uniqueVertices = 0;
  let primitives = 0;
  let maxMorphTargets = 0;
  for (const m of meshList) {
    triangles += m.triangles * m.instances;
    vertices += m.vertices * m.instances;
    uniqueTriangles += m.triangles;
    uniqueVertices += m.vertices;
    primitives += m.primitives;
    maxMorphTargets = Math.max(maxMorphTargets, m.maxMorphTargets);
  }

  // Textures.
  const readView = createBufferReader(parsed, options, warnings);
  const textureList: TextureStats[] = (json.images ?? []).map((img, index) => {
    let bytes: Uint8Array | undefined;
    let source = "embedded";
    let mimeType = img.mimeType;
    if (img.bufferView !== undefined) {
      bytes = readView(img.bufferView);
    } else if (img.uri !== undefined) {
      if (img.uri.startsWith("data:")) {
        bytes = decodeDataUri(img.uri);
        mimeType ??= dataUriMimeType(img.uri);
      } else {
        source = img.uri;
        bytes = options.resolveUri?.(img.uri);
      }
    }
    const size = bytes ? imageSize(bytes) : null;
    if (!bytes) warnings.push(`Image ${index} (${img.name ?? source}) could not be read; its size is unknown`);
    else if (!size) warnings.push(`Image ${index} (${img.name ?? source}) has an unrecognised format; its size is unknown`);
    return {
      index,
      name: img.name,
      source,
      mimeType,
      format: size?.format ?? null,
      width: size?.width ?? null,
      height: size?.height ?? null,
      bytes: bytes ? bytes.byteLength : null,
      powerOfTwo: size ? isPowerOfTwo(size.width) && isPowerOfTwo(size.height) : null,
      estimatedGpuBytes: size ? estimateGpuBytes(size) : null,
    };
  });

  let maxTextureSize = 0;
  let textureGpuBytes = 0;
  for (const t of textureList) {
    if (t.width !== null && t.height !== null) maxTextureSize = Math.max(maxTextureSize, t.width, t.height);
    textureGpuBytes += t.estimatedGpuBytes ?? 0;
  }

  let maxJointsPerSkin = 0;
  for (const s of json.skins ?? []) maxJointsPerSkin = Math.max(maxJointsPerSkin, s.joints?.length ?? 0);

  return {
    container: parsed.container,
    fileBytes,
    triangles,
    uniqueTriangles,
    vertices,
    uniqueVertices,
    drawCalls,
    meshes: meshes.length,
    primitives,
    materials: (json.materials ?? []).length,
    textures: textureList.length,
    maxTextureSize,
    textureGpuBytes,
    nodes: nodes.length,
    skins: (json.skins ?? []).length,
    maxJointsPerSkin,
    maxMorphTargets,
    animations: (json.animations ?? []).length,
    extensionsUsed: [...(json.extensionsUsed ?? [])],
    extensionsRequired: [...(json.extensionsRequired ?? [])],
    meshList,
    textureList,
    warnings,
  };
}

/** Parse and inspect a .glb (bytes) or .gltf (bytes or JSON text). */
export function inspect(data: Uint8Array | string, options: InspectOptions = {}): AssetStats {
  const parsed = parseAsset(data);
  const fileBytes = typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
  return inspectParsed(parsed, fileBytes, options);
}
