import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/**
 * Runtime loader for the Blender-built venue asset pack (tools/blender/build_venue_assets.py).
 *
 * The GLB ships geometry + baked ambient occlusion (COLOR_0) + foliage atlases. Every part gets a
 * calibrated three.js PBR material here so the look stays consistent with the rest of the arena and
 * per-instance colours (clothes, skin tones, laptop finishes, foliage hue) can vary across thousands
 * of instances in a single draw call per part.
 */

export type VenueAssetName =
  | 'person_seated'
  | 'person_standing'
  | 'person_tablet'
  | 'explorer'
  | 'chair'
  | 'table'
  | 'laptop'
  | 'workbench'
  | 'tree_spreading'
  | 'tree_columnar'
  | 'palm'
  | 'bus';

export interface VenueAssetPart {
  /** Part key, e.g. "top", "skin", "leaves". */
  part: string;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** True when the part should take a per-instance colour (InstancedMesh.setColorAt). */
  tintable: boolean;
  castShadow: boolean;
}

export interface VenueAssetLibrary {
  parts: (name: VenueAssetName) => VenueAssetPart[];
  /** Emissive materials that should follow the active lighting mood. */
  emissive: {
    laptopScreen: THREE.MeshStandardMaterial;
    busHeadlights: THREE.MeshStandardMaterial;
    busTaillights: THREE.MeshStandardMaterial;
  };
  dispose: () => void;
}

export const VENUE_ASSET_URL = `${import.meta.env.BASE_URL ?? '/'}models/venue_assets.glb`;

function createLaptopScreenTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 160;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  // Dark IDE: sidebar, tab bar, syntax-coloured code lines, terminal strip
  ctx.fillStyle = '#0E1621';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#152131';
  ctx.fillRect(0, 0, 46, h);
  ctx.fillStyle = '#1B2A3D';
  ctx.fillRect(46, 0, w - 46, 12);
  ctx.fillStyle = '#26384F';
  ctx.fillRect(50, 2, 40, 10);
  let seed = 77;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const palette = ['#7DD3FC', '#C4B5FD', '#86EFAC', '#FDE68A', '#F9A8D4', '#E2E8F0', '#94A3B8'];
  for (let line = 0; line < 13; line++) {
    let x = 56 + (line % 4 === 0 ? 0 : 8 + Math.floor(rand() * 3) * 8);
    const y = 18 + line * 8;
    const tokens = 2 + Math.floor(rand() * 5);
    for (let t = 0; t < tokens && x < w - 10; t++) {
      const len = 8 + Math.floor(rand() * 30);
      ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
      ctx.fillRect(x, y, len, 3);
      x += len + 5;
    }
  }
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = i === 3 ? '#38BDF8' : '#3B4E66';
    ctx.fillRect(6, 18 + i * 9, 26 + ((i * 7) % 10), 3);
  }
  ctx.fillStyle = '#0A1019';
  ctx.fillRect(46, 126, w - 46, h - 126);
  ctx.fillStyle = '#34D399';
  ctx.fillRect(52, 132, 60, 3);
  ctx.fillStyle = '#64748B';
  ctx.fillRect(52, 140, 110, 3);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Loads and prepares the venue asset pack. Resolves with null when the pack is unavailable
 * (offline, blocked) so callers simply keep the procedural fallback geometry.
 */
export async function loadVenueAssets(maxAnisotropy: number): Promise<VenueAssetLibrary | null> {
  let gltf: Awaited<ReturnType<GLTFLoader['loadAsync']>>;
  try {
    gltf = await new GLTFLoader().loadAsync(VENUE_ASSET_URL);
  } catch {
    return null;
  }

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const keep = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Shared calibrated PBR materials (vertexColors carries baked Cycles AO)
  const std = (params: THREE.MeshStandardMaterialParameters) =>
    keep(new THREE.MeshStandardMaterial({ vertexColors: true, ...params }));

  const cloth = std({ color: 0xffffff, roughness: 0.88, metalness: 0 });
  const denim = std({ color: 0xffffff, roughness: 0.92, metalness: 0 });
  const skin = keep(
    new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      color: 0xffffff,
      roughness: 0.52,
      metalness: 0,
      sheen: 0.35,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0xffb59a),
    })
  );
  const hair = std({ color: 0x15100c, roughness: 0.55, metalness: 0 });
  const shoes = std({ color: 0xffffff, roughness: 0.62, metalness: 0 });
  const tablet = std({ color: 0x111317, roughness: 0.25, metalness: 0.4 });
  const backpack = std({ color: 0x1a1f27, roughness: 0.68, metalness: 0.05 });

  const chairShell = std({ color: 0x23262c, roughness: 0.42, metalness: 0 });
  const chrome = std({ color: 0xd9dde2, roughness: 0.22, metalness: 1 });
  const tableTop = keep(
    new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      color: 0xe9e8e4,
      roughness: 0.38,
      metalness: 0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.35,
    })
  );
  const skirt = keep(
    new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      color: 0x101318,
      roughness: 0.95,
      metalness: 0,
      sheen: 1,
      sheenRoughness: 0.5,
      sheenColor: new THREE.Color(0x3a4150),
    })
  );
  const darkMetal = std({ color: 0x2a2d31, roughness: 0.38, metalness: 0.85 });
  const plastic = std({ color: 0x1a1c20, roughness: 0.5, metalness: 0 });

  const laptopBody = std({ color: 0xffffff, roughness: 0.34, metalness: 0.9 });
  const keys = std({ color: 0x0c0d10, roughness: 0.62, metalness: 0 });
  const screenTex = createLaptopScreenTexture(maxAnisotropy);
  textures.push(screenTex);
  const laptopScreen = keep(
    new THREE.MeshStandardMaterial({
      color: 0x0a0f16,
      map: screenTex,
      emissive: 0xffffff,
      emissiveMap: screenTex,
      emissiveIntensity: 1.2,
      roughness: 0.18,
      metalness: 0,
    })
  );

  const esdMat = std({ color: 0x1f5d47, roughness: 0.72, metalness: 0 });
  const benchSteel = std({ color: 0x9aa2ab, roughness: 0.4, metalness: 0.85 });
  const gear = std({ color: 0x2a2f37, roughness: 0.45, metalness: 0.2 });

  const bark = std({ color: 0x5b4a3c, roughness: 0.95, metalness: 0 });
  const palmTrunk = std({ color: 0x8a7a64, roughness: 0.96, metalness: 0 });

  const busPaint = keep(
    new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      color: 0xf2b705,
      roughness: 0.34,
      metalness: 0.05,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
    })
  );
  const busGlass = keep(
    new THREE.MeshPhysicalMaterial({
      color: 0x0b1016,
      roughness: 0.04,
      metalness: 0,
      ior: 1.52,
      specularIntensity: 1,
    })
  );
  const busTrim = std({ color: 0x111214, roughness: 0.6, metalness: 0 });
  const tire = std({ color: 0x161616, roughness: 0.88, metalness: 0 });
  const hub = std({ color: 0xc8ccd1, roughness: 0.3, metalness: 1 });
  const busHeadlights = keep(
    new THREE.MeshStandardMaterial({ color: 0xfff7e6, emissive: 0xfff1d6, emissiveIntensity: 0.4, roughness: 0.1 })
  );
  const busTaillights = keep(
    new THREE.MeshStandardMaterial({ color: 0x8b0d0d, emissive: 0xff2a1a, emissiveIntensity: 0.3, roughness: 0.2 })
  );

  const foliageFromGltf = (source: THREE.Material | undefined, roughness: number) => {
    const src = source as THREE.MeshStandardMaterial | undefined;
    const map = src?.map ?? null;
    if (map) {
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = Math.min(4, maxAnisotropy);
      textures.push(map);
    }
    return keep(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        color: 0xffffff,
        map,
        alphaTest: 0.42,
        // Cards are pre-duplicated with reversed winding in Blender; single-sided keeps canopy normals intact
        side: THREE.FrontSide,
        shadowSide: THREE.DoubleSide,
        roughness,
        metalness: 0,
      })
    );
  };

  const table: Record<string, { mat: THREE.Material | 'foliage'; tint?: boolean; shadow?: boolean }> = {
    'person__top': { mat: cloth, tint: true },
    'person__bottom': { mat: denim, tint: true },
    'person__skin': { mat: skin, tint: true },
    'person__hair': { mat: hair },
    'person__shoes': { mat: shoes, tint: true },
    'person__prop': { mat: tablet },
    'explorer__torso': { mat: cloth, tint: true },
    'explorer__hips': { mat: denim, tint: true },
    'explorer__legL': { mat: denim, tint: true },
    'explorer__legR': { mat: denim, tint: true },
    'explorer__shoeL': { mat: shoes, tint: true },
    'explorer__shoeR': { mat: shoes, tint: true },
    'explorer__armL': { mat: cloth, tint: true },
    'explorer__armR': { mat: cloth, tint: true },
    'explorer__handL': { mat: skin, tint: true },
    'explorer__handR': { mat: skin, tint: true },
    'explorer__head': { mat: skin, tint: true },
    'explorer__hair': { mat: hair },
    'explorer__pack': { mat: backpack },
    'chair__shell': { mat: chairShell, tint: true },
    'chair__frame': { mat: chrome },
    'table__top': { mat: tableTop },
    'table__skirt': { mat: skirt },
    'table__base': { mat: darkMetal },
    'table__hub': { mat: plastic },
    'laptop__body': { mat: laptopBody, tint: true },
    'laptop__keys': { mat: keys },
    'laptop__screen': { mat: laptopScreen, shadow: false },
    'workbench__top': { mat: esdMat },
    'workbench__frame': { mat: benchSteel },
    'workbench__gear': { mat: gear },
    'tree__bark': { mat: bark },
    'tree__leaves': { mat: 'foliage', tint: true },
    'palm__trunk': { mat: palmTrunk },
    'palm__fronds': { mat: 'foliage', tint: true },
    'bus__paint': { mat: busPaint },
    'bus__glass': { mat: busGlass },
    'bus__trim': { mat: busTrim },
    'bus__tires': { mat: tire },
    'bus__hubs': { mat: hub },
    'bus__headlights': { mat: busHeadlights, shadow: false },
    'bus__taillights': { mat: busTaillights, shadow: false },
  };

  const byAsset = new Map<string, VenueAssetPart[]>();
  const foliageCache = new Map<string, THREE.Material>();

  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const [assetName, part] = mesh.name.split('__');
    if (!assetName || !part) return;

    const family = assetName.startsWith('person')
      ? 'person'
      : assetName.startsWith('tree')
        ? 'tree'
        : assetName;
    const spec = table[`${family}__${part}`];
    if (!spec) return;

    // Bake the node transform (relative to its asset root) into the geometry
    const geometry = mesh.geometry.clone();
    const parent = mesh.parent;
    const rel = new THREE.Matrix4();
    if (parent) rel.copy(parent.matrixWorld).invert().multiply(mesh.matrixWorld);
    else rel.copy(mesh.matrixWorld);
    geometry.applyMatrix4(rel);
    if (!geometry.attributes.color) {
      // Parts without baked AO still need a white vertex colour for vertexColors materials
      const count = geometry.attributes.position.count;
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3));
    }
    geometry.computeBoundingSphere();
    geometries.push(geometry);

    let material: THREE.Material;
    if (spec.mat === 'foliage') {
      const key = `${assetName}:${part}`;
      material = foliageCache.get(key) ?? foliageFromGltf(mesh.material as THREE.Material, part === 'fronds' ? 0.68 : 0.78);
      foliageCache.set(key, material);
    } else {
      material = spec.mat;
    }

    const list = byAsset.get(assetName) ?? [];
    list.push({
      part,
      geometry,
      material,
      tintable: Boolean(spec.tint),
      castShadow: spec.shadow !== false,
    });
    byAsset.set(assetName, list);
  });

  // Release the GLB's own (unused) materials and geometries
  gltf.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((m) => {
      if (!materials.includes(m)) m.dispose();
    });
  });

  if (!byAsset.has('person_seated') || !byAsset.has('chair')) return null;

  return {
    parts: (name) => byAsset.get(name) ?? [],
    emissive: { laptopScreen, busHeadlights, busTaillights },
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    },
  };
}

/**
 * Creates one InstancedMesh per asset part (shared instance matrices) and returns them grouped.
 * `colorFor(part, index)` supplies per-instance tints for tintable parts.
 */
export function instantiateAsset(
  lib: VenueAssetLibrary,
  name: VenueAssetName,
  matrices: THREE.Matrix4[],
  colorFor: ((part: string, index: number, out: THREE.Color) => void) | null,
  options: { castShadow?: boolean; receiveShadow?: boolean } = {}
): THREE.Group {
  const group = new THREE.Group();
  group.name = `Instanced_${name}`;
  const parts = lib.parts(name);
  const tmp = new THREE.Color();
  for (const p of parts) {
    const inst = new THREE.InstancedMesh(p.geometry, p.material, matrices.length);
    inst.name = `${name}__${p.part}`;
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]);
      if (p.tintable && colorFor) {
        tmp.setRGB(1, 1, 1);
        colorFor(p.part, i, tmp);
        inst.setColorAt(i, tmp);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.castShadow = (options.castShadow ?? true) && p.castShadow;
    inst.receiveShadow = options.receiveShadow ?? true;
    inst.computeBoundingSphere();
    inst.computeBoundingBox();
    group.add(inst);
  }
  return group;
}
