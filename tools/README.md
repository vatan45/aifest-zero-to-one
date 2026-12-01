# 3D arena asset toolchain

The photoreal look of the Zero to One 3D arena comes from three generated asset sets plus the
runtime pipeline in `src/scene3d/`. Everything here is reproducible from source.

| Output | Generator | Used by |
| --- | --- | --- |
| `public/textures/<set>/{albedo,normal,orm}.webp` | `tools/texturegen/generate_pbr_textures.py` | `realismKit.loadPbrSet` (ground, carpet, membrane, aluminium) |
| `public/textures/macro/variation.webp` | same | `realismKit.addMacroVariation` (breaks tiling from the air) |
| `tools/blender/textures/*.png` (leaf/palm atlases) | same | embedded into the GLB by the Blender builder |
| `public/models/venue_assets.glb` | `tools/blender/build_venue_assets.py` | `venueAssets.loadVenueAssets` (crowd, chairs, tables, laptops, workbenches, trees, palms, buses, explorers) |
| `public/hdri/*.hdr` | CC0 Poly Haven HDRIs (`venice_sunset`, `quarry_01`, `moonless_golf`, 1k) | `skyEnvironment` image-based lighting |

## Regenerating

Both scripts need Python 3.13 with `numpy`, `scipy`, `pillow`; the Blender builder also needs
Blender's Python module (`pip install bpy==5.3.0`) or a Blender install.

```bash
python tools/texturegen/generate_pbr_textures.py
```

```bash
python tools/blender/build_venue_assets.py
```

(or `blender -b -P tools/blender/build_venue_assets.py`)

Run the texture generator first: the Blender builder embeds the foliage atlases it writes.

## How the pieces fit

- **Textures** are synthesised in the frequency domain (FFT spectral noise) and with periodic
  Voronoi cells, so every map tiles seamlessly. ORM maps pack AO/roughness/metalness in R/G/B
  (glTF layout), which three.js reads directly via `aoMap`/`roughnessMap`/`metalnessMap`.
- **Blender assets** are modelled procedurally (lofted limbs and torsos, lathe tables, bevelled
  boxes, foliage cards with outward "canopy" normals), then Cycles bakes ambient occlusion into
  vertex colours. Each asset is an Empty `asset_<name>` with child meshes `<name>__<part>`; the
  three.js side assigns calibrated PBR materials per part and instances them (one draw call per
  part, per-instance clothing / skin / foliage tints).
- **Rendering** (`renderPipeline.ts`): HDR + MSAA scene pass → GTAO ambient occlusion that reuses
  the scene depth buffer → bloom on emissives → AgX tone mapping → lens/grade pass. Quality tiers
  (Cinematic / Balanced / Fast) are selectable in the viewer's *Light & Roof* panel. Software
  WebGL keeps the lightweight direct-render path.
- **Sky & lighting** (`skyEnvironment.ts`, `buildArenaScene.ts`): Preetham sky with clouds by day
  and stars / moon / light pollution at night; HDRI IBL with the sun clamped out (the shadow-casting
  directional light is the only sun); downward high-bay spot lights plus a baked floor light-pool
  map for night; facade glass reflectivity and lit-window emission derived from the A3 elevation
  canvases.
