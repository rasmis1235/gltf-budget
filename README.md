# gltf-budget

[![npm](https://img.shields.io/npm/v/gltf-budget.svg)](https://www.npmjs.com/package/gltf-budget)
[![CI](https://github.com/rasmis1235/gltf-budget/actions/workflows/ci.yml/badge.svg)](https://github.com/rasmis1235/gltf-budget/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/gltf-budget.svg)](LICENSE)
![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

Fail the build when a 3D asset is too heavy.

`gltf-budget` reads `.glb` and `.gltf` files and checks them against a performance budget: triangles, draw calls, materials, texture size, estimated texture memory, file size, joints, morph targets and more. It ships presets for web, mobile, standalone VR, PC/console and Roblox, a CI-friendly CLI with exit codes and JSON output, and a small library API.

- **Zero runtime dependencies.** Parses the GLB container and image headers (PNG, JPEG, WebP, KTX2) itself; never decodes pixels or geometry, so it is fast on large files.
- **Counts what the scene actually draws.** Mesh instances and `EXT_mesh_gpu_instancing` are counted; meshes not in the default scene are not.
- **Works anywhere.** The core API takes bytes and runs in Node or the browser; `gltf-budget/node` adds file helpers.

```
$ npx gltf-budget models/ --preset roblox

FAIL models/scope.glb  (preset: roblox)
       triangles          33,254
  OVER largest mesh tris  33,254 / 20,000
       draw calls         3
       materials          3
       textures           2
  OVER max texture size   8192px / 1024px
       texture memory     682.67 MiB
       file size          1.64 MiB

  x mesh 0 "Mesh.002": triangles 33,254 exceeds budget 20,000
  x texture 0 "controls_Base_Color": 8192x8192 exceeds max texture size 1024
  x texture 1 "body_Base_Color": 8192x8192 exceeds max texture size 1024
```

## Why

`gltf-validator` checks that a file is *valid* glTF. `gltf-transform inspect` *prints* statistics. Neither tells you whether an asset fits the target you ship to, and neither fails a CI job when an artist exports an 8K texture or a 300k-triangle prop. `gltf-budget` is that check: a linter for asset weight.

## Install

```sh
npm install --save-dev gltf-budget
```

Requires Node 18.3 or newer for the CLI.

## CLI

```sh
gltf-budget <file|dir>... [options]
```

Directories are searched recursively for `.glb` and `.gltf` files.

```sh
# Use a preset
gltf-budget assets/ --preset web-mobile

# Preset plus your own overrides
gltf-budget hero.glb -p mobile-game --max-triangles 80000 --max-texture-size 1024

# No preset, just limits
gltf-budget props/ --max-draw-calls 4 --max-materials 2 --require-pot

# Machine-readable output for other tools
gltf-budget assets/ -p web-desktop --json > budget-report.json
```

| Option | Meaning |
| --- | --- |
| `-p, --preset <name>` | Start from a built-in preset |
| `-c, --config <file>` | JSON config (default: `./gltf-budget.config.json` if present) |
| `--max-triangles <n>` | Triangles drawn by the default scene, instances counted |
| `--max-triangles-per-mesh <n>` | Triangles in any one mesh |
| `--max-vertices <n>` | Vertices drawn by the default scene |
| `--max-draw-calls <n>` | Estimated draw calls (primitives x mesh nodes) |
| `--max-materials <n>` | Materials |
| `--max-textures <n>` | Images |
| `--max-texture-size <px>` | Largest texture width or height |
| `--max-texture-memory <MiB>` | Estimated GPU texture memory incl. mipmaps |
| `--max-file-size <MiB>` | Size of the `.glb`/`.gltf` file |
| `--max-nodes <n>` | Nodes |
| `--max-joints <n>` | Joints in any one skin |
| `--max-morph-targets <n>` | Morph targets on any primitive |
| `--max-animations <n>` | Animations |
| `--require-pot` | Texture width and height must be powers of two |
| `--disallow-extension <name>` | Fail if the asset uses this extension (repeatable) |
| `--json` | JSON output |
| `--verbose` | List every mesh and texture |
| `--warn-only` | Report, but exit 0 |
| `--strict` | Also fail when something could not be measured (e.g. a missing external texture) |
| `--no-color` | Plain output (`NO_COLOR` is honoured too) |
| `--list-presets` | Print presets and exit |

**Exit codes:** `0` every asset is within budget, `1` at least one is over, `2` usage error or unreadable file.

### Config file

`gltf-budget.config.json` in the working directory is picked up automatically:

```json
{
  "preset": "web-mobile",
  "budget": {
    "maxTriangles": 80000,
    "maxTextureSize": 1024,
    "disallowExtensions": ["KHR_materials_transmission"]
  }
}
```

Precedence: preset < config `budget` < command-line flags.

### GitHub Actions

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 20
- run: npx gltf-budget public/models --preset web-mobile
```

## Presets

Presets are **per-asset starting points** for a single hero asset (a character, vehicle or large prop), not official engine limits, except where noted. Every project is different: copy one into your config and tune it.

| Preset | Triangles | Draw calls | Materials | Max texture | Texture memory | Other |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `web-mobile` | 100k | 30 | 8 | 2048 | 64 MiB | file <= 5 MiB |
| `web-desktop` | 500k | 100 | 24 | 4096 | 256 MiB | file <= 25 MiB |
| `mobile-game` | 50k | 10 | 4 | 2048 | 48 MiB | power-of-two textures, <= 75 joints |
| `vr-standalone` | 75k | 15 | 4 | 2048 | 48 MiB | power-of-two textures |
| `pc-console` | 300k | 50 | 16 | 4096 | 512 MiB | power-of-two textures |
| `roblox` | 20k **per mesh** | | | 1024 | | Roblox Creator docs: meshes over 20k triangles are decimated on import; SurfaceAppearance (PBR) maps max 1024px. Plain textures may be up to 4096px, so use `--max-texture-size 4096` if you don't use PBR |

## Library

```ts
import { inspect, checkBudget, resolveBudget, formatResult } from "gltf-budget";

const bytes = new Uint8Array(await (await fetch("/model.glb")).arrayBuffer());
const stats = inspect(bytes);
console.log(stats.triangles, stats.drawCalls, stats.maxTextureSize);

const result = checkBudget(stats, resolveBudget("web-mobile", { maxTriangles: 60_000 }));
if (!result.pass) {
  for (const v of result.violations) console.error(v.rule, v.message);
}
console.log(formatResult("model.glb", result));
```

In Node, use the file helpers (external `.bin` buffers and images next to a `.gltf` are resolved automatically):

```ts
import { inspectFile, checkFile, findAssets } from "gltf-budget/node";

for (const file of findAssets(["assets"])) {
  const result = checkFile(file, "mobile-game");
  if (!result.pass) process.exitCode = 1;
}
```

For a `.gltf` with external resources outside Node, pass a resolver:

```ts
inspect(gltfText, { resolveUri: (uri) => myFiles.get(uri) });
```

### `AssetStats`

| Field | Meaning |
| --- | --- |
| `triangles`, `vertices` | Drawn by the default scene, every instance counted |
| `uniqueTriangles`, `uniqueVertices` | Every mesh counted once, used or not |
| `drawCalls` | One per primitive per mesh node; GPU-instanced nodes count once |
| `meshes`, `primitives`, `materials`, `textures`, `nodes`, `skins`, `animations` | Counts |
| `maxTextureSize` | Largest width or height of any readable texture |
| `textureGpuBytes` | Estimated GPU memory, see below |
| `maxJointsPerSkin`, `maxMorphTargets` | Largest values found |
| `extensionsUsed`, `extensionsRequired` | From the file |
| `meshList`, `textureList` | Per-mesh and per-texture details |
| `warnings` | What could not be measured |

## How things are measured

- **Triangles:** `TRIANGLES` = index (or vertex) count / 3, `TRIANGLE_STRIP` and `TRIANGLE_FAN` = count - 2, points and lines = 0. Counts come from accessor `count`, so Draco- and meshopt-compressed files are measured without decompression.
- **Draw calls:** an estimate. Engines may batch or split differently (static batching, multi-pass materials, shadows), but primitives x mesh nodes is the number artists can control.
- **Texture memory:** width x height x 4 bytes (RGBA8) x 4/3 for mipmaps. KTX2/Basis textures are assumed to transcode to a 1 byte/pixel block format. Texture sizes are read from file headers only.
- **Scene:** the default scene (`scene`, else the first scene, else all root nodes).

## Contributing

Bug reports and preset suggestions are welcome: [open an issue](https://github.com/rasmis1235/gltf-budget/issues). If a file is measured wrong, attach it (or a stripped-down copy) and the numbers you expected.

## License

MIT
