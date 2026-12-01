import * as THREE from 'three';
import { TrackDepartment } from '../utils/hackathonModel';
import {
  ARENA_OUTER_POLYGON_CAD,
  FT_TO_M,
  LIGHTING_MOODS,
  LightingMoodId,
  OverlayModeId,
  RoofModeId,
  STAGE_POLYGON_CAD,
  cadSizeToWorld,
  cadToWorld,
  generateArenaRoleFigures,
  generateWorldPods,
} from './arenaLayoutMath';
import { ProceduralTexturePack } from './proceduralTextures';
import { createSkyEnvironment } from './skyEnvironment';
import {
  LightPool,
  addMacroVariation,
  applyWorldUVs,
  createBoxTrussGeometry,
  createIBeamGeometry,
  createLightPoolMap,
  createVolumetricBeamMaterial,
  deriveFacadeMaps,
  loadMacroVariation,
  loadPbrSet,
} from './realismKit';
import { VenueAssetLibrary, instantiateAsset } from './venueAssets';
import {
  GUEST_HOUSE_FLOORS,
  GUEST_HOUSE_FLOOR_HEIGHT_M,
  createGuestHouseFacadeTexture,
  createGuestHouseSignTexture,
} from './guestHouse';
import {
  ExplorerAreaConfig,
  ExplorerAreaId,
  buildExplorerAreas,
} from './explorerAreas';

export interface ArenaSceneHandles {
  root: THREE.Group;
  interactables: THREE.Object3D[];
  explorerAreas: ExplorerAreaConfig[];
  applyLightingMood: (moodId: LightingMoodId) => void;
  applyRoofMode: (roofMode: RoofModeId) => void;
  applyOverlayMode: (overlayMode: OverlayModeId) => void;
  setSelectedTrack: (trackId: string | null) => void;
  updateExplorerCharacter: (
    areaId: ExplorerAreaId,
    x: number,
    z: number,
    facingYawRad: number,
    walkCyclePhase: number,
    isMoving: boolean
  ) => void;
  setActiveExplorerArea: (areaId: ExplorerAreaId | null) => void;
  setExplorerVisibility: (areaId: ExplorerAreaId | null, hiddenInFpp: boolean) => void;
  updateHologramState: (
    activeHologramId: ExplorerAreaId | null,
    lookAtPos: { x: number; z: number },
    elapsedSec: number,
    instant?: boolean
  ) => void;
  /** Swaps procedural placeholders for the Blender-built crowd, furniture, trees and buses. */
  attachVenueAssets: (lib: VenueAssetLibrary) => void;
  /** Re-renders the (static, on-demand) sun shadow map at the given resolution. */
  setShadowMapSize: (size: number) => void;
  dispose: () => void;
}

export interface ArenaSceneOptions {
  /** Called whenever an async resource (texture, HDRI) finishes loading and a re-render is needed. */
  onAsyncChange?: () => void;
}

/**
 * Helper: creates an extruded vertical slab from 2D CAD feet coordinates (x, y)
 * mapped onto Three.js XZ plane with bottom sitting at y = 0.
 */
function createCadPolygonExtrude(
  pointsCad: Array<[number, number]>,
  heightMeters: number
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  pointsCad.forEach(([cx, cy], idx) => {
    const w = cadToWorld(cx, cy, 0);
    // Shape is defined in XY and then rotated -PI/2 around X -> (x, y) becomes (x, 0, -y)
    if (idx === 0) shape.moveTo(w.x, -w.z);
    else shape.lineTo(w.x, -w.z);
  });
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: heightMeters,
    bevelEnabled: false,
    curveSegments: 4,
  });
  geom.rotateX(-Math.PI / 2);
  return geom;
}

/**
 * Builds the complete, photorealistic, composite 3D Bus Parking Hackathon Arena
 * for Chandigarh University's 6,200+ participant Zero to One AI Fest Flagship.
 */
export function buildArenaScene(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  tracks: TrackDepartment[],
  textures: ProceduralTexturePack,
  isSoftwareGl: boolean,
  options: ArenaSceneOptions = {}
): ArenaSceneHandles {
  const notifyAsync = () => {
    renderer.shadowMap.needsUpdate = true;
    options.onAsyncChange?.();
  };
  const root = new THREE.Group();
  root.name = 'ZeroToOneArenaRoot';
  scene.add(root);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const extraTextures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const interactables: THREE.Object3D[] = [];

  // ---------------------------------------------------------------------------
  // 1. SKY DOME & THREE-POINT ARCHITECTURAL LIGHTING RIG
  // ---------------------------------------------------------------------------
  // Physically based Preetham sky (clouds by day, stars/moon/light-pollution at night) + HDRI IBL
  const skyEnv = createSkyEnvironment(scene, renderer, notifyAsync);

  const hemiLight = new THREE.HemisphereLight(0x9ec5e8, 0x5c4b3b, 0.95);
  hemiLight.position.set(0, 120, 0);
  scene.add(hemiLight);

  // Static scene: the sun shadow map is re-rendered only when lighting/geometry changes
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const sunLight = new THREE.DirectionalLight(0xffc88a, 2.35);
  sunLight.position.set(-135, 68, 95);
  sunLight.castShadow = !isSoftwareGl;
  if (!isSoftwareGl) {
    sunLight.shadow.mapSize.width = 4096;
    sunLight.shadow.mapSize.height = 4096;
    sunLight.shadow.camera.near = 20;
    sunLight.shadow.camera.far = 520;
    const d = 180;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.00035;
    sunLight.shadow.normalBias = 0.045;
    sunLight.shadow.radius = 2.2;
    // Residual light in shadow ~ diffuse transmission through the PVC roof membrane & skylight
    sunLight.shadow.intensity = 0.9;
  }
  sunLight.target.position.set(5, 0, -35);
  scene.add(sunLight, sunLight.target);

  const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.65);
  rimLight.position.set(140, 55, -120);
  scene.add(rimLight);

  // Stage LED spill (teal/cobalt wash from the 24.5 m LED wall)
  const stageCenterW = cadToWorld(82, 412, 9);
  const stageGlowLight = new THREE.PointLight(0x2dd4bf, 18, 65, 1.4);
  stageGlowLight.position.set(stageCenterW.x + 8, 9.5, stageCenterW.z - 6);
  scene.add(stageGlowLight);

  // Interior high-bay illumination: one broad overhead fill per hall bay (soft falloff, no shadows)
  const interiorBays: Array<{ cad: [number, number]; range: number; weight: number }> = [
    { cad: [100, 70], range: 62, weight: 1.0 },
    { cad: [100, 215], range: 62, weight: 1.0 },
    { cad: [250, 360], range: 58, weight: 0.95 },
    { cad: [250, 480], range: 58, weight: 0.95 },
    { cad: [390, 360], range: 58, weight: 0.95 },
    { cad: [390, 480], range: 58, weight: 0.95 },
    { cad: [520, 510], range: 48, weight: 0.9 },
  ];
  const interiorLights = interiorBays.map((bay) => {
    // Downward-only (like real high-bay optics) so the roof membrane is not lit from inside
    const w = cadToWorld(bay.cad[0], bay.cad[1], 12.6);
    const light = new THREE.SpotLight(0xfff1de, 1, bay.range, 1.25, 1.0, 0.55);
    light.position.set(w.x, 12.6, w.z);
    light.target.position.set(w.x, 0, w.z);
    light.userData.weight = bay.weight;
    scene.add(light, light.target);
    return light;
  });

  // Warm front-of-house key light on the speaker podium & panel (from the FOH truss)
  const stageKey = new THREE.SpotLight(0xfff0dc, 0, 70, 0.32, 0.55, 1.2);
  const stageKeyPos = cadToWorld(150, 330, 15);
  stageKey.position.set(stageKeyPos.x, 15, stageKeyPos.z);
  const stageKeyTarget = cadToWorld(58, 420, 2.5);
  stageKey.target.position.set(stageKeyTarget.x, 2.5, stageKeyTarget.z);
  scene.add(stageKey, stageKey.target);

  // ---------------------------------------------------------------------------
  // 2. SHARED PBR MATERIAL LIBRARY (Calibrated Roughness / Metalness Contrast)
  // ---------------------------------------------------------------------------
  const loadedTextures: THREE.Texture[] = [];
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const pbrAsphalt = loadPbrSet('asphalt', maxAniso, notifyAsync, loadedTextures);
  const pbrConcrete = loadPbrSet('concrete', maxAniso, notifyAsync, loadedTextures);
  const pbrGrass = loadPbrSet('grass', maxAniso, notifyAsync, loadedTextures);
  const pbrCarpet = loadPbrSet('carpet', maxAniso, notifyAsync, loadedTextures);
  const pbrPavers = loadPbrSet('pavers', maxAniso, notifyAsync, loadedTextures);
  const pbrMetal = loadPbrSet('metal', maxAniso, notifyAsync, loadedTextures);
  const pbrMembrane = loadPbrSet('membrane', maxAniso, notifyAsync, loadedTextures);
  const macroTex = loadMacroVariation(maxAniso, notifyAsync, loadedTextures);

  // World-space bounds of the baked night light-pool map (arena + aprons + adjacent roads)
  const lightmapBounds = { minX: -112, minZ: -122, sizeX: 236, sizeZ: 228 };

  const pbr = (set: { map: THREE.Texture; normalMap: THREE.Texture; orm: THREE.Texture }, normalScale = 1) => ({
    map: set.map,
    normalMap: set.normalMap,
    normalScale: new THREE.Vector2(normalScale, normalScale),
    roughnessMap: set.orm,
    aoMap: set.orm,
    aoMapIntensity: 0.85,
  });

  const matCampusGrass = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xe8efe0, roughness: 1, metalness: 0, ...pbr(pbrGrass, 0.9) })
  );
  addMacroVariation(matCampusGrass, macroTex, 160, 0.95, new THREE.Color(1.18, 1.06, 0.62));
  const matAsphalt = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, ...pbr(pbrAsphalt, 1.1) })
  );
  addMacroVariation(matAsphalt, macroTex, 90, 0.55);
  const matArenaConcrete = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf2f1ec, roughness: 1, metalness: 0, ...pbr(pbrConcrete, 0.8) })
  );
  addMacroVariation(matArenaConcrete, macroTex, 70, 0.45);
  const matPlazaPavers = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, ...pbr(pbrPavers, 1.0) })
  );
  addMacroVariation(matPlazaPavers, macroTex, 50, 0.4);
  // Light-grey needle-punch aisle carpet on the promenades
  const matPromenadeStone = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x8f969e, roughness: 1, metalness: 0, ...pbr(pbrCarpet, 0.7) })
  );
  // Satin anodised aluminium (box trusses, stanchions)
  const matSteelTruss = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe4e8ec,
      roughness: 1,
      metalness: 1,
      roughnessMap: pbrMetal.orm,
      normalMap: pbrMetal.normalMap,
      normalScale: new THREE.Vector2(0.25, 0.25),
    })
  );
  // Black powder-coated steel / ABS (counters, cabinets, speaker boxes)
  const matDarkSteel = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1d22,
      roughness: 0.55,
      metalness: 0.35,
    })
  );
  // White high-pressure-laminate event counters with dark kick plates
  const matCounterWhite = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xe9e8e4,
      roughness: 0.32,
      metalness: 0,
      clearcoat: 0.3,
      clearcoatRoughness: 0.4,
    })
  );
  // Painted structural steel (portal frames)
  const matStructuralSteel = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.48, metalness: 0.55 })
  );
  const matKerb = trackMat(new THREE.MeshStandardMaterial({ color: 0xb9b6ae, roughness: 0.85, metalness: 0 }));
  const matRoadPaint = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe9e7df,
      roughness: 0.62,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
  );
  const matRoadPaintYellow = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd6a21e,
      roughness: 0.62,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
  );
  const matStageDeck = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x161d29,
      roughness: 0.56,
      metalness: 0.22,
    })
  );
  const matRoofMembrane = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: pbrMembrane.map,
      normalMap: pbrMembrane.normalMap,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 1,
      roughnessMap: pbrMembrane.orm,
      metalness: 0,
      sheen: 0.4,
      sheenRoughness: 0.7,
      sheenColor: new THREE.Color(0xffffff),
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
      emissive: 0xfff1df,
      emissiveIntensity: 0,
    })
  );
  const matGlassCabin = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xc9dde8,
      roughness: 0.04,
      metalness: 0,
      ior: 1.52,
      specularIntensity: 1,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
    })
  );
  const matWarmInterior = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8c7b69,
      emissive: 0xffc98a,
      emissiveIntensity: 0.38,
      roughness: 0.85,
    })
  );
  const matLedAccentTeal = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x0d9488,
      emissiveIntensity: 0.9,
      roughness: 0.25,
      metalness: 0.1,
    })
  );
  const matLedAccentBlue = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      emissive: 0x2563eb,
      emissiveIntensity: 0.85,
      roughness: 0.25,
      metalness: 0.1,
    })
  );

  // ---------------------------------------------------------------------------
  // 3. EXTENDED CHANDIGARH UNIVERSITY CAMPUS TERRAIN, ROADS & BUS LANE
  // ---------------------------------------------------------------------------
  const campusTerrain = new THREE.Mesh(
    trackGeo(new THREE.PlaneGeometry(760, 760, 1, 1)),
    matCampusGrass
  );
  campusTerrain.rotation.x = -Math.PI / 2;
  campusTerrain.position.y = -0.05;
  campusTerrain.receiveShadow = true;
  root.add(campusTerrain);
  applyWorldUVs(campusTerrain, 5, lightmapBounds);

  const groundMeshes: THREE.Mesh[] = [campusTerrain];
  const addRoad = (cadX: number, cadY: number, w: number, d: number) => {
    const pos = cadToWorld(cadX, cadY, 0.01);
    const road = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(w, d)), matAsphalt);
    road.rotation.x = -Math.PI / 2;
    road.position.set(pos.x, 0.01, pos.z);
    road.receiveShadow = true;
    root.add(road);
    applyWorldUVs(road, 4, lightmapBounds);
    groundMeshes.push(road);
    // Raised concrete kerbs along both long edges
    const alongZ = d > w;
    const len = alongZ ? d : w;
    for (const side of [-1, 1]) {
      const kerb = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(alongZ ? 0.3 : len, 0.16, alongZ ? len : 0.3)), matKerb);
      kerb.position.set(
        pos.x + (alongZ ? side * (w / 2 + 0.15) : 0),
        0.08,
        pos.z + (alongZ ? 0 : side * (d / 2 + 0.15))
      );
      kerb.receiveShadow = true;
      kerb.castShadow = !isSoftwareGl;
      root.add(kerb);
    }
    return { pos, alongZ, len, w, d };
  };

  // Painted markings: solid edge lines, dashed centre line, optional zebra crossing
  const paintLine = (x: number, z: number, lx: number, lz: number, mat = matRoadPaint) => {
    const m = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(lx, lz)), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.022, z);
    m.receiveShadow = true;
    root.add(m);
  };
  const markRoad = (r: ReturnType<typeof addRoad>, zebraAt?: number) => {
    const { pos, alongZ, len, w, d } = r;
    const halfW = (alongZ ? w : d) / 2 - 0.45;
    for (const side of [-1, 1]) {
      if (alongZ) paintLine(pos.x + side * halfW, pos.z, 0.15, len - 1);
      else paintLine(pos.x, pos.z + side * halfW, len - 1, 0.15);
    }
    for (let t = -len / 2 + 2; t < len / 2 - 3; t += 6) {
      if (alongZ) paintLine(pos.x, pos.z + t + 1.5, 0.14, 3, matRoadPaintYellow);
      else paintLine(pos.x + t + 1.5, pos.z, 3, 0.14, matRoadPaintYellow);
    }
    if (zebraAt !== undefined) {
      for (let k = -6; k <= 6; k++) {
        if (alongZ) paintLine(pos.x + k * 1.0, pos.z + zebraAt, 0.5, 4);
        else paintLine(pos.x + zebraAt + k * 1.0, pos.z, 0.5, 4);
      }
    }
  };

  // West Chandigarh University Bus Parking Lane (matches yellow buses on left of Fig. 1)
  const busRoad = addRoad(-55, 290, 34, 240);
  markRoad(busRoad);
  // Angled bus bay dividers along the western parking strip
  for (let bz = -110; bz <= 110; bz += 14) {
    paintLine(busRoad.pos.x - 13.2, busRoad.pos.z + bz, 6.5, 0.14);
  }
  // South Arrival Avenue & Check-In Plaza Apron
  const southRoad = addRoad(260, 610, 260, 42);
  markRoad(southRoad);
  // North Entry Access Road (Gate A)
  const northRoad = addRoad(100, -52, 92, 32);
  markRoad(northRoad);
  // Zebra crossing from the bus bays straight across the bus lane to the Gate A arrival plaza
  const gateCrossZ = cadToWorld(0, -27, 0).z;
  for (let cx = -15.5; cx <= 15.5; cx += 1.0) {
    paintLine(busRoad.pos.x + cx, gateCrossZ, 0.5, 4.2);
  }

  // Interlocking-paver arrival plaza outside the single entry, Gate A
  const addPlaza = (cadX: number, cadY: number, w: number, d: number) => {
    const pos = cadToWorld(cadX, cadY, 0.03);
    const plaza = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, 0.06, d)), matPlazaPavers);
    plaza.position.set(pos.x, 0.03, pos.z);
    plaza.receiveShadow = true;
    root.add(plaza);
    applyWorldUVs(plaza, 3.2, lightmapBounds);
    groundMeshes.push(plaza);
  };
  // Single arrival plaza at Gate A (north-west corner of the North Wing, beside the bus bays)
  addPlaza(50, -24, 30, 12);

  // ---------------------------------------------------------------------------
  // 4. EXACT 1:1 L-SHAPED BUS PARKING ARENA PLINTH & PROMENADES
  // ---------------------------------------------------------------------------
  const arenaPlinth = new THREE.Mesh(
    trackGeo(createCadPolygonExtrude(ARENA_OUTER_POLYGON_CAD, 0.14)),
    matArenaConcrete
  );
  arenaPlinth.receiveShadow = true;
  root.add(arenaPlinth);
  applyWorldUVs(arenaPlinth, 6.1, lightmapBounds);
  groundMeshes.push(arenaPlinth);

  // 28 ft North Central Promenade (CAD x=78..106, y=4..300)
  const northPromPos = cadToWorld(92, 152, 0.17);
  const northPromSize = cadSizeToWorld(28, 296);
  const northPromMesh = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(northPromSize.w, 0.04, northPromSize.d)),
    matPromenadeStone
  );
  northPromMesh.position.set(northPromPos.x, 0.17, northPromPos.z);
  northPromMesh.receiveShadow = true;
  root.add(northPromMesh);
  applyWorldUVs(northPromMesh, 2, lightmapBounds);
  groundMeshes.push(northPromMesh);

  // 18 ft Main East-West Sponsor Promenade (CAD x=202..448, y=420..436)
  const ewPromPos = cadToWorld(325, 428, 0.17);
  const ewPromSize = cadSizeToWorld(246, 16);
  const ewPromMesh = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(ewPromSize.w, 0.04, ewPromSize.d)),
    matPromenadeStone
  );
  ewPromMesh.position.set(ewPromPos.x, 0.17, ewPromPos.z);
  ewPromMesh.receiveShadow = true;
  root.add(ewPromMesh);
  applyWorldUVs(ewPromMesh, 2, lightmapBounds);
  groundMeshes.push(ewPromMesh);

  // ---------------------------------------------------------------------------
  // 5. CHANDIGARH UNIVERSITY ACADEMIC BLOCK A3 — REAL-VENUE ARCHITECTURAL LANDMARKS
  // ---------------------------------------------------------------------------
  const matCuConcreteWhite = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xeef1f3,
      emissive: 0xffe9cf,
      emissiveIntensity: 0,
      roughness: 0.78,
      metalness: 0,
    })
  );

  // Facade materials: albedo from the measured CU A3 elevation canvases; glass panes get a
  // near-mirror roughness (reflecting the sky/HDRI) and, at night, a per-room lit-window emissive.
  const facadeMaps: Array<{ mat: THREE.MeshStandardMaterial; night: THREE.Texture | null }> = [];
  const createFacadeMaterial = (tex: THREE.Texture, seed: number) => {
    const derived = deriveFacadeMaps(tex, seed);
    if (derived) extraTextures.push(derived.roughness, derived.nightEmissive);
    const mat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: tex,
        roughness: 1,
        roughnessMap: derived?.roughness ?? null,
        metalness: 0,
        emissive: 0xffffff,
        emissiveMap: derived?.nightEmissive ?? null,
        emissiveIntensity: 0,
        envMapIntensity: 1.15,
      })
    );
    facadeMaps.push({ mat, night: derived?.nightEmissive ?? null });
    return mat;
  };
  const matCuA3Front = createFacadeMaterial(textures.cuA3MainFacade, 11);
  const matCuA3Side = createFacadeMaterial(textures.cuA3SideFacade, 23);
  const matCuA3Overhang = createFacadeMaterial(textures.cuA3OverhangBand, 37);
  const matBuildingWall = createFacadeMaterial(textures.buildingFacade, 53);
  const matRoofConcrete = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc3c6c8,
      roughness: 0.92,
      metalness: 0,
    })
  );
  const matCuRoofSign = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.cuUniversityRooftopSign,
      emissive: 0xffffff,
      emissiveMap: textures.cuUniversityRooftopSign,
      emissiveIntensity: 1.25,
      roughness: 0.25,
      metalness: 0.18,
    })
  );
  const matCuA3Plaque = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.cuAcademicBlockA3Sign,
      emissive: 0xffffff,
      emissiveMap: textures.cuAcademicBlockA3Sign,
      emissiveIntensity: 0.9,
      roughness: 0.3,
      metalness: 0.1,
    })
  );
  const matCuMural = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.cuEntranceMural,
      emissive: 0xffffff,
      emissiveMap: textures.cuEntranceMural,
      emissiveIntensity: 0.38,
      roughness: 0.55,
      metalness: 0.05,
    })
  );
  const matCuCafeRed = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb91c1c,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.28,
      roughness: 0.65,
      metalness: 0.08,
    })
  );
  const matCuCafeSign = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.cuCafeSign,
      emissive: 0xffffff,
      emissiveMap: textures.cuCafeSign,
      emissiveIntensity: 0.85,
      roughness: 0.3,
      metalness: 0.1,
    })
  );
  const matCuTankBlack = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x182028, roughness: 0.44, metalness: 0.16 })
  );
  const matCuGreenUnit = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1ca058,
      emissive: 0x15803d,
      emissiveIntensity: 0.18,
      roughness: 0.54,
      metalness: 0.18,
    })
  );
  const matCuSteps = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.86, metalness: 0.04 })
  );
  const matCuLobbyGlow = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xfde68a,
      emissiveIntensity: 0.95,
      roughness: 0.25,
    })
  );
  const matCuPalmTrunk = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x6b5341, roughness: 0.9, metalness: 0.0 })
  );
  const matCuPalmFrond = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x2e7d32, roughness: 0.74, metalness: 0.02 })
  );

  // Reusable composite palm tree builder matching the tropical palms along CU Block A3
  const palmTrunkGeo = trackGeo(new THREE.CylinderGeometry(0.18, 0.3, 6.2, 7));
  const palmFrondGeo = trackGeo(new THREE.ConeGeometry(0.75, 3.2, 5));
  const palmPlaceholders: THREE.Group[] = [];
  const createCuPalmTree = (x: number, z: number, scale = 1): THREE.Group => {
    const g = new THREE.Group();
    palmPlaceholders.push(g);
    g.position.set(x, 0, z);
    g.scale.setScalar(scale);
    const trunk = new THREE.Mesh(palmTrunkGeo, matCuPalmTrunk);
    trunk.position.y = 3.1;
    g.add(trunk);
    for (let f = 0; f < 6; f++) {
      const ang = (f / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(palmFrondGeo, matCuPalmFrond);
      frond.position.set(Math.cos(ang) * 1.05, 6.35, Math.sin(ang) * 1.05);
      frond.rotation.z = -Math.PI * 0.36;
      frond.rotation.y = -ang;
      g.add(frond);
    }
    return g;
  };

  // Shared rooftop tank & mast geometries
  const tankGeo = trackGeo(new THREE.CylinderGeometry(0.82, 0.86, 2.0, 10));
  const stanchionGeo = trackGeo(new THREE.BoxGeometry(0.32, 3.2, 0.32));

  interface CuBlockOptions {
    width: number;
    depth: number;
    height: number;
    includeCafeAndSidePortico?: boolean;
    includeFrontPalms?: boolean;
    includeSecondarySideSign?: boolean;
    roofSignWidth: number;
    roofSignHeight: number;
    plaqueWidth: number;
    plaqueHeight: number;
  }

  /**
   * Builds a photorealistic composite 7-story Chandigarh University Academic Block A3 landmark:
   * crisp alabaster-white concrete, overhanging 7th-floor cornice, 3D vertical structural piers,
   * crimson ACADEMIC BLOCK [A3] facade badge, illuminated CHANDIGARH UNIVERSITY rooftop monument sign,
   * central penthouse + antenna mast, black water-tank clusters, bright green utility boxes,
   * central mural portico with grand steps, brick-red campus cafe, and palm-lined front plaza.
   */
  const buildCuAcademicBlockA3 = (opts: CuBlockOptions): THREE.Group => {
    const {
      width,
      depth,
      height,
      includeCafeAndSidePortico = true,
      includeFrontPalms = true,
      includeSecondarySideSign = false,
      roofSignWidth,
      roofSignHeight,
      plaqueWidth,
      plaqueHeight,
    } = opts;
    const g = new THREE.Group();

    // 1. Main 7-story building volume (Front +Z & Back -Z use full CU A3 elevation)
    const body = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(width, height, depth)),
      [
        matCuA3Side,
        matCuA3Side,
        matRoofConcrete,
        matRoofConcrete,
        matCuA3Front,
        matCuA3Front,
      ]
    );
    body.position.y = height / 2;
    body.castShadow = !isSoftwareGl;
    body.receiveShadow = true;
    g.add(body);

    // 2. Iconic 3D Protruding 7th-Floor White Overhang Cantilever Cornice with individual twin windows
    const overhangH = height * 0.16;
    const overhangW = width * 0.84;
    const overhangFront = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(overhangW, overhangH, 1.05)),
      [
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuA3Overhang,
        matCuConcreteWhite,
      ]
    );
    overhangFront.position.set(0, height - overhangH / 2 - 0.15, depth / 2 + 0.42);
    g.add(overhangFront);

    // 3. Real 3D Protruding Vertical White Structural Piers dividing the lower 6 floors
    const pierFractions = [-0.41, -0.18, -0.02, 0.13, 0.32, 0.43];
    const pierH = height - overhangH;
    const pierGeo = trackGeo(new THREE.BoxGeometry(1.15, pierH, 0.72));
    pierFractions.forEach((frac) => {
      const pier = new THREE.Mesh(pierGeo, matCuConcreteWhite);
      pier.position.set(width * frac, pierH / 2, depth / 2 + 0.26);
      g.add(pier);
    });

    // 4. Crisp White Roof Parapet Rim
    const parapetH = 1.15;
    const paraFront = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(width + 0.4, parapetH, 0.65)),
      matCuConcreteWhite
    );
    paraFront.position.set(0, height + parapetH / 2, depth / 2 - 0.15);
    const paraBack = paraFront.clone();
    paraBack.position.z = -depth / 2 + 0.15;
    const paraLeft = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.65, parapetH, depth + 0.4)),
      matCuConcreteWhite
    );
    paraLeft.position.set(-width / 2 + 0.15, height + parapetH / 2, 0);
    const paraRight = paraLeft.clone();
    paraRight.position.x = width / 2 - 0.15;
    g.add(paraFront, paraBack, paraLeft, paraRight);

    // 5. Iconic Parapet Fascia Plaque: "ACADEMIC BLOCK [A3]" (white fascia + crimson A3 box)
    const plaque = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(plaqueWidth, plaqueHeight, 0.28)),
      [
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuA3Plaque,
        matCuConcreteWhite,
      ]
    );
    plaque.position.set(width * 0.03, height - overhangH * 0.46, depth / 2 + 1.05);
    g.add(plaque);

    // 6. Bold Illuminated Rooftop Monument Sign: "CHANDIGARH UNIVERSITY" over the top!
    const roofSignY = height + parapetH + roofSignHeight / 2 + 1.15;
    const roofSignZ = depth / 2 - 1.1;
    const signSupportOffsets = [-roofSignWidth * 0.38, -roofSignWidth * 0.12, roofSignWidth * 0.12, roofSignWidth * 0.38];
    signSupportOffsets.forEach((sx) => {
      const post = new THREE.Mesh(stanchionGeo, matDarkSteel);
      post.position.set(sx, height + 1.5, roofSignZ);
      g.add(post);
    });
    const roofSignBoard = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(roofSignWidth, roofSignHeight, 0.55)),
      [
        matDarkSteel,
        matDarkSteel,
        matDarkSteel,
        matDarkSteel,
        matCuRoofSign,
        matCuRoofSign,
      ]
    );
    roofSignBoard.position.set(0, roofSignY, roofSignZ);
    g.add(roofSignBoard);

    // Optional secondary illuminated CHANDIGARH UNIVERSITY sign on the +X (South-facing on East Wing) parapet
    if (includeSecondarySideSign) {
      const sideSignW = depth * 0.82;
      const sideSignH = roofSignHeight * 0.86;
      const sideSign = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.55, sideSignH, sideSignW)),
        [
          matCuRoofSign,
          matCuRoofSign,
          matDarkSteel,
          matDarkSteel,
          matDarkSteel,
          matDarkSteel,
        ]
      );
      sideSign.position.set(width / 2 - 1.1, height + parapetH + sideSignH / 2 + 1.0, 0);
      g.add(sideSign);

      const sidePlaque = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.28, plaqueHeight * 0.9, plaqueWidth * 0.85)),
        [
          matCuA3Plaque,
          matCuConcreteWhite,
          matCuConcreteWhite,
          matCuConcreteWhite,
          matCuConcreteWhite,
          matCuConcreteWhite,
        ]
      );
      sidePlaque.position.set(width / 2 + 0.2, height - overhangH * 0.46, 0);
      g.add(sidePlaque);
    }

    // 7. Central White Rooftop Elevator/Staircase Penthouse + Telecom Mast (authentic photo details)
    const pentW = width * 0.16;
    const pentH = 4.6;
    const pentD = depth * 0.42;
    const penthouse = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(pentW, pentH, pentD)),
      matCuConcreteWhite
    );
    penthouse.position.set(-width * 0.04, height + pentH / 2, -depth * 0.12);
    g.add(penthouse);

    const mast = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.11, 0.22, 8.2, 6)),
      matSteelTruss
    );
    mast.position.set(-width * 0.14, height + 4.1, -depth * 0.15);
    g.add(mast);

    // 8. Authentic Rooftop Black Cylindrical Sintex Water Tanks + Emerald-Green Plant Enclosures
    const tankClustersX = [
      -width * 0.44, -width * 0.415, -width * 0.39,
      -width * 0.19, -width * 0.165, -width * 0.14, -width * 0.115,
      width * 0.28, width * 0.305, width * 0.33, width * 0.355,
    ];
    tankClustersX.forEach((tx, idx) => {
      const tank = new THREE.Mesh(tankGeo, matCuTankBlack);
      tank.position.set(tx, height + 1.15, (idx % 2 === 0 ? 1 : -1) * 1.4 - depth * 0.12);
      g.add(tank);
    });

    const greenBoxGeo = trackGeo(new THREE.BoxGeometry(4.2, 2.3, 3.2));
    const greenLeft = new THREE.Mesh(greenBoxGeo, matCuGreenUnit);
    greenLeft.position.set(-width * 0.34, height + 1.25, depth * 0.18);
    const greenRight = new THREE.Mesh(greenBoxGeo, matCuGreenUnit);
    greenRight.position.set(width * 0.39, height + 1.25, depth * 0.18);
    g.add(greenLeft, greenRight);

    // 9. Grand Central Entrance Portico with Colorful Mural Frieze, Warm Lobby & Wide Steps
    const porticoW = Math.min(15.5, width * 0.22);
    const porticoH = 4.4;
    const porticoD = 4.6;
    const porticoRoof = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(porticoW, 1.35, porticoD)),
      [
        matCuMural,
        matCuMural,
        matCuConcreteWhite,
        matCuConcreteWhite,
        matCuMural,
        matCuConcreteWhite,
      ]
    );
    porticoRoof.position.set(width * 0.02, porticoH, depth / 2 + porticoD / 2 - 0.1);
    g.add(porticoRoof);

    // Portico pillars & warmly lit glass entrance lobby
    const pillarGeo = trackGeo(new THREE.BoxGeometry(0.75, porticoH, 0.75));
    [-porticoW / 2 + 0.5, porticoW / 2 - 0.5].forEach((px) => {
      const pillar = new THREE.Mesh(pillarGeo, matCuConcreteWhite);
      pillar.position.set(width * 0.02 + px, porticoH / 2, depth / 2 + porticoD - 0.5);
      g.add(pillar);
    });
    const lobbyGlass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(porticoW - 2.4, porticoH - 0.8, 0.35)),
      matCuLobbyGlow
    );
    lobbyGlass.position.set(width * 0.02, (porticoH - 0.8) / 2, depth / 2 + 0.12);
    g.add(lobbyGlass);

    // 5-tier Grand Entrance Concrete Steps
    for (let s = 0; s < 5; s++) {
      const stepW = porticoW - 1.2;
      const step = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(stepW, 0.24, 0.95)),
        matCuSteps
      );
      step.position.set(width * 0.02, 0.12 + (4 - s) * 0.2, depth / 2 + porticoD + 0.5 + s * 0.85);
      g.add(step);
    }

    // 10. Bottom-Left Brick-Red Campus Cafe ("ROCKS N COOKS") & Far-Right Secondary Portico
    if (includeCafeAndSidePortico) {
      const cafeW = 10.5;
      const cafeH = 3.9;
      const cafeD = 4.2;
      const cafeBody = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(cafeW, cafeH, cafeD)),
        matCuCafeRed
      );
      cafeBody.position.set(-width * 0.41, cafeH / 2, depth / 2 + cafeD / 2 - 0.1);
      const cafeRoofTrim = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(cafeW + 0.5, 0.45, cafeD + 0.5)),
        matCuConcreteWhite
      );
      cafeRoofTrim.position.set(-width * 0.41, cafeH + 0.22, depth / 2 + cafeD / 2 - 0.1);
      const cafeBoard = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(cafeW - 1.4, 1.35, 0.18)),
        matCuCafeSign
      );
      cafeBoard.position.set(-width * 0.41, cafeH - 0.85, depth / 2 + cafeD + 0.02);
      g.add(cafeBody, cafeRoofTrim, cafeBoard);

      // Far-right white secondary portico + steps
      const rightPortico = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(8.5, 3.8, 3.8)),
        matCuConcreteWhite
      );
      rightPortico.position.set(width * 0.44, 1.9, depth / 2 + 1.8);
      g.add(rightPortico);
    }

    // 11. Authentic Row of Chandigarh University Tropical Palm Trees lining the front plaza
    if (includeFrontPalms) {
      const palmXs = [
        -width * 0.30, -width * 0.22, -width * 0.14,
        width * 0.16, width * 0.23, width * 0.30, width * 0.37,
      ];
      palmXs.forEach((px, idx) => {
        g.add(createCuPalmTree(px, depth / 2 + 6.4 + (idx % 2) * 1.4, 0.92 + (idx % 3) * 0.1));
      });
    }

    return g;
  };

  // 5A. HERO LANDMARK #1 — Chandigarh University Academic Block A3
  // Long side runs North–South over the north-east of the North Wing; its main entrance (portico,
  // grand steps, palms, CU signage) faces West toward the bus bays and the Gate A arrival plaza.
  const A3_LENGTH_M = 96;
  const a3SouthEndZ = cadToWorld(0, -109, 0).z;
  const a3CenterX = cadToWorld(194, 0, 0).x;
  const cuNorthHeroBlock = buildCuAcademicBlockA3({
    width: A3_LENGTH_M,
    depth: 26,
    height: 27,
    includeCafeAndSidePortico: true,
    includeFrontPalms: true,
    includeSecondarySideSign: false,
    roofSignWidth: 46,
    roofSignHeight: 7.4,
    plaqueWidth: 19,
    plaqueHeight: 3.4,
  });
  cuNorthHeroBlock.name = 'ChandigarhUniversityAcademicBlockA3_North';
  // Local +X (length) -> world +Z (south), local +Z (front) -> world -X (west)
  cuNorthHeroBlock.rotation.y = -Math.PI / 2;
  cuNorthHeroBlock.position.set(a3CenterX, 0, a3SouthEndZ - A3_LENGTH_M / 2);
  root.add(cuNorthHeroBlock);

  // 5B. CHANDIGARH UNIVERSITY GUEST HOUSE — 3 floors in the 140 × 170 ft notch east of Zone D,
  // main entrance porch on the north side, rooftop services and solar array.
  const ghCenter = cadToWorld(520, 385, 0);
  const ghSize = cadSizeToWorld(140, 170); // w = 42.7 m (E–W), d = 51.8 m (N–S)
  const GH_PLINTH_M = 0.6;
  const ghBodyH = GUEST_HOUSE_FLOORS * GUEST_HOUSE_FLOOR_HEIGHT_M;
  const ghRoofY = GH_PLINTH_M + ghBodyH;
  const guestHouse = new THREE.Group();
  guestHouse.name = 'ChandigarhUniversityGuestHouse';
  guestHouse.position.set(ghCenter.x, 0, ghCenter.z);

  const ghFacadeEW = createGuestHouseFacadeTexture(ghSize.d, 71, maxAniso);
  const ghFacadeNS = createGuestHouseFacadeTexture(ghSize.w, 83, maxAniso);
  const ghSignTex = createGuestHouseSignTexture(maxAniso);
  extraTextures.push(ghFacadeEW, ghFacadeNS, ghSignTex);
  const matGhEW = createFacadeMaterial(ghFacadeEW, 71);
  const matGhNS = createFacadeMaterial(ghFacadeNS, 83);
  const matGhTrim = trackMat(new THREE.MeshStandardMaterial({ color: 0xe6ddcd, roughness: 0.8, metalness: 0 }));
  const matGhAccent = trackMat(new THREE.MeshStandardMaterial({ color: 0xa4543e, roughness: 0.75, metalness: 0 }));
  const matGhSign = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: ghSignTex,
      emissive: 0xffffff,
      emissiveMap: ghSignTex,
      emissiveIntensity: 0.3,
      roughness: 0.35,
    })
  );
  const matSolar = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1b2a48, roughness: 0.18, metalness: 0.35 })
  );

  const ghBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(ghSize.w, ghBodyH, ghSize.d)), [
    matGhEW,
    matGhEW,
    matRoofConcrete,
    matRoofConcrete,
    matGhNS,
    matGhNS,
  ]);
  ghBody.position.y = GH_PLINTH_M + ghBodyH / 2;
  ghBody.castShadow = !isSoftwareGl;
  ghBody.receiveShadow = true;
  guestHouse.add(ghBody);

  const ghPlinth = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(ghSize.w + 0.8, GH_PLINTH_M, ghSize.d + 0.8)), matKerb);
  ghPlinth.position.y = GH_PLINTH_M / 2;
  ghPlinth.receiveShadow = true;
  guestHouse.add(ghPlinth);

  // Parapet with terracotta coping
  const ring = (y: number, h: number, t: number, out: number, mat: THREE.Material) => {
    const ns = trackGeo(new THREE.BoxGeometry(ghSize.w + out * 2, h, t));
    const ew = trackGeo(new THREE.BoxGeometry(t, h, ghSize.d + out * 2 - t * 2));
    for (const sz of [-1, 1]) {
      const m = new THREE.Mesh(ns, mat);
      m.position.set(0, y, sz * (ghSize.d / 2 + out - t / 2));
      m.castShadow = !isSoftwareGl;
      guestHouse.add(m);
    }
    for (const sx of [-1, 1]) {
      const m = new THREE.Mesh(ew, mat);
      m.position.set(sx * (ghSize.w / 2 + out - t / 2), y, 0);
      m.castShadow = !isSoftwareGl;
      guestHouse.add(m);
    }
  };
  ring(ghRoofY + 0.5, 1.0, 0.25, 0, matGhTrim);
  ring(ghRoofY + 1.04, 0.08, 0.36, 0.05, matGhAccent);
  // Chajja sunshades above each floor's windows + exposed floor-slab bands
  for (let f = 0; f < GUEST_HOUSE_FLOORS; f++) {
    const floorBase = GH_PLINTH_M + f * GUEST_HOUSE_FLOOR_HEIGHT_M;
    ring(floorBase + 2.42, 0.09, 0.6, 0.6, matGhTrim);
    if (f > 0) ring(floorBase + 0.14, 0.28, 0.12, 0.06, matGhTrim);
  }

  // North entrance porch: canopy slab, columns, steps, glazed lobby and illuminated sign
  const porchZ = -ghSize.d / 2;
  const canopy = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(12, 0.38, 4.6)), matGhTrim);
  canopy.position.set(0, GH_PLINTH_M + 3.35, porchZ - 2.3);
  canopy.castShadow = !isSoftwareGl;
  guestHouse.add(canopy);
  for (const cx of [-5.3, 5.3]) {
    const col = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.24, 0.24, 3.35, 14)), matGhTrim);
    col.position.set(cx, GH_PLINTH_M + 1.675, porchZ - 4.2);
    col.castShadow = !isSoftwareGl;
    guestHouse.add(col);
  }
  for (let st = 0; st < 3; st++) {
    const step = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9, 0.2, 0.9)), matKerb);
    step.position.set(0, GH_PLINTH_M - 0.1 - st * 0.2, porchZ - 4.8 - st * 0.9);
    step.receiveShadow = true;
    guestHouse.add(step);
  }
  const lobbyGlass = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.4, 2.8, 0.12)), matGlassCabin);
  lobbyGlass.position.set(0, GH_PLINTH_M + 1.4, porchZ - 0.08);
  const lobbyGlow = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(6.2, 2.7)), matCuLobbyGlow);
  lobbyGlow.rotation.y = Math.PI;
  lobbyGlow.position.set(0, GH_PLINTH_M + 1.4, porchZ + 0.02);
  guestHouse.add(lobbyGlow, lobbyGlass);
  const porchSign = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9.2, 1.1, 0.14)), [
    matDarkSteel,
    matDarkSteel,
    matDarkSteel,
    matDarkSteel,
    matDarkSteel,
    matGhSign,
  ]);
  porchSign.position.set(0, GH_PLINTH_M + 4.12, porchZ - 4.55);
  guestHouse.add(porchSign);

  // Rooftop: stair/lift mumty, black Sintex water tanks on a stand, AC units, solar array, sign
  const mumty = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7, 3, 5.5)), matGhTrim);
  mumty.position.set(ghSize.w * 0.22, ghRoofY + 1.5, -ghSize.d * 0.18);
  mumty.castShadow = !isSoftwareGl;
  guestHouse.add(mumty);
  const tankStand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7.5, 0.25, 2.6)), matDarkSteel);
  tankStand.position.set(ghSize.w * 0.22, ghRoofY + 3.15, -ghSize.d * 0.18);
  guestHouse.add(tankStand);
  for (let t = 0; t < 4; t++) {
    const tank = new THREE.Mesh(tankGeo, matCuTankBlack);
    tank.position.set(ghSize.w * 0.22 - 2.7 + t * 1.8, ghRoofY + 4.28, -ghSize.d * 0.18);
    tank.castShadow = !isSoftwareGl;
    guestHouse.add(tank);
  }
  const acGeo = trackGeo(new THREE.BoxGeometry(1.0, 0.75, 0.42));
  for (let a = 0; a < 6; a++) {
    const ac = new THREE.Mesh(acGeo, matCounterWhite);
    ac.position.set(ghSize.w * 0.3 + (a % 3) * 1.4, ghRoofY + 0.38, ghSize.d * 0.12 + Math.floor(a / 3) * 1.6);
    guestHouse.add(ac);
  }
  const solarGeo = trackGeo(new THREE.BoxGeometry(1.0, 0.04, 1.95));
  for (let row = 0; row < 4; row++) {
    for (let k = 0; k < 9; k++) {
      const panel = new THREE.Mesh(solarGeo, matSolar);
      panel.position.set(-ghSize.w * 0.36 + k * 1.15, ghRoofY + 0.75, -ghSize.d * 0.25 + row * 3.4);
      panel.rotation.x = 0.36; // tilted ~20° toward the southern sun
      panel.castShadow = !isSoftwareGl;
      guestHouse.add(panel);
    }
  }
  const roofSignGH = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(20, 3.75, 0.3)), [
    matDarkSteel,
    matDarkSteel,
    matDarkSteel,
    matDarkSteel,
    matGhSign,
    matDarkSteel,
  ]);
  roofSignGH.position.set(-ghSize.w * 0.08, ghRoofY + 3.4, ghSize.d / 2 - 1.2);
  guestHouse.add(roofSignGH);
  for (const sx of [-7, 0, 7]) {
    const post = new THREE.Mesh(stanchionGeo, matDarkSteel);
    post.position.set(-ghSize.w * 0.08 + sx, ghRoofY + 1.6, ghSize.d / 2 - 1.2);
    guestHouse.add(post);
  }

  // Visible 3-Phase Industrial Power Transformer feeding Zone F Robotics (south side of the guest house)
  const transformer = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(4.2, 2.8, 2.6)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xc23b32, roughness: 0.45, metalness: 0.5 }))
  );
  transformer.position.set(6, 1.4, ghSize.d / 2 + 1.4);
  transformer.castShadow = !isSoftwareGl;
  guestHouse.add(transformer);

  root.add(guestHouse);

  // ---------------------------------------------------------------------------
  // 6. HERO COMPOSITE 45° DUAL-WING ZERO TO ONE CENTER STAGE (12+ PARTS)
  // ---------------------------------------------------------------------------
  const stageGroup = new THREE.Group();
  stageGroup.name = 'ZeroToOneCenterStage';
  root.add(stageGroup);

  // Chamfered main stage deck (1.55m high)
  const stageDeck = new THREE.Mesh(
    trackGeo(createCadPolygonExtrude(STAGE_POLYGON_CAD, 1.55)),
    matStageDeck
  );
  stageDeck.position.y = 0.14;
  stageDeck.castShadow = !isSoftwareGl;
  stageDeck.receiveShadow = true;
  stageGroup.add(stageDeck);

  // Diagonal front orientation: chamfer runs from (62,334) to (110,382).
  // Rotation +3*PI/4 aligns local +Z directly along (+0.707, 0, -0.707) (North-East),
  // facing squarely across the AV Console and bisecting BOTH North Wing (-Z) & Central/East Wing (+X).
  const stageAnchor = cadToWorld(56, 424, 0);
  const stageDiagAngle = (3 * Math.PI) / 4;

  const stageFocal = new THREE.Group();
  stageFocal.position.set(stageAnchor.x, 1.69, stageAnchor.z);
  stageFocal.rotation.y = stageDiagAngle;
  stageGroup.add(stageFocal);

  // Wide architectural stairs descending toward the dual-wing audience with glowing riser trim
  for (let s = 0; s < 4; s++) {
    const step = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(16, 0.36, 0.72)),
      matDarkSteel
    );
    step.position.set(0, -0.18 - s * 0.38, 7.6 + s * 0.68);
    stageFocal.add(step);

    const riserTrim = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(15.6, 0.05, 0.06)),
      matLedAccentTeal
    );
    riserTrim.position.set(0, -0.02 - s * 0.38, 7.98 + s * 0.68);
    stageFocal.add(riserTrim);
  }

  // Glowing emerald-to-cobalt LED stage nosing trim
  const stageFrontLip = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(24, 0.24, 0.34)),
    matLedAccentTeal
  );
  stageFrontLip.position.set(0, 0.06, 7.1);
  stageFocal.add(stageFrontLip);

  // 4 Angled Black Stage Floor Wedge Monitors along front lip
  for (const wx of [-7.4, -2.8, 2.8, 7.4]) {
    const wedge = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.95, 0.42, 0.58)),
      matDarkSteel
    );
    wedge.position.set(wx, 0.22, 6.05);
    wedge.rotation.x = -0.45;
    stageFocal.add(wedge);
  }

  const earlyTrussCache = new Map<string, THREE.BufferGeometry>();
  const boxTrussEarly = (length: number, size: number) => {
    const key = `${length.toFixed(2)}:${size.toFixed(2)}`;
    let g = earlyTrussCache.get(key);
    if (!g) {
      g = trackGeo(createBoxTrussGeometry(length, size, size * 0.065));
      earlyTrussCache.set(key, g);
    }
    return g;
  };

  // Panoramic Zero to One Main LED Screen (24.5m wide x 9.2m tall) facing BOTH wings
  // LED panels are black SMD tiles: no lit albedo, all colour comes from emission
  const stageLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050607,
      emissive: 0xffffff,
      emissiveMap: textures.mainStageLed,
      emissiveIntensity: 0.95,
      roughness: 0.38,
      metalness: 0,
    })
  );
  const ledScreen = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(24.5, 9.2)), stageLedMat);
  ledScreen.position.set(0, 5.1, -1.6);
  stageFocal.add(ledScreen);

  // Heavy black structural LED cabinet backing behind screen
  // Thin LED cabinets hung on a ground-supported truss frame (visible from behind like a real rig)
  const ledBacking = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(24.9, 9.4, 0.16)),
    matDarkSteel
  );
  ledBacking.position.set(0, 5.1, -1.7);
  ledBacking.castShadow = !isSoftwareGl;
  stageFocal.add(ledBacking);
  for (const tx of [-11.5, -5.8, 0, 5.8, 11.5]) {
    const upright = new THREE.Mesh(boxTrussEarly(10.2, 0.4), matSteelTruss);
    upright.rotation.z = Math.PI / 2;
    upright.position.set(tx, 5.1, -2.15);
    upright.castShadow = !isSoftwareGl;
    stageFocal.add(upright);
    const brace = new THREE.Mesh(boxTrussEarly(3.6, 0.3), matSteelTruss);
    brace.rotation.set(0, Math.PI / 2, -0.95);
    brace.position.set(tx, 1.6, -3.4);
    stageFocal.add(brace);
  }
  for (const ty of [9.95, 0.3]) {
    const chord = new THREE.Mesh(boxTrussEarly(25.0, 0.4), matSteelTruss);
    chord.position.set(0, ty, -2.15);
    stageFocal.add(chord);
  }

  // Twin Angled Side IMAG Live Countdown LED Wings (left & right of main LED)
  const imagLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050607,
      emissive: 0xffffff,
      emissiveMap: textures.stageImagWing,
      emissiveIntensity: 0.92,
      roughness: 0.38,
      metalness: 0,
    })
  );
  for (const side of [-1, 1]) {
    const imagGroup = new THREE.Group();
    imagGroup.position.set(side * 16.4, 5.0, -0.4);
    imagGroup.rotation.y = side > 0 ? -0.28 : 0.28;

    const imagFace = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(5.4, 8.1)), imagLedMat);
    imagFace.position.z = 0.28;
    const imagBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.8, 8.5, 0.48)), matDarkSteel);
    imagGroup.add(imagFace, imagBack);
    stageFocal.add(imagGroup);
  }

  // Overhead Stage Truss Rigging Frame (Left/Right Towers + Overhead Proscenium) — real
  // aluminium box truss with lacing, ground-supported on two towers
  const trussCache = new Map<string, THREE.BufferGeometry>();
  const boxTruss = (length: number, size: number) => {
    const key = `${length.toFixed(2)}:${size.toFixed(2)}`;
    let g = trussCache.get(key);
    if (!g) {
      g = trackGeo(createBoxTrussGeometry(length, size, size * 0.065));
      trussCache.set(key, g);
    }
    return g;
  };
  const trussTopBar = new THREE.Mesh(boxTruss(36.5, 0.76), matSteelTruss);
  trussTopBar.position.set(0, 11.4, -1.2);
  trussTopBar.castShadow = !isSoftwareGl;
  stageFocal.add(trussTopBar);

  const trussFrontBridge = new THREE.Mesh(boxTruss(27, 0.52), matSteelTruss);
  trussFrontBridge.position.set(0, 11.2, 5.0);
  trussFrontBridge.castShadow = !isSoftwareGl;
  stageFocal.add(trussFrontBridge);
  for (const bx of [-13.4, 13.4]) {
    const link = new THREE.Mesh(boxTruss(6.2, 0.52), matSteelTruss);
    link.rotation.y = Math.PI / 2;
    link.position.set(bx, 11.3, 1.9);
    stageFocal.add(link);
  }

  // Moving-head spot fixtures hung on the front truss (yoke + head), lenses glow at night
  const matFixtureLens = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xe0f2ff, emissiveIntensity: 2.2, roughness: 0.2 })
  );
  const fixtureHeadGeo = trackGeo(new THREE.CylinderGeometry(0.2, 0.26, 0.48, 12));
  const lensGeo = trackGeo(new THREE.CircleGeometry(0.17, 16));
  const yokeGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.08, 0.16));
  for (let k = 0; k < 8; k++) {
    const fx = -11.2 + k * 3.2;
    const fixture = new THREE.Group();
    fixture.position.set(fx, 10.62, 5.0);
    const yoke = new THREE.Mesh(yokeGeo, matDarkSteel);
    yoke.position.y = 0.2;
    const head = new THREE.Mesh(fixtureHeadGeo, matDarkSteel);
    head.rotation.x = Math.PI - 0.55;
    const lens = new THREE.Mesh(lensGeo, matFixtureLens);
    lens.position.set(0, -0.2, 0.13);
    lens.rotation.x = Math.PI / 2 - 0.55;
    fixture.add(yoke, head, lens);
    stageFocal.add(fixture);
  }

  for (const sx of [-13.4, 13.4]) {
    const tower = new THREE.Mesh(boxTruss(11.6, 0.6), matSteelTruss);
    tower.rotation.z = Math.PI / 2;
    tower.position.set(sx, 5.8, -1.2);
    tower.castShadow = !isSoftwareGl;
    stageFocal.add(tower);
    const basePlate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.4, 0.06, 1.4)), matDarkSteel);
    basePlate.position.set(sx, 0.03, -1.2);
    stageFocal.add(basePlate);

    // Suspended Line-Array Concert Speaker Clusters (curved stack of 6 cabinets)
    for (let k = 0; k < 6; k++) {
      const spk = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.45, 0.56, 1.0)),
        matDarkSteel
      );
      spk.position.set(sx > 0 ? sx - 1.1 : sx + 1.1, 9.4 - k * 0.62, 0.7 + k * 0.09);
      spk.rotation.x = 0.08 * k;
      stageFocal.add(spk);
    }
  }

  // Keynote Podium, Gooseneck Mic & Standing Keynote Speaker
  const podium = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.45, 1.35, 0.92)), matDarkSteel);
  podium.position.set(0, 0.68, 4.4);
  stageFocal.add(podium);
  const podiumTrim = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(1.22, 0.85, 0.12)),
    matLedAccentTeal
  );
  podiumTrim.position.set(0, 0.72, 4.88);
  stageFocal.add(podiumTrim);

  // Keynote Speaker standing behind the podium addressing 6,200 builders
  const matSpeakerSuit = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.72, metalness: 0.08 })
  );
  const matSpeakerSkin = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd9a982, roughness: 0.75, metalness: 0.0 })
  );
  const matVipChair = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.62, metalness: 0.06 })
  );
  const speakerGroup = new THREE.Group();
  speakerGroup.position.set(0, 0, 3.42);
  const spLegs = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.18, 0.2, 0.88, 8)), matDarkSteel);
  spLegs.position.y = 0.44;
  const spTorso = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.24, 0.2, 0.68, 8)), matSpeakerSuit);
  spTorso.position.y = 1.22;
  const spHead = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.16, 10, 8)), matSpeakerSkin);
  spHead.position.y = 1.74;
  const spGestureArm = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.065, 0.055, 0.52, 6)), matSpeakerSuit);
  spGestureArm.position.set(0.32, 1.35, 0.16);
  spGestureArm.rotation.set(0.8, 0, -0.45);
  speakerGroup.add(spLegs, spTorso, spHead, spGestureArm);
  stageFocal.add(speakerGroup);
  const stagePeople: Array<{ anchor: THREE.Object3D; seated: boolean; top: number; parts: THREE.Mesh[] }> = [
    { anchor: speakerGroup, seated: false, top: 0x1c2333, parts: [spLegs, spTorso, spHead, spGestureArm] },
  ];

  // 4 Seated VIP Dignitaries / Industry Panelists in Modern Stage Armchairs
  const vipXs = [-6.8, -4.1, 4.1, 6.8];
  const vipBlazerColors = [0x1e3a8a, 0x0f766e, 0x334155, 0x1d4ed8];
  vipXs.forEach((vx, idx) => {
    const vipSeat = new THREE.Group();
    vipSeat.position.set(vx, 0, 1.75);
    vipSeat.rotation.y = vx < 0 ? 0.24 : -0.24;

    const cushion = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 0.44, 0.85)), matVipChair);
    cushion.position.y = 0.26;
    const backrest = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 0.65, 0.18)), matVipChair);
    backrest.position.set(0, 0.72, -0.34);
    const vipTorso = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.21, 0.23, 0.62, 8)),
      trackMat(new THREE.MeshStandardMaterial({ color: vipBlazerColors[idx], roughness: 0.72 }))
    );
    vipTorso.position.set(0, 0.84, -0.02);
    const vipHead = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.15, 8, 8)), matSpeakerSkin);
    vipHead.position.set(0, 1.32, -0.02);
    vipSeat.add(cushion, backrest, vipTorso, vipHead);
    stageFocal.add(vipSeat);
    stagePeople.push({ anchor: vipSeat, seated: true, top: vipBlazerColors[idx], parts: [vipTorso, vipHead] });
  });

  // Low glass stage coffee tables between left & right VIP pairs
  for (const tx of [-5.45, 5.45]) {
    const tableTop = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.55, 0.55, 0.06, 12)), matGlassCabin);
    tableTop.position.set(tx, 0.54, 2.45);
    const tableLeg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.08, 0.22, 0.52, 8)), matDarkSteel);
    tableLeg.position.set(tx, 0.26, 2.45);
    stageFocal.add(tableTop, tableLeg);
  }

  // Volumetric haze shafts from the moving heads toward the audience (soft-edged, additive)
  const stageBeamMats: THREE.ShaderMaterial[] = [];
  const beamGeo = trackGeo(new THREE.ConeGeometry(3.4, 15, 28, 1, true));
  const beamOffsets = [-11.2, -4.8, 1.6, 8.0];
  beamOffsets.forEach((bx, i) => {
    const bMat = trackMat(createVolumetricBeamMaterial(i % 2 === 0 ? 0x5eead4 : 0x93c5fd, 0.12));
    stageBeamMats.push(bMat);
    const cone = new THREE.Mesh(beamGeo, bMat);
    cone.userData.excludeFromAO = true;
    cone.position.set(bx, 4.2, 9.4);
    cone.rotation.x = -0.62;
    cone.rotation.z = bx * -0.03;
    cone.renderOrder = 8;
    stageFocal.add(cone);
  });

  // ---------------------------------------------------------------------------
  // 7. CENTRAL AV, LIGHTING & BROADCAST FOH CONSOLE + CAMERA JIB CRANE
  // ---------------------------------------------------------------------------
  const fohGroup = new THREE.Group();
  const fohPos = cadToWorld(149, 407, 0.14);
  const fohSize = cadSizeToWorld(26, 42);
  fohGroup.position.set(fohPos.x, 0.14, fohPos.z);

  const fohPlatform = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(fohSize.w, 0.85, fohSize.d)),
    matDarkSteel
  );
  fohPlatform.position.y = 0.425;
  fohGroup.add(fohPlatform);

  const fohDesk = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(2.4, 1.05, fohSize.d * 0.72)),
    matStageDeck
  );
  fohDesk.position.set(-0.6, 1.38, 0);
  fohGroup.add(fohDesk);

  // 4 glowing broadcast monitors on AV console
  for (let m = 0; m < 4; m++) {
    const mon = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.06, 0.62, 1.1)), [
      imagLedMat,
      imagLedMat,
      matDarkSteel,
      matDarkSteel,
      matDarkSteel,
      matDarkSteel,
    ]);
    mon.position.set(-1.3, 2.25, -3.4 + m * 2.25);
    fohGroup.add(mon);
  }
  // Sound / lighting / broadcast operators standing at the console, facing the stage
  for (const oz of [-2.3, 0.1, 2.4]) {
    const anchor = new THREE.Object3D();
    anchor.position.set(0.65, 0.85, oz);
    anchor.rotation.y = -Math.PI / 2;
    fohGroup.add(anchor);
    stagePeople.push({ anchor, seated: false, top: 0x16181d, parts: [] });
  }

  // Broadcast Cinema Camera Jib Crane beside FOH Console sweeping toward the stage
  const jibGroup = new THREE.Group();
  jibGroup.position.set(-2.4, 0.85, 4.4);
  jibGroup.rotation.y = 0.58;
  const jibBase = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.45, 0.8, 0.5, 8)), matDarkSteel);
  jibBase.position.y = 0.25;
  const jibMast = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.12, 0.16, 2.2, 8)), matSteelTruss);
  jibMast.position.y = 1.45;
  const jibBoom = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.18, 8.2)), matDarkSteel);
  jibBoom.position.set(0, 3.25, -1.8);
  jibBoom.rotation.x = 0.34;
  const jibCam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 0.36, 0.78)), matDarkSteel);
  jibCam.position.set(0, 4.55, -5.5);
  const jibTally = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.08, 6, 6)),
    trackMat(new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 1.5 }))
  );
  jibTally.position.set(0, 4.78, -5.5);
  jibGroup.add(jibBase, jibMast, jibBoom, jibCam, jibTally);
  fohGroup.add(jibGroup);

  root.add(fohGroup);

  // ---------------------------------------------------------------------------
  // 8. SOUTH PERIMETER GLASS VIP GREEN ROOMS & DRIVER / OPS / MEDICAL CABINS
  // ---------------------------------------------------------------------------
  const addGlassCabin = (
    cadX: number,
    cadY: number,
    cadW: number,
    cadH: number,
    heightM: number,
    isMedical = false
  ) => {
    const grp = new THREE.Group();
    const center = cadToWorld(cadX + cadW / 2, cadY + cadH / 2, 0.14);
    const sz = cadSizeToWorld(cadW, cadH);
    grp.position.set(center.x, 0.14, center.z);

    // Base slab
    const base = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(sz.w, 0.25, sz.d)), matDarkSteel);
    base.position.y = 0.125;
    grp.add(base);

    // Warm glowing interior lounge core
    const inner = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(sz.w * 0.84, heightM * 0.78, sz.d * 0.8)),
      matWarmInterior
    );
    inner.position.y = heightM * 0.44;
    grp.add(inner);

    // Outer glass curtain wall
    const glass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(sz.w * 0.96, heightM * 0.86, sz.d * 0.96)),
      matGlassCabin
    );
    glass.position.y = heightM * 0.46;
    glass.renderOrder = 4;
    grp.add(glass);

    // Flat architectural overhang roof
    const roof = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(sz.w + 0.6, 0.42, sz.d + 0.6)),
      matDarkSteel
    );
    roof.position.y = heightM;
    roof.castShadow = !isSoftwareGl;
    grp.add(roof);

    if (isMedical) {
      const medCrossMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xef4444,
          emissive: 0xdc2626,
          emissiveIntensity: 0.6,
        })
      );
      const barH = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.8, 0.45, 0.18)), medCrossMat);
      barH.position.set(0, heightM - 0.5, sz.d / 2 + 0.2);
      const barV = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 1.8, 0.18)), medCrossMat);
      barV.position.set(0, heightM - 0.5, sz.d / 2 + 0.2);
      grp.add(barH, barV);
    }

    root.add(grp);
  };

  // West Driver / Medical Ops Cabin (CAD 2..80 x 492..548)
  addGlassCabin(2, 492, 78, 56, 4.4, true);
  // Dual VIP & Speaker Green Rooms (CAD 84..120 & 122..158 x 518..548)
  addGlassCabin(84, 518, 36, 30, 4.2, false);
  addGlassCabin(122, 518, 36, 30, 4.2, false);
  // Center Driver / Security Ops Cabin (CAD 162..204 x 506..548)
  addGlassCabin(162, 506, 42, 42, 4.2, false);

  // ---------------------------------------------------------------------------
  // 9. SIX COLOR-CODED TRACK ZONES + HANGING DEPARTMENT GANTRIES + RAYCAST HITBOXES
  // ---------------------------------------------------------------------------
  const trackZoneGroup = new THREE.Group();
  trackZoneGroup.name = 'TrackZoneOverlays';
  root.add(trackZoneGroup);

  const trackHighlightRails = new Map<string, THREE.MeshStandardMaterial>();
  const trackGantryMats = new Map<string, THREE.MeshStandardMaterial>();
  const trackFloorMats = new Map<string, THREE.MeshStandardMaterial>();

  for (const track of tracks) {
    const { x, y, width, height, cutoutBottomLeft } = track.cadZone;

    // Build exact zone polygon (including TBI bottom-left cutout!)
    const zonePts: Array<[number, number]> = cutoutBottomLeft
      ? [
          [x, y],
          [x + width, y],
          [x + width, y + height],
          [x + cutoutBottomLeft.width, y + height],
          [x + cutoutBottomLeft.width, y + height - cutoutBottomLeft.height],
          [x, y + height - cutoutBottomLeft.height],
        ]
      : [
          [x, y],
          [x + width, y],
          [x + width, y + height],
          [x, y + height],
        ];

    // Exhibition carpet tiles dyed in a deep version of the track colour (opaque, PBR)
    const carpetColor = new THREE.Color(track.zoneStroke).lerp(new THREE.Color(0x30343a), 0.42);
    const floorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: carpetColor,
        emissive: new THREE.Color(track.zoneStroke),
        emissiveIntensity: 0,
        roughness: 1,
        metalness: 0,
        ...pbr(pbrCarpet, 0.8),
      })
    );
    floorMat.userData.baseColor = carpetColor.clone();
    trackFloorMats.set(track.id, floorMat);

    const floorMesh = new THREE.Mesh(
      trackGeo(createCadPolygonExtrude(zonePts, 0.035)),
      floorMat
    );
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    floorMesh.userData.trackId = track.id;
    trackZoneGroup.add(floorMesh);
    interactables.push(floorMesh);
    applyWorldUVs(floorMesh, 2, lightmapBounds);
    groundMeshes.push(floorMesh);

    // Illuminated zone perimeter rail (boosts emissive when track is selected)
    const railMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(track.zoneStroke),
        emissive: new THREE.Color(track.zoneStroke),
        emissiveIntensity: 0.45,
        roughness: 0.35,
        metalness: 0.4,
      })
    );
    trackHighlightRails.set(track.id, railMat);

    for (let i = 0; i < zonePts.length; i++) {
      const [ax, ay] = zonePts[i];
      const [bx, by] = zonePts[(i + 1) % zonePts.length];
      const wa = cadToWorld(ax, ay, 0.21);
      const wb = cadToWorld(bx, by, 0.21);
      const len = Math.hypot(wb.x - wa.x, wb.z - wa.z);
      const seg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(len, 0.05, 0.12)), railMat);
      seg.position.set((wa.x + wb.x) / 2, 0.195, (wa.z + wb.z) / 2);
      seg.rotation.y = -Math.atan2(wb.z - wa.z, wb.x - wa.x);
      trackZoneGroup.add(seg);
    }

    // Prominent Composite Hanging Steel Gantry Portal carrying Double-Sided Dept Banner
    const gantryCenterCadX = cutoutBottomLeft
      ? x + cutoutBottomLeft.width + (width - cutoutBottomLeft.width) * 0.5
      : x + width * 0.5;
    const gantryCenterCadY =
      track.id === 'aim' || track.id === 'ait' ? y + height * 0.62 : y + height * 0.45;
    const gPos = cadToWorld(gantryCenterCadX, gantryCenterCadY, 0.15);

    const gantryGroup = new THREE.Group();
    gantryGroup.position.set(gPos.x, 0.15, gPos.z);
    // Orient North Wing gantries to face South toward stage; Central/SE gantries to face West/South
    const isNorthWing = track.id === 'aim' || track.id === 'ait';
    if (!isNorthWing) {
      gantryGroup.rotation.y = track.id === 'robotics-mechatronics' ? 0 : 0;
    }

    const spanW = Math.min(18.5, Math.max(12.5, (width * FT_TO_M) * 0.55));
    const gantryH = 8.4;

    // Two ground-supported box-truss legs on steel base plates + box-truss header bridge
    for (const lx of [-spanW / 2, spanW / 2]) {
      const leg = new THREE.Mesh(boxTruss(gantryH, 0.4), matSteelTruss);
      leg.rotation.z = Math.PI / 2;
      leg.position.set(lx, gantryH / 2, 0);
      leg.castShadow = !isSoftwareGl;
      gantryGroup.add(leg);
      const plate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.0, 0.05, 1.0)), matDarkSteel);
      plate.position.set(lx, 0.025, 0);
      gantryGroup.add(plate);
    }
    const topBridge = new THREE.Mesh(boxTruss(spanW + 0.4, 0.4), matSteelTruss);
    topBridge.position.set(0, gantryH, 0);
    topBridge.castShadow = !isSoftwareGl;
    gantryGroup.add(topBridge);

    // Double-sided illuminated Department + Track Header Board
    const gTex = textures.trackGantries.get(track.id);
    const gMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: gTex,
        emissive: 0xffffff,
        emissiveMap: gTex,
        emissiveIntensity: 0.55,
        roughness: 0.32,
      })
    );
    trackGantryMats.set(track.id, gMat);

    const boardH = spanW * 0.25;
    const board = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(spanW - 0.6, boardH, 0.28)), [
      matDarkSteel,
      matDarkSteel,
      matDarkSteel,
      matDarkSteel,
      gMat,
      gMat,
    ]);
    board.position.set(0, gantryH - boardH * 0.5 - 0.35, 0);
    board.userData.trackId = track.id;
    gantryGroup.add(board);
    interactables.push(board);

    root.add(gantryGroup);
  }

  // ---------------------------------------------------------------------------
  // 10. ZONE F DEDICATED ROBOTICS TESTING PIT (25 x 20 ft) WITH 4 MINI ROVERS
  // ---------------------------------------------------------------------------
  const pitPos = cadToWorld(570, 510, 0.2);
  const pitSize = cadSizeToWorld(25, 20);
  const pitGroup = new THREE.Group();
  pitGroup.position.set(pitPos.x, 0.2, pitPos.z);

  const pitMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.72, metalness: 0.1 })
  );
  const pitFloor = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(pitSize.w, 0.06, pitSize.d)),
    pitMat
  );
  pitGroup.add(pitFloor);

  // Safety barrier walls around bot pit
  const barrierMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.25 })
  );
  for (const bz of [-pitSize.d / 2, pitSize.d / 2]) {
    const wall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(pitSize.w, 0.55, 0.16)),
      barrierMat
    );
    wall.position.set(0, 0.28, bz);
    pitGroup.add(wall);
  }
  for (const bx of [-pitSize.w / 2, pitSize.w / 2]) {
    const wall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.16, 0.55, pitSize.d)),
      barrierMat
    );
    wall.position.set(bx, 0.28, 0);
    pitGroup.add(wall);
  }

  // 4 composite miniature autonomous rovers inside the robotics pit
  const roverChassisMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.35, metalness: 0.6 })
  );
  for (let r = 0; r < 4; r++) {
    const rover = new THREE.Group();
    rover.position.set(-2.2 + (r % 2) * 4.4, 0.25, -1.6 + Math.floor(r / 2) * 3.2);
    rover.rotation.y = r * 1.1;
    const body = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 0.28, 0.72)), roverChassisMat);
    const lidar = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.14, 0.14, 0.22, 10)),
      matDarkSteel
    );
    lidar.position.y = 0.24;
    rover.add(body, lidar);
    pitGroup.add(rover);
  }
  root.add(pitGroup);

  // ---------------------------------------------------------------------------
  // 11. INSTANCED 6-SEAT CODING PODS, HARDWARE WORKBENCHES, LAPTOPS & BUILDERS
  // ---------------------------------------------------------------------------
  const worldPods = generateWorldPods(tracks);
  const circularPods = worldPods.filter((p) => !p.isHardwareBench);
  const hardwareBenches = worldPods.filter((p) => p.isHardwareBench);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  // 11A. Circular Coding Pods (Zones A–E)
  const podTopGeo = trackGeo(new THREE.CylinderGeometry(1.12, 1.12, 0.08, 12));
  const podBaseGeo = trackGeo(new THREE.CylinderGeometry(0.22, 0.48, 0.72, 8));
  const matPodTop = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x263142, roughness: 0.52, metalness: 0.18 })
  );
  const matPodBase = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.65 })
  );

  const podTopInst = new THREE.InstancedMesh(podTopGeo, matPodTop, circularPods.length);
  const podBaseInst = new THREE.InstancedMesh(podBaseGeo, matPodBase, circularPods.length);

  circularPods.forEach((pod, idx) => {
    dummy.position.set(pod.x, 0.92, pod.z);
    dummy.rotation.set(0, pod.rotationY, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    podTopInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(pod.x, 0.54, pod.z);
    dummy.updateMatrix();
    podBaseInst.setMatrixAt(idx, dummy.matrix);
  });
  podTopInst.instanceMatrix.needsUpdate = true;
  podBaseInst.instanceMatrix.needsUpdate = true;
  podTopInst.computeBoundingSphere();
  podBaseInst.computeBoundingSphere();
  root.add(podTopInst, podBaseInst);

  // 11B. Hardware & Robotics Workbenches (Zone F)
  const benchGeo = trackGeo(new THREE.BoxGeometry(2.3, 0.1, 1.25));
  const matBench = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1e3a2f, roughness: 0.58, metalness: 0.25 })
  );
  const benchInst = new THREE.InstancedMesh(benchGeo, matBench, hardwareBenches.length);
  hardwareBenches.forEach((pod, idx) => {
    dummy.position.set(pod.x, 0.96, pod.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    benchInst.setMatrixAt(idx, dummy.matrix);
  });
  benchInst.instanceMatrix.needsUpdate = true;
  benchInst.computeBoundingSphere();
  root.add(benchInst);

  // 11C. Seated Builders & Glowing Laptops (Instanced across all pods for 6,200-scale crowd realism)
  const seatsPerCluster = 5;
  const totalBuilders = worldPods.length * seatsPerCluster;
  const builderTorsoGeo = trackGeo(new THREE.CylinderGeometry(0.18, 0.23, 0.58, 7));
  const builderHeadGeo = trackGeo(new THREE.SphereGeometry(0.145, 7, 6));
  const laptopGeo = trackGeo(new THREE.BoxGeometry(0.36, 0.24, 0.04));

  const matBuilderTorso = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.02 })
  );
  const matBuilderHead = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xd9a982, roughness: 0.78, metalness: 0.0 })
  );
  const matLaptopGlow = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.72,
      roughness: 0.2,
    })
  );

  const torsoInst = new THREE.InstancedMesh(builderTorsoGeo, matBuilderTorso, totalBuilders);
  const headInst = new THREE.InstancedMesh(builderHeadGeo, matBuilderHead, totalBuilders);
  const laptopInst = new THREE.InstancedMesh(laptopGeo, matLaptopGlow, totalBuilders);

  const shirtPalette = [0x1e293b, 0x334155, 0x0f766e, 0x1d4ed8, 0x475569, 0xe2e8f0, 0x7c2d12, 0x374151];

  let bIdx = 0;
  worldPods.forEach((pod, pIndex) => {
    for (let s = 0; s < seatsPerCluster; s++) {
      const ang = pod.rotationY + (s / seatsPerCluster) * Math.PI * 2;
      const seatRad = pod.isHardwareBench ? 1.15 : 1.38;
      const lapRad = pod.isHardwareBench ? 0.52 : 0.74;

      const bx = pod.x + Math.cos(ang) * seatRad;
      const bz = pod.z + Math.sin(ang) * seatRad;

      // Torso
      dummy.position.set(bx, 0.88, bz);
      dummy.rotation.set(0, -ang + Math.PI / 2, 0);
      dummy.scale.set(1, 0.94 + ((pIndex + s) % 3) * 0.06, 1);
      dummy.updateMatrix();
      torsoInst.setMatrixAt(bIdx, dummy.matrix);

      tmpColor.setHex(shirtPalette[(pIndex * 5 + s * 3) % shirtPalette.length]);
      torsoInst.setColorAt(bIdx, tmpColor);

      // Head
      dummy.position.set(bx, 1.32, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      headInst.setMatrixAt(bIdx, dummy.matrix);

      // Angled Glowing Laptop Screen facing the seated builder
      const lx = pod.x + Math.cos(ang) * lapRad;
      const lz = pod.z + Math.sin(ang) * lapRad;
      dummy.position.set(lx, 1.09, lz);
      dummy.rotation.set(-0.26, -ang + Math.PI / 2, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      laptopInst.setMatrixAt(bIdx, dummy.matrix);

      bIdx++;
    }
  });
  torsoInst.instanceMatrix.needsUpdate = true;
  if (torsoInst.instanceColor) torsoInst.instanceColor.needsUpdate = true;
  headInst.instanceMatrix.needsUpdate = true;
  laptopInst.instanceMatrix.needsUpdate = true;
  torsoInst.computeBoundingSphere();
  headInst.computeBoundingSphere();
  laptopInst.computeBoundingSphere();
  root.add(torsoInst, headInst, laptopInst);

  // ---------------------------------------------------------------------------
  // 12. ARCHED HANGAR SUPERSTRUCTURE (STEEL PORTAL TRUSSES + TRANSLUCENT ROOF)
  // ---------------------------------------------------------------------------
  const trussGroup = new THREE.Group();
  const roofMembraneGroup = new THREE.Group();
  root.add(trussGroup, roofMembraneGroup);

  const eaveH = 14.0;
  const ridgeH = 18.2;
  const bannerMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.verticalBanner,
      side: THREE.DoubleSide,
      roughness: 0.62,
    })
  );

  // Helper: constructs each pitched hangar wing in local space (width along X, length along Z)
  // and rotates the entire wing + roof membrane together by PI/2 when !runAlongZ so roof panels
  // sit 100% mathematically flush on top of every steel truss rafter!
  const addPortalWing = (
    x1Ft: number,
    y1Ft: number,
    x2Ft: number,
    y2Ft: number,
    bays: number,
    runAlongZ: boolean,
    skipStartBays = 0
  ) => {
    const p1 = cadToWorld(x1Ft, y1Ft, 0.14);
    const p2 = cadToWorld(x2Ft, y2Ft, 0.14);
    const wX = Math.abs(p2.x - p1.x);
    const wZ = Math.abs(p2.z - p1.z);
    const midX = (p1.x + p2.x) * 0.5;
    const midZ = (p1.z + p2.z) * 0.5;

    const span = runAlongZ ? wX : wZ;
    const length = runAlongZ ? wZ : wX;
    const halfSpan = span * 0.5;
    const rafterLen = Math.hypot(halfSpan, ridgeH - eaveH);
    const roofPitch = Math.atan2(ridgeH - eaveH, halfSpan);
    const columnGeo = trackGeo(createIBeamGeometry(eaveH, 0.62, 0.3));
    const rafterGeo = trackGeo(createIBeamGeometry(rafterLen, 0.56, 0.26));
    const kneeGeo = trackGeo(createIBeamGeometry(2.4, 0.34, 0.18));
    const tieGeo = trackGeo(new THREE.CylinderGeometry(0.09, 0.09, span, 8));
    const footingGeo = trackGeo(new THREE.BoxGeometry(1.1, 0.24, 1.1));

    const wingTrussGroup = new THREE.Group();
    wingTrussGroup.position.set(midX, 0.14, midZ);
    if (!runAlongZ) wingTrussGroup.rotation.y = Math.PI / 2;

    const wingRoofGroup = new THREE.Group();
    wingRoofGroup.position.set(midX, 0.14, midZ);
    if (!runAlongZ) wingRoofGroup.rotation.y = Math.PI / 2;

    for (let i = skipStartBays; i <= bays; i++) {
      const t = i / bays;
      const zOff = -length / 2 + t * length;

      const frame = new THREE.Group();
      frame.position.set(0, 0, zOff);

      for (const side of [-1, 1]) {
        // Universal-beam column (web across the span) on a concrete pad footing
        const col = new THREE.Mesh(columnGeo, matStructuralSteel);
        col.rotation.z = Math.PI / 2;
        col.position.set(side * halfSpan, eaveH / 2, 0);
        col.castShadow = !isSoftwareGl;
        frame.add(col);
        const footing = new THREE.Mesh(footingGeo, matKerb);
        footing.position.set(side * halfSpan, 0.12, 0);
        frame.add(footing);

        // Hang Zero to One banners strictly on perimeter columns high up (clear of Track Gantries)
        if (i % 2 === 1 && i < bays && (runAlongZ || side === 1)) {
          const flag = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.75, 4.1)), bannerMat);
          flag.position.set(side * (halfSpan - 0.5), eaveH - 2.6, 0);
          frame.add(flag);
        }

        const rafter = new THREE.Mesh(rafterGeo, matStructuralSteel);
        rafter.position.set(side * (halfSpan * 0.5), (eaveH + ridgeH) * 0.5, 0);
        rafter.rotation.z = side > 0 ? -roofPitch : roofPitch;
        rafter.castShadow = !isSoftwareGl;
        frame.add(rafter);

        // Haunch knee brace at the eave
        const knee = new THREE.Mesh(kneeGeo, matStructuralSteel);
        knee.position.set(side * (halfSpan - 1.1), eaveH - 0.6, 0);
        knee.rotation.z = side > 0 ? Math.PI / 4 : -Math.PI / 4;
        frame.add(knee);
      }

      const tie = new THREE.Mesh(tieGeo, matStructuralSteel);
      tie.rotation.z = Math.PI / 2;
      tie.position.set(0, eaveH, 0);
      frame.add(tie);

      wingTrussGroup.add(frame);
    }

    // Longitudinal eave beams + roof purlins tying the portal frames together
    const purlinGeo = trackGeo(new THREE.CylinderGeometry(0.07, 0.07, length, 6));
    for (const side of [-1, 1]) {
      for (let k = 0; k <= 4; k++) {
        const t = k / 4;
        const px = side * halfSpan * (1 - t);
        const py = eaveH + (ridgeH - eaveH) * t + 0.45;
        const purlin = new THREE.Mesh(purlinGeo, matStructuralSteel);
        purlin.rotation.x = Math.PI / 2;
        purlin.position.set(px, py, 0);
        wingTrussGroup.add(purlin);
      }
    }

    // Translucent tensioned white roof panels mathematically flush on rafters
    const coverStartZ = -length / 2 + (skipStartBays / bays) * length;
    const coverLen = length * (1 - skipStartBays / bays);
    const coverCenterZ = coverStartZ + coverLen * 0.5;
    for (const side of [-1, 1]) {
      const slopeHolder = new THREE.Group();
      slopeHolder.position.set(side * (halfSpan * 0.5), (eaveH + ridgeH) * 0.5 + 0.34, coverCenterZ);
      slopeHolder.rotation.z = side > 0 ? -roofPitch : roofPitch;
      const panelGeo = trackGeo(new THREE.PlaneGeometry(rafterLen, coverLen));
      const puv = panelGeo.attributes.uv as THREE.BufferAttribute;
      for (let k = 0; k < puv.count; k++) {
        // seams run down the slope every ~3 m (welded PVC strips)
        puv.setXY(k, (puv.getY(k) * coverLen) / 3, (puv.getX(k) * rafterLen) / 3);
      }
      const panel = new THREE.Mesh(panelGeo, matRoofMembrane);
      panel.rotation.x = -Math.PI / 2;
      panel.renderOrder = 6;
      panel.castShadow = !isSoftwareGl;
      panel.userData.isRoofMembrane = true;
      slopeHolder.add(panel);
      wingRoofGroup.add(slopeHolder);
    }

    trussGroup.add(wingTrussGroup);
    roofMembraneGroup.add(wingRoofGroup);
  };

  // North Wing Hangar (200 ft wide x 300 ft long)
  addPortalWing(0, 0, 200, 300, 7, true, 0);
  // Central Arena Hangar (starts clear of the 45° Center Stage deck for open proscenium sightlines)
  addPortalWing(120, 300, 450, 550, 7, false, 0);
  // South-East Hardware Extension Wing (140 ft wide x 80 ft deep)
  addPortalWing(450, 470, 590, 550, 3, false, 0);

  // ---------------------------------------------------------------------------
  // 13. SPONSOR PROMENADE BOOTHS (SP-1..SP-6), TBI VC PITCH POD & MENTOR DESKS
  // ---------------------------------------------------------------------------
  const vcScreenMatShared = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050607,
      emissive: 0xffffff,
      emissiveMap: textures.vcPitchScreen,
      emissiveIntensity: 0.7,
      roughness: 0.3,
    })
  );
  const sponsorCadXs = [225, 265, 305, 345, 385, 422];
  sponsorCadXs.forEach((sx, i) => {
    const pos = cadToWorld(sx, 428, 0.19);
    const booth = new THREE.Group();
    booth.position.set(pos.x, 0.19, pos.z);

    // Double-sided printed back wall (tension-fabric graphic on an aluminium frame)
    const printMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.sponsorSigns[i],
        emissive: 0xffffff,
        emissiveMap: textures.sponsorSigns[i],
        emissiveIntensity: 0.12,
        roughness: 0.7,
      })
    );
    const wall = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(5.0, 2.5, 0.12)),
      [matSteelTruss, matSteelTruss, matSteelTruss, matSteelTruss, printMat, printMat]
    );
    wall.position.set(0, 1.4, 0);
    wall.castShadow = !isSoftwareGl;
    booth.add(wall);

    // Demo counters on both faces: white laminate body, dark kick plate, wood-look worktop
    for (const side of [-1, 1]) {
      const counter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.4, 0.96, 0.6)), matCounterWhite);
      counter.position.set(0, 0.52, side * 1.05);
      counter.castShadow = !isSoftwareGl;
      const kick = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.36, 0.08, 0.56)), matDarkSteel);
      kick.position.set(0, 0.04, side * 1.05);
      const top = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.5, 0.04, 0.68)), matStageDeck);
      top.position.set(0, 1.02, side * 1.05);
      const demo = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(1.2, 0.68)), vcScreenMatShared);
      demo.position.set(side * 1.3, 1.9, side * 0.065);
      if (side < 0) demo.rotation.y = Math.PI;
      booth.add(counter, kick, top, demo);
    }

    // Illuminated header fascia on slim posts
    const fasciaMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.sponsorSigns[i],
        emissive: 0xffffff,
        emissiveMap: textures.sponsorSigns[i],
        emissiveIntensity: 0.45,
        roughness: 0.3,
      })
    );
    const fascia = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.4, 1.1, 0.22)), fasciaMat);
    fascia.position.set(0, 3.35, 0);
    booth.add(fascia);
    for (const px of [-2.55, 2.55]) {
      const post = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.1, 3.9, 0.1)), matSteelTruss);
      post.position.set(px, 1.95, 0);
      booth.add(post);
    }
    root.add(booth);
  });

  // TBI VC Pitch Pod Glass Pavilion at L-Junction (CAD 156, 316) with full interior pitch setup
  const vcPos = cadToWorld(156, 316, 0.19);
  const vcPod = new THREE.Group();
  vcPod.position.set(vcPos.x, 0.19, vcPos.z);
  const vcBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.2, 0.18, 6.4)), matDarkSteel);
  vcBase.position.y = 0.09;
  const vcGlass = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16, 3.8, 6.2)), matGlassCabin);
  vcGlass.position.y = 1.98;
  vcGlass.renderOrder = 4;
  const vcRoof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.6, 0.45, 6.8)), matDarkSteel);
  vcRoof.position.y = 4.05;
  const vcSign = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(9.5, 2.2, 0.24)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: textures.vcPitchSign,
        emissive: 0xffffff,
        emissiveMap: textures.vcPitchSign,
        emissiveIntensity: 0.55,
      })
    )
  );
  vcSign.position.set(0, 5.25, 0);

  // Interior VC pitch conference table, executive chairs & live startup pitch display
  const vcTable = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(7.6, 0.78, 2.1)), matStageDeck);
  vcTable.position.set(1.2, 0.56, 0);
  const vcScreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050607,
      emissive: 0xffffff,
      emissiveMap: textures.vcPitchScreen,
      emissiveIntensity: 0.8,
      roughness: 0.3,
    })
  );
  const vcScreen = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 2.2, 3.9)), vcScreenMat);
  vcScreen.position.set(-6.4, 2.05, 0);
  vcPod.add(vcBase, vcTable, vcScreen, vcGlass, vcRoof, vcSign);
  for (let c = 0; c < 4; c++) {
    for (const sideZ of [-1.45, 1.45]) {
      const chair = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.6, 0.85, 0.55)), matDarkSteel);
      chair.position.set(-1.4 + c * 1.75, 0.58, sideZ);
      vcPod.add(chair);
    }
  }
  root.add(vcPod);

  // Composite Mentor Helpdesks M-1 (CAD 92, 78) & M-2 (CAD 92, 224) along North Central Promenade
  const addMentorHelpdesk = (cadY: number, signTex: THREE.CanvasTexture) => {
    const pos = cadToWorld(92, cadY, 0.19);
    const desk = new THREE.Group();
    desk.position.set(pos.x, 0.19, pos.z);

    // Triage counter + glowing teal LED kickstrip
    const counter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(4.8, 1.06, 1.65)), matCounterWhite);
    counter.position.y = 0.53;
    const ledStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(4.6, 0.12, 1.72)), matLedAccentTeal);
    ledStrip.position.y = 0.92;
    desk.add(counter, ledStrip);

    // Dual gantry stanchions + double-sided illuminated MENTOR HELPDESK sign
    for (const px of [-2.25, 2.25]) {
      const post = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.16, 3.85, 0.16)), matSteelTruss);
      post.position.set(px, 1.92, 0);
      desk.add(post);
    }
    const signMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: signTex,
        emissive: 0xffffff,
        emissiveMap: signTex,
        emissiveIntensity: 0.62,
        roughness: 0.3,
      })
    );
    const header = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(4.9, 1.32, 0.24)),
      [matDarkSteel, matDarkSteel, matDarkSteel, matDarkSteel, signMat, signMat]
    );
    header.position.set(0, 3.35, 0);
    desk.add(header);

    // Two architecture consultation whiteboards flanking each Mentor Helpdesk
    const matWhiteboard = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.05 })
    );
    for (const wbX of [-3.35, 3.35]) {
      const easel = new THREE.Group();
      easel.position.set(wbX, 0, 0.25);
      easel.rotation.y = wbX < 0 ? 0.35 : -0.35;
      const frame = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.5, 1.1, 0.08)), matDarkSteel);
      frame.position.y = 1.48;
      const surface = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.38, 0.98, 0.1)), matWhiteboard);
      surface.position.y = 1.48;
      const leg = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.12, 1.4, 0.12)), matSteelTruss);
      leg.position.y = 0.7;
      easel.add(frame, surface, leg);
      desk.add(easel);
    }

    // 4 modern consultation stools
    for (const sx of [-1.6, -0.55, 0.55, 1.6]) {
      const stool = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.24, 0.2, 0.72, 8)), matSteelTruss);
      stool.position.set(sx, 0.36, 1.35);
      desk.add(stool);
    }

    root.add(desk);
  };
  addMentorHelpdesk(78, textures.mentorDeskM1Sign);
  addMentorHelpdesk(224, textures.mentorDeskM2Sign);

  // ---------------------------------------------------------------------------
  // 13B. STANDING MENTORS (TEAL), JUDGES/VCs (ROYAL BLUE) & MARSHALS (AMBER)
  // ---------------------------------------------------------------------------
  const roleFigures = generateArenaRoleFigures(tracks);
  const matRolePants = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85, metalness: 0.02 })
  );
  const matRoleVest = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, metalness: 0.05 })
  );
  const matClipboard = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5, metalness: 0.05 })
  );

  const standLegsGeo = trackGeo(new THREE.CylinderGeometry(0.15, 0.17, 0.84, 7));
  const standTorsoGeo = trackGeo(new THREE.CylinderGeometry(0.22, 0.19, 0.64, 7));
  const standHeadGeo = trackGeo(new THREE.SphereGeometry(0.15, 7, 6));
  const clipboardGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.3, 0.04));

  const roleLegsInst = new THREE.InstancedMesh(standLegsGeo, matRolePants, roleFigures.length);
  const roleTorsoInst = new THREE.InstancedMesh(standTorsoGeo, matRoleVest, roleFigures.length);
  const roleHeadInst = new THREE.InstancedMesh(standHeadGeo, matBuilderHead, roleFigures.length);
  const roleClipInst = new THREE.InstancedMesh(clipboardGeo, matClipboard, roleFigures.length);

  roleFigures.forEach((fig, idx) => {
    const baseY = 0.17;
    // Legs
    dummy.position.set(fig.x, baseY + 0.42, fig.z);
    dummy.rotation.set(0, fig.rotationY, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    roleLegsInst.setMatrixAt(idx, dummy.matrix);

    // Role-colored Torso Vest/Blazer
    dummy.position.set(fig.x, baseY + 1.15, fig.z);
    dummy.updateMatrix();
    roleTorsoInst.setMatrixAt(idx, dummy.matrix);
    const roleHex =
      fig.role === 'mentor' ? 0x14b8a6 : fig.role === 'judge' ? 0x2563eb : 0xf59e0b;
    tmpColor.setHex(roleHex);
    roleTorsoInst.setColorAt(idx, tmpColor);

    // Head
    dummy.position.set(fig.x, baseY + 1.64, fig.z);
    dummy.updateMatrix();
    roleHeadInst.setMatrixAt(idx, dummy.matrix);

    // Evaluation Clipboard / Tablet held forward
    const fwdX = Math.sin(fig.rotationY) * 0.28;
    const fwdZ = Math.cos(fig.rotationY) * 0.28;
    dummy.position.set(fig.x + fwdX, baseY + 1.12, fig.z + fwdZ);
    dummy.rotation.set(-0.45, fig.rotationY, 0);
    dummy.updateMatrix();
    roleClipInst.setMatrixAt(idx, dummy.matrix);
  });
  roleLegsInst.instanceMatrix.needsUpdate = true;
  roleTorsoInst.instanceMatrix.needsUpdate = true;
  if (roleTorsoInst.instanceColor) roleTorsoInst.instanceColor.needsUpdate = true;
  roleHeadInst.instanceMatrix.needsUpdate = true;
  roleClipInst.instanceMatrix.needsUpdate = true;
  roleLegsInst.computeBoundingSphere();
  roleTorsoInst.computeBoundingSphere();
  roleHeadInst.computeBoundingSphere();
  roleClipInst.computeBoundingSphere();
  root.add(roleLegsInst, roleTorsoInst, roleHeadInst, roleClipInst);

  // ---------------------------------------------------------------------------
  // 13C. 24-HOUR VENUE OPS: HIGH-BAY LEDS, WI-FI 6E MASTS, HYDRATION, EXITS,
  //      EMERGENCY AMBULANCE & 1,050 kVA DG GENERATOR YARD
  // ---------------------------------------------------------------------------
  // Overhead High-Bay LED Pendant Fixtures suspended beneath Hangar Trusses
  const highBayCoords: Array<[number, number]> = [];
  for (let yFt = 32; yFt <= 270; yFt += 48) {
    highBayCoords.push([46, yFt], [148, yFt]);
  }
  for (let xFt = 168; xFt <= 425; xFt += 52) {
    highBayCoords.push([xFt, 348], [xFt, 428], [xFt, 502]);
  }
  for (let xFt = 478; xFt <= 565; xFt += 42) {
    highBayCoords.push([xFt, 508]);
  }
  const matHighBayLed = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff4e4,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    })
  );
  const matHighBayHousing = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.45, metalness: 0.7 })
  );
  // UFO-style LED high-bay: finned housing, diffuser lens underneath, suspension drop rod
  const highBayHousingGeo = trackGeo(new THREE.CylinderGeometry(0.38, 0.46, 0.18, 18));
  const highBayLensGeo = trackGeo(new THREE.CircleGeometry(0.42, 18));
  highBayLensGeo.rotateX(Math.PI / 2);
  const highBayRodGeo = trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 1.6, 4));
  const highBayInst = new THREE.InstancedMesh(highBayHousingGeo, matHighBayHousing, highBayCoords.length);
  const highBayLensInst = new THREE.InstancedMesh(highBayLensGeo, matHighBayLed, highBayCoords.length);
  const highBayRodInst = new THREE.InstancedMesh(highBayRodGeo, matHighBayHousing, highBayCoords.length);
  highBayCoords.forEach(([hx, hy], idx) => {
    const wp = cadToWorld(hx, hy, 13.2);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.position.set(wp.x, 13.2, wp.z);
    dummy.updateMatrix();
    highBayInst.setMatrixAt(idx, dummy.matrix);
    dummy.position.set(wp.x, 13.105, wp.z);
    dummy.updateMatrix();
    highBayLensInst.setMatrixAt(idx, dummy.matrix);
    dummy.position.set(wp.x, 14.1, wp.z);
    dummy.updateMatrix();
    highBayRodInst.setMatrixAt(idx, dummy.matrix);
  });
  for (const inst of [highBayInst, highBayLensInst, highBayRodInst]) {
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    trussGroup.add(inst);
  }

  // 6 High-Density Wi-Fi 6E Access Point Masts (matches CAD AP-6E nodes)
  const wifiNodesCad: Array<[number, number]> = [
    [92, 40],
    [92, 266],
    [184, 356],
    [331, 318],
    [432, 428],
    [572, 486],
  ];
  wifiNodesCad.forEach(([wx, wy]) => {
    const wp = cadToWorld(wx, wy, 0.18);
    const mast = new THREE.Group();
    mast.position.set(wp.x, 0.18, wp.z);
    // Tripod-mounted ceiling-style Wi-Fi 6E access point (white disc, status LED)
    const pole = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.035, 0.05, 4.6, 8)), matSteelTruss);
    pole.position.y = 2.3;
    const ap = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.15, 0.16, 0.045, 20)), matCounterWhite);
    ap.position.y = 4.62;
    const led = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.012, 6, 4)), matLedAccentBlue);
    led.position.set(0, 4.6, 0.15);
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      const footLeg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.9, 5)), matDarkSteel);
      footLeg.position.set(Math.cos(a) * 0.3, 0.33, Math.sin(a) * 0.3);
      footLeg.rotation.set(Math.sin(a) * 0.75, 0, -Math.cos(a) * 0.75);
      mast.add(footLeg);
    }
    mast.add(pole, ap, led);
    root.add(mast);
  });

  // 4 Continuous 24-Hour Coffee & Hydration Stations
  const hydrationSpotsCad: Array<[number, number, number]> = [
    [186, 120, Math.PI / 2],
    [186, 250, Math.PI / 2],
    [224, 456, 0],
    [426, 456, 0],
  ];
  const hydrationMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.hydrationSign,
      emissive: 0xffffff,
      emissiveMap: textures.hydrationSign,
      emissiveIntensity: 0.45,
      roughness: 0.3,
    })
  );
  hydrationSpotsCad.forEach(([hx, hy, rotY]) => {
    const wp = cadToWorld(hx, hy, 0.19);
    const bar = new THREE.Group();
    bar.position.set(wp.x, 0.19, wp.z);
    bar.rotation.y = rotY;
    const counter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(4.0, 1.0, 1.4)), matCounterWhite);
    counter.position.y = 0.5;
    for (const ux of [-1.1, 0, 1.1]) {
      const urn = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.2, 0.22, 0.58, 10)), matSteelTruss);
      urn.position.set(ux, 1.28, 0);
      bar.add(urn);
    }
    for (const px of [-1.85, 1.85]) {
      const p = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 3.2, 0.14)), matSteelTruss);
      p.position.set(px, 1.6, 0);
      bar.add(p);
    }
    const header = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(4.1, 1.0, 0.2)),
      [matDarkSteel, matDarkSteel, matDarkSteel, matDarkSteel, hydrationMat, hydrationMat]
    );
    header.position.set(0, 2.95, 0);
    bar.add(counter, header);
    root.add(bar);
  });

  // Emergency Exit Arches E1 (North East Perimeter) & E2 (SE Hardware Perimeter)
  const exitSignMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.exitSign,
      emissive: 0xffffff,
      emissiveMap: textures.exitSign,
      emissiveIntensity: 0.65,
      roughness: 0.25,
    })
  );
  const exitArchesCad: Array<[number, number, number]> = [
    [201, 224, Math.PI / 2],
    [556, 549, 0],
  ];
  exitArchesCad.forEach(([ex, ey, rotY]) => {
    const wp = cadToWorld(ex, ey, 0.16);
    const arch = new THREE.Group();
    arch.position.set(wp.x, 0.16, wp.z);
    arch.rotation.y = rotY;
    for (const px of [-2.4, 2.4]) {
      const col = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 3.8, 0.28)), matLedAccentTeal);
      col.position.set(px, 1.9, 0);
      arch.add(col);
    }
    const board = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(5.1, 1.05, 0.22)),
      [matDarkSteel, matDarkSteel, matDarkSteel, matDarkSteel, exitSignMat, exitSignMat]
    );
    board.position.set(0, 3.55, 0);
    arch.add(board);
    root.add(arch);
  });

  // 24/7 Emergency Medical Ambulance stationed outside West Medical Bay (CAD -24, 524)
  const ambPos = cadToWorld(-24, 524, 0.02);
  const ambulance = new THREE.Group();
  ambulance.position.set(ambPos.x, 0.02, ambPos.z);
  const matAmbWhite = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28, metalness: 0.15 })
  );
  const matAmbRed = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: 0x991b1b, emissiveIntensity: 0.25, roughness: 0.35 })
  );
  const ambBox = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.3, 2.15, 4.4)), matAmbWhite);
  ambBox.position.set(0, 1.48, -0.7);
  const ambCab = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.18, 1.65, 2.1)), matAmbWhite);
  ambCab.position.set(0, 1.24, 2.45);
  const ambStripe = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.34, 0.28, 4.45)), matAmbRed);
  ambStripe.position.set(0, 1.15, -0.7);
  const ambGlass = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.05, 0.72, 0.12)), matDarkSteel);
  ambGlass.position.set(0, 1.56, 3.5);
  const ambLightbar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.4, 0.22, 0.32)), matLedAccentBlue);
  ambLightbar.position.set(0, 2.62, 1.25);
  ambulance.add(ambBox, ambCab, ambStripe, ambGlass, ambLightbar);
  const ambWheelGeo = trackGeo(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10));
  const ambTireMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x171717, roughness: 0.9 }));
  for (const wx of [-1.08, 1.08]) {
    for (const wz of [-1.8, 2.1]) {
      const wheel = new THREE.Mesh(ambWheelGeo, ambTireMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(wx, 0.42, wz);
      ambulance.add(wheel);
    }
  }
  root.add(ambulance);

  // 1,050 kVA Synchronized Acoustic DG Power Yard on SW Utility Pad (CAD -50, 448)
  const dgPos = cadToWorld(-50, 448, 0.04);
  const dgYard = new THREE.Group();
  dgYard.position.set(dgPos.x, 0.04, dgPos.z);
  const dgPad = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(10.5, 0.2, 18.5)), matArenaConcrete);
  dgPad.position.y = 0.1;
  dgPad.receiveShadow = true;
  dgYard.add(dgPad);
  const matDgBody = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.52, metalness: 0.42 })
  );
  for (let d = 0; d < 3; d++) {
    const unit = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.6, 2.5, 3.4)), matDgBody);
    unit.position.set(0, 1.45, -5.6 + d * 5.6);
    const exhaust = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.18, 0.18, 1.6, 8)), matSteelTruss);
    exhaust.position.set(2.1, 3.3, -5.6 + d * 5.6);
    const trim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.66, 0.22, 3.46)), barrierMat);
    trim.position.set(0, 2.45, -5.6 + d * 5.6);
    dgYard.add(unit, exhaust, trim);
  }
  root.add(dgYard);

  // ---------------------------------------------------------------------------
  // 14. 25-LANE EXPRESS QR CHECK-IN PLAZAS (GATE A NORTH + GATE B SOUTH)
  // ---------------------------------------------------------------------------
  const kioskPedestalGeo = trackGeo(new THREE.BoxGeometry(0.5, 1.1, 0.4));
  const kioskScreenGeo = trackGeo(new THREE.BoxGeometry(0.46, 0.32, 0.03));
  const kioskScannerGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.02, 0.12));
  const stanchionPostGeo = trackGeo(new THREE.CylinderGeometry(0.03, 0.03, 1.0, 8));
  const stanchionBeltGeo = trackGeo(new THREE.BoxGeometry(0.02, 0.05, 1.8));
  const kioskScreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x050607,
      emissive: 0xffffff,
      emissiveMap: textures.hologramBeaconSign,
      emissiveIntensity: 0.7,
      roughness: 0.25,
    })
  );
  const addCheckInArch = (
    cadX: number,
    cadY: number,
    widthM: number,
    lanes: number,
    signTex: THREE.CanvasTexture
  ) => {
    const grp = new THREE.Group();
    const pos = cadToWorld(cadX, cadY, 0.05);
    grp.position.set(pos.x, 0.05, pos.z);

    // Two gantry towers + overhead banner arch
    for (const sx of [-widthM / 2, widthM / 2]) {
      const col = new THREE.Mesh(boxTruss(6.8, 0.52), matSteelTruss);
      col.rotation.z = Math.PI / 2;
      col.position.set(sx, 3.4, 0);
      col.castShadow = !isSoftwareGl;
      grp.add(col);
    }
    const signMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: signTex,
        emissive: 0xffffff,
        emissiveMap: signTex,
        emissiveIntensity: 0.45,
        roughness: 0.3,
      })
    );
    const archBanner = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(widthM + 1.0, 2.2, 0.55)),
      [matDarkSteel, matDarkSteel, matDarkSteel, matDarkSteel, signMat, signMat]
    );
    archBanner.position.set(0, 6.0, 0);
    grp.add(archBanner);

    // Express QR kiosks: white pedestal, tilted touchscreen, scanner glow; belt stanchions form lanes
    const step = (widthM - 3) / Math.max(1, lanes - 1);
    for (let l = 0; l < lanes; l++) {
      const kx = -widthM / 2 + 1.5 + l * step;
      const pedestal = new THREE.Mesh(kioskPedestalGeo, matCounterWhite);
      pedestal.position.set(kx, 0.55, 0);
      pedestal.castShadow = !isSoftwareGl;
      const screen = new THREE.Mesh(kioskScreenGeo, kioskScreenMat);
      screen.position.set(kx, 1.16, 0.06);
      screen.rotation.x = -0.5;
      const scanner = new THREE.Mesh(kioskScannerGeo, matLedAccentTeal);
      scanner.position.set(kx, 0.92, 0.2);
      grp.add(pedestal, screen, scanner);
      if (l < lanes - 1) {
        for (const sz of [1.4, 3.2]) {
          const post = new THREE.Mesh(stanchionPostGeo, matSteelTruss);
          post.position.set(kx + step / 2, 0.5, sz * (cadY < 0 ? -1 : 1));
          grp.add(post);
        }
        const belt = new THREE.Mesh(stanchionBeltGeo, matDarkSteel);
        belt.position.set(kx + step / 2, 0.9, 2.3 * (cadY < 0 ? -1 : 1));
        grp.add(belt);
      }
    }
    root.add(grp);
  };

  // One entry only: Gate A at the North Wing's north-west corner, next to the CU bus bays
  addCheckInArch(40, -14, 24, 12, textures.gateASign);

  // ---------------------------------------------------------------------------
  // 15. DUAL-WING STAGE SIGHTLINE RAYS OVERLAY (TOGGLEABLE)
  // ---------------------------------------------------------------------------
  const sightlinesGroup = new THREE.Group();
  sightlinesGroup.visible = false;
  root.add(sightlinesGroup);

  const sightTargets: Array<{ from: [number, number]; to: [number, number]; color: number }> = [
    { from: [68, 340], to: [44, 65], color: 0x10b981 },
    { from: [82, 354], to: [92, 35], color: 0x10b981 },
    { from: [96, 368], to: [152, 65], color: 0x10b981 },
    { from: [110, 398], to: [380, 355], color: 0x3b82f6 },
    { from: [110, 424], to: [435, 428], color: 0x0d9488 },
    { from: [110, 448], to: [515, 505], color: 0x3b82f6 },
  ];

  sightTargets.forEach(({ from, to, color }) => {
    const a = cadToWorld(from[0], from[1], 5.6);
    const b = cadToWorld(to[0], to[1], 3.4);
    const curve = new THREE.LineCurve3(
      new THREE.Vector3(a.x, a.y, a.z),
      new THREE.Vector3(b.x, b.y, b.z)
    );
    const tube = new THREE.Mesh(
      trackGeo(new THREE.TubeGeometry(curve, 8, 0.24, 6, false)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.72,
        })
      )
    );
    sightlinesGroup.add(tube);
  });

  // ---------------------------------------------------------------------------
  // 16. COMPOSITE CHANDIGARH UNIVERSITY YELLOW BUSES & LUSH CAMPUS TREE GROVES
  // ---------------------------------------------------------------------------
  const matBusYellow = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.32, metalness: 0.35 })
  );
  const matBusRoof = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.48, metalness: 0.15 })
  );
  const matBusWindow = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.14, metalness: 0.65 })
  );
  const matTire = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x171717, roughness: 0.9, metalness: 0.05 })
  );

  const busPositionsCad: Array<[number, number, number]> = [
    [-46, 55, 0.04],
    [-46, 118, -0.02],
    [-46, 182, 0.01],
    [-46, 255, 0.0],
    [-72, 92, 0.02],
    [-72, 165, -0.03],
  ];

  const busGroups: THREE.Group[] = [];
  busPositionsCad.forEach(([bx, by, rot]) => {
    const bus = new THREE.Group();
    busGroups.push(bus);
    const wp = cadToWorld(bx, by, 0.02);
    bus.position.set(wp.x, 0.02, wp.z);
    bus.rotation.y = rot;

    const hull = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.6, 2.35, 11.2)), matBusYellow);
    hull.position.y = 1.65;
    hull.castShadow = !isSoftwareGl;
    bus.add(hull);

    const windowBand = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(2.66, 0.95, 10.6)),
      matBusWindow
    );
    windowBand.position.y = 2.08;
    bus.add(windowBand);

    const roofCap = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(2.45, 0.35, 10.8)), matBusRoof);
    roofCap.position.y = 2.95;
    bus.add(roofCap);

    // 4 wheels
    const wheelGeo = trackGeo(new THREE.CylinderGeometry(0.52, 0.52, 0.36, 12));
    for (const wx of [-1.25, 1.25]) {
      for (const wz of [-3.4, 3.4]) {
        const wMesh = new THREE.Mesh(wheelGeo, matTire);
        wMesh.rotation.z = Math.PI / 2;
        wMesh.position.set(wx, 0.52, wz);
        bus.add(wMesh);
      }
    }
    root.add(bus);
  });

  // Campus Tree Groves (Composite 2-layer InstancedMesh framing the L-wing like Fig. 1!)
  const treeCoords: Array<[number, number, number]> = [];
  // Dense lush parkland grove in the inner NE L-pocket (CAD x=225..580, y=-40..275)
  for (let gx = 235; gx <= 575; gx += 34) {
    for (let gy = -20; gy <= 265; gy += 36) {
      const jitterX = ((gx * 7 + gy * 13) % 19) - 9;
      const jitterY = ((gx * 11 + gy * 5) % 19) - 9;
      const scale = 0.85 + (((gx + gy) % 7) / 7) * 0.42;
      treeCoords.push([gx + jitterX, gy + jitterY, scale]);
    }
  }
  // West & North perimeter boulevard trees
  for (let gy = -40; gy <= 560; gy += 48) {
    treeCoords.push([-108, gy, 0.95 + ((gy % 5) / 10)]);
  }
  for (let gx = -80; gx <= 590; gx += 52) {
    // Keep the bus lane, Gate A arrival plaza and Academic Block A3 forecourt clear
    if (gx >= -100 && gx <= 325) continue;
    treeCoords.push([gx, -96, 1.0 + ((Math.abs(gx) % 5) / 12)]);
  }

  const trunkGeo = trackGeo(new THREE.CylinderGeometry(0.28, 0.45, 3.6, 7));
  const crownGeoA = trackGeo(new THREE.DodecahedronGeometry(3.3, 1));
  const crownGeoB = trackGeo(new THREE.DodecahedronGeometry(2.4, 1));

  const matTrunk = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x5c4332, roughness: 0.92, metalness: 0.0 })
  );
  const matFoliage = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.0 })
  );

  const trunkInst = new THREE.InstancedMesh(trunkGeo, matTrunk, treeCoords.length);
  const crownInstA = new THREE.InstancedMesh(crownGeoA, matFoliage, treeCoords.length);
  const crownInstB = new THREE.InstancedMesh(crownGeoB, matFoliage, treeCoords.length);

  const foliageGreens = [0x3d6b35, 0x4b7a3d, 0x2f5a2c, 0x5d8242, 0x3b6338];
  treeCoords.forEach(([tx, ty, sc], i) => {
    const wp = cadToWorld(tx, ty, 0);
    dummy.position.set(wp.x, 1.8 * sc, wp.z);
    dummy.rotation.set(0, i * 0.7, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(wp.x, 5.2 * sc, wp.z);
    dummy.scale.set(sc * 1.15, sc * 0.92, sc * 1.15);
    dummy.updateMatrix();
    crownInstA.setMatrixAt(i, dummy.matrix);

    dummy.position.set(wp.x + 1.4 * sc, 6.8 * sc, wp.z - 0.9 * sc);
    dummy.scale.set(sc, sc * 0.85, sc);
    dummy.updateMatrix();
    crownInstB.setMatrixAt(i, dummy.matrix);

    tmpColor.setHex(foliageGreens[i % foliageGreens.length]);
    crownInstA.setColorAt(i, tmpColor);
    tmpColor.offsetHSL(0.01, 0.04, 0.06);
    crownInstB.setColorAt(i, tmpColor);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInstA.instanceMatrix.needsUpdate = true;
  crownInstB.instanceMatrix.needsUpdate = true;
  if (crownInstA.instanceColor) crownInstA.instanceColor.needsUpdate = true;
  if (crownInstB.instanceColor) crownInstB.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  crownInstA.computeBoundingSphere();
  crownInstB.computeBoundingSphere();
  root.add(trunkInst, crownInstA, crownInstB);

  // Ornamental Potted Palms lining the North Central Promenade (clear of Mentor Helpdesks M-1 & M-2)
  const palmYs = [24, 50, 114, 152, 188, 258, 286];
  const planterGeo = trackGeo(new THREE.CylinderGeometry(0.62, 0.48, 0.85, 8));
  const palmCrownGeo = trackGeo(new THREE.ConeGeometry(1.5, 2.2, 7));
  const matPlanter = trackMat(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.7 }));
  const matPalmLeaf = trackMat(new THREE.MeshStandardMaterial({ color: 0x2e7d32, roughness: 0.78 }));

  const pottedPalmCrowns: THREE.Mesh[] = [];
  palmYs.forEach((py) => {
    const wp = cadToWorld(92, py, 0.19);
    const pot = new THREE.Mesh(planterGeo, matPlanter);
    pot.position.set(wp.x, 0.62, wp.z);
    const crown = new THREE.Mesh(palmCrownGeo, matPalmLeaf);
    crown.position.set(wp.x, 2.2, wp.z);
    crown.rotation.x = Math.PI;
    pottedPalmCrowns.push(crown);
    root.add(pot, crown);
  });

  // Campus Avenue Streetlamps along West Bus Lane & South Arrival Boulevard
  const lampCoordsCad: Array<[number, number]> = [
    [-22, 40], [-22, 130], [-22, 220], [-22, 310], [-22, 400], [-22, 490],
    [40, 588], [130, 588], [220, 588], [310, 588], [400, 588], [490, 588],
  ];
  const matStreetLampGlow = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xffd9a0,
      emissiveIntensity: 0.75,
      roughness: 0.25,
    })
  );
  // Galvanised tapered pole + outreach arm + flat LED lantern (lens facing down)
  const lampPoleGeo = trackGeo(new THREE.CylinderGeometry(0.06, 0.12, 8.0, 8));
  const lampArmGeo = trackGeo(new THREE.CylinderGeometry(0.04, 0.04, 1.6, 6));
  lampArmGeo.rotateZ(Math.PI / 2);
  const lampHeadGeo = trackGeo(new THREE.BoxGeometry(0.75, 0.12, 0.32));
  const lampLensGeo = trackGeo(new THREE.PlaneGeometry(0.62, 0.24));
  lampLensGeo.rotateX(Math.PI / 2);
  const matLampPole = trackMat(new THREE.MeshStandardMaterial({ color: 0x8c9196, roughness: 0.5, metalness: 0.8 }));
  const lampPoleInst = new THREE.InstancedMesh(lampPoleGeo, matLampPole, lampCoordsCad.length);
  const lampArmInst = new THREE.InstancedMesh(lampArmGeo, matLampPole, lampCoordsCad.length);
  const lampHeadInst = new THREE.InstancedMesh(lampHeadGeo, matLampPole, lampCoordsCad.length);
  const lampLensInst = new THREE.InstancedMesh(lampLensGeo, matStreetLampGlow, lampCoordsCad.length);
  const lampWorld: Array<{ x: number; z: number; ax: number; az: number }> = [];
  lampCoordsCad.forEach(([lx, ly], idx) => {
    const wp = cadToWorld(lx, ly, 0);
    // West-side lamps reach over the bus lane (-X), south lamps reach over the avenue (+Z)
    const westSide = lx < 0;
    const yaw = westSide ? 0 : -Math.PI / 2;
    const ax = westSide ? -0.75 : 0;
    const az = westSide ? 0 : 0.75;
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.position.set(wp.x, 4.0, wp.z);
    dummy.updateMatrix();
    lampPoleInst.setMatrixAt(idx, dummy.matrix);
    dummy.rotation.set(0, yaw, 0);
    dummy.position.set(wp.x + ax, 7.9, wp.z + az);
    dummy.updateMatrix();
    lampArmInst.setMatrixAt(idx, dummy.matrix);
    dummy.position.set(wp.x + ax * 2, 7.92, wp.z + az * 2);
    dummy.updateMatrix();
    lampHeadInst.setMatrixAt(idx, dummy.matrix);
    dummy.position.set(wp.x + ax * 2, 7.855, wp.z + az * 2);
    dummy.updateMatrix();
    lampLensInst.setMatrixAt(idx, dummy.matrix);
    lampWorld.push({ x: wp.x + ax * 2, z: wp.z + az * 2, ax, az });
  });
  for (const inst of [lampPoleInst, lampArmInst, lampHeadInst, lampLensInst]) {
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = inst !== lampLensInst && !isSoftwareGl;
    root.add(inst);
  }

  // Matching Chandigarh University Campus Academic Blocks framing the far west horizon
  const horizonBlocks: Array<{ cx: number; cy: number; w: number; d: number; h: number }> = [
    { cx: -190, cy: 115, w: 38, d: 66, h: 24 },
    { cx: -195, cy: 365, w: 42, d: 58, h: 21 },
  ];
  horizonBlocks.forEach((hb) => {
    const wp = cadToWorld(hb.cx, hb.cy, 0);
    const blk = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(hb.w, hb.h, hb.d)),
      [matBuildingWall, matBuildingWall, matRoofConcrete, matRoofConcrete, matBuildingWall, matBuildingWall]
    );
    blk.position.set(wp.x, hb.h / 2, wp.z);
    const cap = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(hb.w + 0.5, 1.0, hb.d + 0.5)),
      matCuConcreteWhite
    );
    cap.position.set(wp.x, hb.h + 0.5, wp.z);
    root.add(blk, cap);
  });

  // Queued Arriving Builders lined up outside Express QR Gates A & B
  const queuePoints: Array<[number, number]> = [];
  for (let lane = 0; lane < 8; lane++) {
    for (let row = 0; row < 5; row++) {
      queuePoints.push([6 + lane * 8, -27 - row * 5]); // Gate A entry line
    }
  }
  // Builders stepping off the buses and crossing toward the entry line
  for (const [qx, qy] of [[-14, -22], [-8, -30], [-20, -34], [-4, -40], [-26, -26], [-12, -46]] as Array<[number, number]>) {
    queuePoints.push([qx, qy]);
  }
  const qTorsoInst = new THREE.InstancedMesh(standTorsoGeo, matBuilderTorso, queuePoints.length);
  const qHeadInst = new THREE.InstancedMesh(standHeadGeo, matBuilderHead, queuePoints.length);
  queuePoints.forEach(([qx, qy], idx) => {
    const wp = cadToWorld(qx, qy, 0.04);
    dummy.position.set(wp.x, 1.02, wp.z);
    dummy.rotation.set(0, qy < 0 ? 0 : Math.PI, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    qTorsoInst.setMatrixAt(idx, dummy.matrix);
    tmpColor.setHex(shirtPalette[(idx * 7) % shirtPalette.length]);
    qTorsoInst.setColorAt(idx, tmpColor);

    dummy.position.set(wp.x, 1.52, wp.z);
    dummy.updateMatrix();
    qHeadInst.setMatrixAt(idx, dummy.matrix);
  });
  qTorsoInst.instanceMatrix.needsUpdate = true;
  if (qTorsoInst.instanceColor) qTorsoInst.instanceColor.needsUpdate = true;
  qHeadInst.instanceMatrix.needsUpdate = true;
  qTorsoInst.computeBoundingSphere();
  qHeadInst.computeBoundingSphere();
  root.add(qTorsoInst, qHeadInst);

  // ---------------------------------------------------------------------------
  // 16B. 8 PLAYABLE WALKABLE EXPLORER CHARACTERS & INTERACTIVE 3D HOLOGRAM POINTS
  // ---------------------------------------------------------------------------
  const explorerAreas = buildExplorerAreas(tracks);
  const explorerGroup = new THREE.Group();
  explorerGroup.name = 'PlayableExplorersAndHolograms';
  root.add(explorerGroup);

  const matHitboxInvisible = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    })
  );
  const matExplorerPants = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x162235, roughness: 0.78, metalness: 0.08 })
  );
  const matExplorerShoe = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.52, metalness: 0.05 })
  );
  const matExplorerSkin = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xe6b692, roughness: 0.62, metalness: 0.04 })
  );
  const matExplorerHair = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.85, metalness: 0.05 })
  );
  const matExplorerPack = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.65, metalness: 0.25 })
  );
  const matExplorerVisor = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5eead4,
      emissive: 0x2dd4bf,
      emissiveIntensity: 1.4,
      roughness: 0.18,
      metalness: 0.5,
    })
  );
  const matLanyard = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0x5eead4,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    })
  );
  const matPlinthSteel = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x132030, roughness: 0.42, metalness: 0.72 })
  );
  const matHoloLens = trackMat(
    new THREE.MeshBasicMaterial({ color: 0x5eead4 })
  );
  const matHoloFrame = trackMat(
    new THREE.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.92 })
  );
  const matHoloHalo = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x14b8a6,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  // Shared geometries for all 8 playable characters & 8 hologram points
  const legGeo = trackGeo(new THREE.BoxGeometry(0.17, 0.68, 0.20));
  const shoeGeo = trackGeo(new THREE.BoxGeometry(0.19, 0.13, 0.29));
  const torsoGeo = trackGeo(new THREE.BoxGeometry(0.46, 0.62, 0.28));
  const lanyardGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.19, 0.03));
  const packGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.42, 0.17));
  const packStripGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.05, 0.025));
  const armGeo = trackGeo(new THREE.BoxGeometry(0.13, 0.54, 0.15));
  const headGeo = trackGeo(new THREE.SphereGeometry(0.165, 14, 12));
  const hairGeo = trackGeo(new THREE.SphereGeometry(0.174, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58));
  const visorGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.055, 0.08));
  const markerDiamondGeo = trackGeo(new THREE.OctahedronGeometry(0.22, 0));
  const charRingGeo = trackGeo(new THREE.RingGeometry(0.52, 0.74, 28));
  const charInnerDiscGeo = trackGeo(new THREE.CircleGeometry(0.52, 24));
  const charHitGeo = trackGeo(new THREE.CylinderGeometry(0.92, 0.92, 2.6, 10));

  const plinthGeo = trackGeo(new THREE.CylinderGeometry(1.18, 1.38, 0.24, 6));
  const emitterCoreGeo = trackGeo(new THREE.CylinderGeometry(0.34, 0.46, 0.32, 8));
  const emitterLensGeo = trackGeo(new THREE.CircleGeometry(0.30, 20));
  const holoOuterRingGeo = trackGeo(new THREE.RingGeometry(1.36, 1.62, 32));
  const holoInnerRingGeo = trackGeo(new THREE.RingGeometry(0.74, 0.96, 32));
  const holoBeamGeo = trackGeo(new THREE.CylinderGeometry(1.12, 0.36, 1.15, 18, 1, true));
  const holoCrystalGeo = trackGeo(new THREE.OctahedronGeometry(0.34, 0));
  const holoBeaconSignGeo = trackGeo(new THREE.PlaneGeometry(2.8, 0.88));
  const holoScreenPlaneGeo = trackGeo(new THREE.PlaneGeometry(5.5, 3.45));
  const holoHaloPlaneGeo = trackGeo(new THREE.PlaneGeometry(5.8, 3.75));
  const holoFrameTopGeo = trackGeo(new THREE.BoxGeometry(5.62, 0.08, 0.05));
  const holoFrameSideGeo = trackGeo(new THREE.BoxGeometry(0.08, 3.57, 0.05));
  const holoHitGeo = trackGeo(new THREE.CylinderGeometry(1.65, 1.65, 3.8, 10));

  interface ExplorerRig {
    area: ExplorerAreaConfig;
    rootGroup: THREE.Group;
    leftLegPivot: THREE.Group;
    rightLegPivot: THREE.Group;
    leftArmPivot: THREE.Group;
    rightArmPivot: THREE.Group;
    bodyGroup: THREE.Group;
    markerMesh: THREE.Mesh;
    ringMat: THREE.MeshBasicMaterial;
    discMat: THREE.MeshBasicMaterial;
    markerMat: THREE.MeshBasicMaterial;
  }

  interface HologramRig {
    area: ExplorerAreaConfig;
    baseGroup: THREE.Group;
    beamMat: THREE.MeshBasicMaterial;
    crystalMesh: THREE.Mesh;
    beaconSignMesh: THREE.Mesh;
    screenGroup: THREE.Group;
    currentScale: number;
  }

  const explorerRigs = new Map<ExplorerAreaId, ExplorerRig>();
  const hologramRigs = new Map<ExplorerAreaId, HologramRig>();

  explorerAreas.forEach((area) => {
    const accentColor = new THREE.Color(area.accentHex);

    // --- A. Playable Articulated Explorer Character ---
    const charRoot = new THREE.Group();
    charRoot.name = `Explorer_${area.id}`;
    charRoot.position.set(area.spawnPos.x, 0.17, area.spawnPos.z);
    charRoot.rotation.y = area.spawnYawRad;
    explorerGroup.add(charRoot);

    const ringMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: accentColor,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
      })
    );
    const ringMesh = new THREE.Mesh(charRingGeo, ringMat);
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.y = 0.03;
    charRoot.add(ringMesh);

    const discMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: accentColor,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const discMesh = new THREE.Mesh(charInnerDiscGeo, discMat);
    discMesh.rotation.x = -Math.PI / 2;
    discMesh.position.y = 0.025;
    charRoot.add(discMesh);

    const bodyGroup = new THREE.Group();
    charRoot.add(bodyGroup);

    const hoodieMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: accentColor,
        emissive: accentColor,
        emissiveIntensity: 0.28,
        roughness: 0.55,
        metalness: 0.12,
      })
    );

    // Legs with hip pivots
    const makeLeg = (xOff: number): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(xOff, 0.78, 0);
      const legMesh = new THREE.Mesh(legGeo, matExplorerPants);
      legMesh.position.set(0, -0.34, 0);
      const shoeMesh = new THREE.Mesh(shoeGeo, matExplorerShoe);
      shoeMesh.position.set(0, -0.71, 0.05);
      pivot.add(legMesh, shoeMesh);
      bodyGroup.add(pivot);
      return pivot;
    };
    const leftLegPivot = makeLeg(-0.13);
    const rightLegPivot = makeLeg(0.13);

    // Torso, badge lanyard, and glowing tech backpack
    const torsoMesh = new THREE.Mesh(torsoGeo, hoodieMat);
    torsoMesh.position.set(0, 1.11, 0);
    const lanyardMesh = new THREE.Mesh(lanyardGeo, matLanyard);
    lanyardMesh.position.set(0, 1.13, 0.15);
    const packMesh = new THREE.Mesh(packGeo, matExplorerPack);
    packMesh.position.set(0, 1.13, -0.21);
    const packStrip = new THREE.Mesh(packStripGeo, matExplorerVisor);
    packStrip.position.set(0, 1.24, -0.30);
    bodyGroup.add(torsoMesh, lanyardMesh, packMesh, packStrip);

    // Arms with shoulder pivots
    const makeArm = (xOff: number): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(xOff, 1.37, 0);
      const armMesh = new THREE.Mesh(armGeo, hoodieMat);
      armMesh.position.set(0, -0.25, 0);
      pivot.add(armMesh);
      bodyGroup.add(pivot);
      return pivot;
    };
    const leftArmPivot = makeArm(-0.31);
    const rightArmPivot = makeArm(0.31);

    // Head, hair cap, and glowing AR visor
    const headMesh = new THREE.Mesh(headGeo, matExplorerSkin);
    headMesh.position.set(0, 1.63, 0);
    const hairMesh = new THREE.Mesh(hairGeo, matExplorerHair);
    hairMesh.position.set(0, 1.645, -0.01);
    const visorMesh = new THREE.Mesh(visorGeo, matExplorerVisor);
    visorMesh.position.set(0, 1.64, 0.135);
    bodyGroup.add(headMesh, hairMesh, visorMesh);

    // Overhead glowing diamond marker so every area explorer is clearly spotted
    const markerMat = trackMat(
      new THREE.MeshBasicMaterial({ color: accentColor, transparent: true, opacity: 0.92 })
    );
    const markerMesh = new THREE.Mesh(markerDiamondGeo, markerMat);
    markerMesh.position.set(0, 2.38, 0);
    charRoot.add(markerMesh);

    // Clickable hitbox to switch into this explorer
    const charHitbox = new THREE.Mesh(charHitGeo, matHitboxInvisible);
    charHitbox.position.set(0, 1.3, 0);
    charHitbox.userData.explorerAreaId = area.id;
    charRoot.add(charHitbox);
    interactables.push(charHitbox);

    explorerRigs.set(area.id, {
      area,
      rootGroup: charRoot,
      leftLegPivot,
      rightLegPivot,
      leftArmPivot,
      rightArmPivot,
      bodyGroup,
      markerMesh,
      ringMat,
      discMat,
      markerMat,
    });

    // --- B. Interactive 3D Hologram Information Point ---
    const holoBase = new THREE.Group();
    holoBase.name = `HologramPoint_${area.id}`;
    holoBase.position.set(area.hologramPos.x, 0.17, area.hologramPos.z);
    explorerGroup.add(holoBase);

    const plinthMesh = new THREE.Mesh(plinthGeo, matPlinthSteel);
    plinthMesh.position.y = 0.12;
    const coreMesh = new THREE.Mesh(emitterCoreGeo, matPlinthSteel);
    coreMesh.position.y = 0.36;
    const lensMesh = new THREE.Mesh(emitterLensGeo, matHoloLens);
    lensMesh.rotation.x = -Math.PI / 2;
    lensMesh.position.y = 0.53;
    holoBase.add(plinthMesh, coreMesh, lensMesh);

    const outerRingMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      })
    );
    const outerRing = new THREE.Mesh(holoOuterRingGeo, outerRingMat);
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.035;

    const innerRingMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: accentColor,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
      })
    );
    const innerRing = new THREE.Mesh(holoInnerRingGeo, innerRingMat);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.25;
    holoBase.add(outerRing, innerRing);

    const beamMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.15,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const beamMesh = new THREE.Mesh(holoBeamGeo, beamMat);
    beamMesh.position.y = 0.98;
    beamMesh.renderOrder = 2;
    holoBase.add(beamMesh);

    const crystalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5eead4,
        emissive: 0x14b8a6,
        emissiveIntensity: 1.55,
        roughness: 0.15,
        metalness: 0.35,
        transparent: true,
        opacity: 0.9,
      })
    );
    const crystalMesh = new THREE.Mesh(holoCrystalGeo, crystalMat);
    crystalMesh.position.y = 1.45;
    holoBase.add(crystalMesh);

    const beaconSignMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: textures.hologramBeaconSign,
        transparent: true,
        opacity: 0.94,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const beaconSignMesh = new THREE.Mesh(holoBeaconSignGeo, beaconSignMat);
    beaconSignMesh.position.y = 2.55;
    beaconSignMesh.rotation.y = Math.atan2(
      area.spawnPos.x - area.hologramPos.x,
      area.spawnPos.z - area.hologramPos.z
    );
    holoBase.add(beaconSignMesh);

    // Rising 3D Floating Hologram Information Screen (revealed when explorer walks near!)
    const screenGroup = new THREE.Group();
    screenGroup.position.y = 3.3;
    screenGroup.visible = false;
    screenGroup.scale.set(0.01, 0.01, 0.01);
    holoBase.add(screenGroup);

    const panelTex = textures.hologramPanels.get(area.id) ?? null;
    const screenMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: panelTex,
        transparent: true,
        opacity: 0.96,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const screenPlane = new THREE.Mesh(holoScreenPlaneGeo, screenMat);
    screenPlane.renderOrder = 6;
    const haloPlane = new THREE.Mesh(holoHaloPlaneGeo, matHoloHalo);
    haloPlane.position.z = -0.04;
    haloPlane.renderOrder = 4;

    const topBar = new THREE.Mesh(holoFrameTopGeo, matHoloFrame);
    topBar.position.y = 1.76;
    const bottomBar = new THREE.Mesh(holoFrameTopGeo, matHoloFrame);
    bottomBar.position.y = -1.76;
    const leftBar = new THREE.Mesh(holoFrameSideGeo, matHoloFrame);
    leftBar.position.x = -2.78;
    const rightBar = new THREE.Mesh(holoFrameSideGeo, matHoloFrame);
    rightBar.position.x = 2.78;

    screenGroup.add(haloPlane, screenPlane, topBar, bottomBar, leftBar, rightBar);

    const holoHitbox = new THREE.Mesh(holoHitGeo, matHitboxInvisible);
    holoHitbox.position.y = 1.9;
    holoHitbox.userData.hologramAreaId = area.id;
    holoBase.add(holoHitbox);
    interactables.push(holoHitbox);

    hologramRigs.set(area.id, {
      area,
      baseGroup: holoBase,
      beamMat,
      crystalMesh,
      beaconSignMesh,
      screenGroup,
      currentScale: 0,
    });
  });

  const updateExplorerCharacter = (
    areaId: ExplorerAreaId,
    x: number,
    z: number,
    facingYawRad: number,
    walkCyclePhase: number,
    isMoving: boolean
  ) => {
    const rig = explorerRigs.get(areaId);
    if (!rig) return;
    rig.rootGroup.position.set(x, 0.17, z);
    rig.rootGroup.rotation.y = facingYawRad;

    const stride = isMoving ? Math.sin(walkCyclePhase) : 0;
    const bounce = isMoving ? Math.abs(Math.sin(walkCyclePhase)) * 0.065 : 0;
    rig.leftLegPivot.rotation.x = stride * 0.62;
    rig.rightLegPivot.rotation.x = -stride * 0.62;
    rig.leftArmPivot.rotation.x = -stride * 0.54;
    rig.rightArmPivot.rotation.x = stride * 0.54;
    rig.bodyGroup.position.y = bounce;
  };

  const setActiveExplorerArea = (activeAreaId: ExplorerAreaId | null) => {
    explorerRigs.forEach((rig, id) => {
      const isActive = id === activeAreaId;
      rig.ringMat.color.set(isActive ? 0x5eead4 : rig.area.accentHex);
      rig.ringMat.opacity = isActive ? 0.96 : 0.48;
      rig.discMat.opacity = isActive ? 0.28 : 0.12;
      rig.markerMat.color.set(isActive ? 0x5eead4 : rig.area.accentHex);
      rig.markerMesh.scale.setScalar(isActive ? 1.25 : 0.85);
    });
  };

  const setExplorerVisibility = (hiddenAreaId: ExplorerAreaId | null, hiddenInFpp: boolean) => {
    explorerRigs.forEach((rig, id) => {
      rig.rootGroup.visible = !(hiddenInFpp && id === hiddenAreaId);
    });
  };

  const updateHologramState = (
    activeHologramId: ExplorerAreaId | null,
    lookAtPos: { x: number; z: number },
    elapsedSec: number,
    instant = false
  ) => {
    explorerRigs.forEach((rig, id) => {
      rig.markerMesh.visible = id !== activeHologramId;
      rig.markerMesh.position.y = 2.38 + Math.sin(elapsedSec * 3.0 + id.length) * 0.11;
      rig.markerMesh.rotation.y = elapsedSec * 1.4;
    });

    hologramRigs.forEach((rig, id) => {
      const isOpen = id === activeHologramId;
      const targetScale = isOpen ? 1 : 0;
      rig.currentScale = instant
        ? targetScale
        : THREE.MathUtils.lerp(rig.currentScale, targetScale, 0.18);

      rig.crystalMesh.rotation.y = elapsedSec * (isOpen ? 2.4 : 1.1);
      rig.crystalMesh.position.y = (isOpen ? 1.05 : 1.38) + Math.sin(elapsedSec * 2.5) * 0.07;
      rig.beamMat.opacity = isOpen ? 0.2 : 0.14;

      // Keep the floating beacon sign gently facing the active explorer / viewer
      const faceYaw = Math.atan2(
        lookAtPos.x - rig.area.hologramPos.x,
        lookAtPos.z - rig.area.hologramPos.z
      );
      rig.beaconSignMesh.rotation.y = faceYaw;
      rig.beaconSignMesh.visible = !isOpen;

      if (rig.currentScale > 0.03) {
        rig.screenGroup.visible = true;
        rig.screenGroup.scale.set(
          rig.currentScale,
          Math.max(0.05, rig.currentScale),
          rig.currentScale
        );
        rig.screenGroup.rotation.y = faceYaw;
        rig.screenGroup.position.y = 3.3 + Math.sin(elapsedSec * 1.8) * 0.05;
      } else {
        rig.screenGroup.visible = false;
      }
    });
  };

  // ---------------------------------------------------------------------------
  // 17. LIVE STATE UPDATERS (LIGHTING MOOD, ROOF MODE, OVERLAYS, TRACK HIGHLIGHT)
  // ---------------------------------------------------------------------------
  let activeLightingMood: LightingMoodId = 'night-keynote';
  let activeSelectedTrackId: string | null = null;

  // ---------------------------------------------------------------------------
  // 17A. BAKED NIGHT LIGHT POOLS (high-bays, stage spill, gate canopies, street lamps, cabins)
  // ---------------------------------------------------------------------------
  const pools: LightPool[] = [];
  highBayCoords.forEach(([hx, hy]) => {
    const w = cadToWorld(hx, hy, 0);
    pools.push({ x: w.x, z: w.z, radius: 10.5, color: 0xfff0dc, strength: 0.6 });
  });
  const spill = cadToWorld(120, 380, 0);
  pools.push({ x: spill.x, z: spill.z, radius: 30, color: 0x7ee8da, strength: 0.32 });
  pools.push({ x: spill.x - 6, z: spill.z + 6, radius: 18, color: 0x9ab8ff, strength: 0.22 });
  lampWorld.forEach((l) => pools.push({ x: l.x, z: l.z, radius: 10, color: 0xffc27a, strength: 0.85 }));
  for (const [gx, gy] of [[40, -14]] as Array<[number, number]>) {
    const w = cadToWorld(gx, gy, 0);
    pools.push({ x: w.x, z: w.z, radius: 16, color: 0xf3f7ff, strength: 0.55 });
  }
  for (const [cx, cy] of [[41, 520], [102, 533], [140, 533], [183, 527], [156, 316]] as Array<[number, number]>) {
    const w = cadToWorld(cx, cy, 0);
    pools.push({ x: w.x, z: w.z, radius: 9, color: 0xffd9a8, strength: 0.4 });
  }
  const lightPoolMap = createLightPoolMap(lightmapBounds, pools, 1024);
  extraTextures.push(lightPoolMap);
  const lightMappedMats: THREE.MeshStandardMaterial[] = [
    matArenaConcrete,
    matPromenadeStone,
    matAsphalt,
    matCampusGrass,
    matPlazaPavers,
    ...trackFloorMats.values(),
  ];
  lightMappedMats.forEach((m) => {
    m.lightMap = lightPoolMap;
    m.lightMapIntensity = 0;
    m.needsUpdate = true;
  });

  // ---------------------------------------------------------------------------
  // 17B. BLENDER ASSET SWAP: crowd, furniture, laptops, trees, palms, buses
  // ---------------------------------------------------------------------------
  const venueAssetGroup = new THREE.Group();
  venueAssetGroup.name = 'VenueAssets';
  root.add(venueAssetGroup);
  let attachedLib: VenueAssetLibrary | null = null;

  const hash01 = (i: number, salt: number) => {
    let x = Math.imul((i + 1) ^ Math.imul(salt + 7, 0x27d4eb2d), 0x9e3779b1);
    x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  };
  const pick = <T,>(arr: T[], i: number, salt: number) => arr[Math.floor(hash01(i, salt) * arr.length) % arr.length];
  const TOPS = [0x1b1d22, 0x23324a, 0x3b3f46, 0xe6e4df, 0x7a1f2b, 0x2f4f3a, 0xb8860b, 0x0f4c75, 0x4a4e69, 0x9a3b3b, 0x1f6f78, 0x5c5c5c, 0xd9d4c7, 0x14365e];
  const BOTTOMS = [0x22324d, 0x1c2433, 0x2b2b2b, 0x4a5a72, 0x6b5b45, 0x3a3f47, 0x2d3e5c];
  const SKINS = [0xc68e6a, 0xa8735a, 0x8d5a43, 0xd4a07f, 0x7a4b36, 0xb57b5c, 0xe0b090, 0x9c6a4e];
  const SHOES = [0xf2f2f2, 0x1b1b1b, 0x7c7c7c, 0x8a5a3a, 0xe9e9e9];
  const LAPTOPS = [0xc9ccd1, 0x6e7277, 0x2a2c30, 0xb8bcc2, 0x9da2a8];

  const _m = new THREE.Matrix4();
  const _p = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _sc = new THREE.Vector3();
  const mtx = (x: number, y: number, z: number, yaw: number, scale = 1) =>
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, yaw, 0)), _sc.set(scale, scale, scale)).clone();

  const personColor = (topOverride?: (i: number) => number | undefined) =>
    (part: string, i: number, out: THREE.Color) => {
      if (part === 'top') out.setHex(topOverride?.(i) ?? pick(TOPS, i, 11));
      else if (part === 'bottom') out.setHex(pick(BOTTOMS, i, 23));
      else if (part === 'skin') out.setHex(pick(SKINS, i, 37));
      else if (part === 'shoes') out.setHex(pick(SHOES, i, 41));
    };

  // Playable explorers get the articulated Blender body on their existing walk-cycle pivots
  const upgradeExplorers = (lib: VenueAssetLibrary) => {
    const parts = new Map(lib.parts('explorer').map((p) => [p.part, p]));
    if (!parts.has('torso')) return;
    const hip = { x: 0.095, y: 0.95 };
    const shoulder = { x: 0.19, y: 1.44 };
    const shifted = new Map<string, THREE.BufferGeometry>();
    const geoAt = (part: string, dx: number, dy: number) => {
      const key = `${part}:${dx}:${dy}`;
      let g = shifted.get(key);
      if (!g) {
        g = trackGeo(parts.get(part)!.geometry.clone().translate(dx, dy, 0));
        shifted.set(key, g);
      }
      return g;
    };
    explorerRigs.forEach((rig, id) => {
      const idx = explorerAreas.findIndex((a) => a.id === id);
      rig.bodyGroup.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) o.visible = false;
      });
      const tintClone = (part: string, hex: number) => {
        const m = (parts.get(part)!.material as THREE.MeshStandardMaterial).clone();
        m.color.setHex(hex);
        return trackMat(m);
      };
      const hoodie = trackMat((parts.get('torso')!.material as THREE.MeshStandardMaterial).clone());
      hoodie.color.set(rig.area.accentHex).multiplyScalar(0.8);
      const pants = tintClone('hips', pick(BOTTOMS, idx, 23));
      const skinMat = tintClone('head', pick(SKINS, idx + 3, 37));
      const shoeMat = tintClone('shoeL', pick(SHOES, idx, 41));
      const mesh = (part: string, mat: THREE.Material, parent: THREE.Object3D, dx = 0, dy = 0) => {
        const m = new THREE.Mesh(dx || dy ? geoAt(part, dx, dy) : parts.get(part)!.geometry, mat);
        m.castShadow = !isSoftwareGl;
        parent.add(m);
      };
      mesh('torso', hoodie, rig.bodyGroup);
      mesh('hips', pants, rig.bodyGroup);
      mesh('head', skinMat, rig.bodyGroup);
      mesh('hair', parts.get('hair')!.material, rig.bodyGroup);
      mesh('pack', parts.get('pack')!.material, rig.bodyGroup);
      rig.leftLegPivot.position.set(-hip.x, hip.y, 0);
      rig.rightLegPivot.position.set(hip.x, hip.y, 0);
      rig.leftArmPivot.position.set(-shoulder.x, shoulder.y, 0);
      rig.rightArmPivot.position.set(shoulder.x, shoulder.y, 0);
      mesh('legL', pants, rig.leftLegPivot, hip.x, -hip.y);
      mesh('shoeL', shoeMat, rig.leftLegPivot, hip.x, -hip.y);
      mesh('legR', pants, rig.rightLegPivot, -hip.x, -hip.y);
      mesh('shoeR', shoeMat, rig.rightLegPivot, -hip.x, -hip.y);
      mesh('armL', hoodie, rig.leftArmPivot, shoulder.x, -shoulder.y);
      mesh('handL', skinMat, rig.leftArmPivot, shoulder.x, -shoulder.y);
      mesh('armR', hoodie, rig.rightArmPivot, -shoulder.x, -shoulder.y);
      mesh('handR', skinMat, rig.rightArmPivot, -shoulder.x, -shoulder.y);
    });
  };

  const attachVenueAssets = (lib: VenueAssetLibrary) => {
    if (attachedLib || isSoftwareGl) return;
    attachedLib = lib;
    const floorY = 0.18;
    const tables: THREE.Matrix4[] = [];
    const benches: THREE.Matrix4[] = [];
    const chairs: THREE.Matrix4[] = [];
    const seated: THREE.Matrix4[] = [];
    const laptops: THREE.Matrix4[] = [];
    const standing: THREE.Matrix4[] = [];
    const standingTops: number[] = [];
    const tabletHolders: THREE.Matrix4[] = [];
    const tabletTops: number[] = [];
    let seatIdx = 0;

    circularPods.forEach((pod, pi) => {
      tables.push(mtx(pod.x, floorY, pod.z, pod.rotationY));
      for (let s = 0; s < 5; s++) {
        seatIdx++;
        const ang = pod.rotationY + (s / 5) * Math.PI * 2 + (hash01(seatIdx, 3) - 0.5) * 0.16;
        const r = 1.36 + (hash01(seatIdx, 5) - 0.5) * 0.1;
        const x = pod.x + Math.cos(ang) * r;
        const z = pod.z + Math.sin(ang) * r;
        const yawIn = Math.atan2(-Math.cos(ang), -Math.sin(ang)) + (hash01(seatIdx, 7) - 0.5) * 0.36;
        chairs.push(mtx(x, floorY, z, yawIn));
        // ~5% of builders are away from their seat (pitch practice, coffee, mentor queue)
        if (hash01(seatIdx, 9) > 0.05) seated.push(mtx(x, floorY, z, yawIn));
        const la = ang + (hash01(seatIdx, 13) - 0.5) * 0.05;
        const lx = pod.x + Math.cos(la) * 0.8;
        const lz = pod.z + Math.sin(la) * 0.8;
        const yawOut = Math.atan2(Math.cos(la), Math.sin(la)) + (hash01(seatIdx, 17) - 0.5) * 0.25;
        laptops.push(mtx(lx, floorY + 0.755, lz, yawOut));
      }
      // Occasional mentor / teammate standing at the table
      if (hash01(pi, 19) > 0.86) {
        const a = pod.rotationY + Math.PI / 5;
        standing.push(mtx(pod.x + Math.cos(a) * 1.9, floorY, pod.z + Math.sin(a) * 1.9, Math.atan2(-Math.cos(a), -Math.sin(a))));
        standingTops.push(pick(TOPS, pi, 29));
      }
    });

    hardwareBenches.forEach((pod) => {
      benches.push(mtx(pod.x, floorY, pod.z, 0));
      const seats: Array<[number, number, number]> = [
        [-0.55, -1.0, 0],
        [0.55, -1.0, 0],
        [-0.55, 1.0, Math.PI],
        [0.55, 1.0, Math.PI],
      ];
      seats.forEach(([sx, sz, yaw]) => {
        seatIdx++;
        const jy = yaw + (hash01(seatIdx, 7) - 0.5) * 0.3;
        chairs.push(mtx(pod.x + sx, floorY, pod.z + sz, jy));
        seated.push(mtx(pod.x + sx, floorY, pod.z + sz, jy));
        laptops.push(mtx(pod.x + sx, floorY + 0.77, pod.z + sz * 0.45, yaw + Math.PI + (hash01(seatIdx, 17) - 0.5) * 0.3));
      });
      standing.push(mtx(pod.x + 1.6, floorY, pod.z + 0.1, -Math.PI / 2));
      standingTops.push(pick(TOPS, seatIdx, 31));
    });

    // Mentors (teal), judges/VCs (navy blazers) carry tablets; marshals wear hi-vis orange
    roleFigures.forEach((fig) => {
      const m = mtx(fig.x, 0.17, fig.z, fig.rotationY);
      if (fig.role === 'marshal') {
        standing.push(m);
        standingTops.push(0xf26b1d);
      } else {
        tabletHolders.push(m);
        tabletTops.push(fig.role === 'mentor' ? 0x149e92 : 0x1e2f5e);
      }
    });
    queuePoints.forEach(([qx, qy], idx) => {
      const wp = cadToWorld(qx, qy, 0);
      const jitter = (hash01(idx, 43) - 0.5) * 0.9;
      const m = mtx(wp.x + jitter, 0.06, wp.z + (hash01(idx, 47) - 0.5) * 0.8, (qy < 0 ? 0 : Math.PI) + (hash01(idx, 53) - 0.5) * 0.6);
      if (idx % 3 === 0) {
        tabletHolders.push(m);
        tabletTops.push(pick(TOPS, idx + 500, 11));
      } else {
        standing.push(m);
        standingTops.push(pick(TOPS, idx + 900, 11));
      }
    });

    const white = (_part: string, _i: number, out: THREE.Color) => out.setRGB(1, 1, 1);
    venueAssetGroup.add(instantiateAsset(lib, 'table', tables, null));
    venueAssetGroup.add(instantiateAsset(lib, 'workbench', benches, null));
    venueAssetGroup.add(instantiateAsset(lib, 'chair', chairs, white));
    venueAssetGroup.add(instantiateAsset(lib, 'person_seated', seated, personColor()));
    venueAssetGroup.add(
      instantiateAsset(lib, 'laptop', laptops, (part, i, out) => {
        if (part === 'body') out.setHex(pick(LAPTOPS, i, 59));
      })
    );
    venueAssetGroup.add(instantiateAsset(lib, 'person_standing', standing, personColor((i) => standingTops[i])));
    venueAssetGroup.add(instantiateAsset(lib, 'person_tablet', tabletHolders, personColor((i) => tabletTops[i])));

    // Trees: Ashoka (columnar) lines the west boulevard, broad canopy trees fill the groves
    const spreading: THREE.Matrix4[] = [];
    const columnar: THREE.Matrix4[] = [];
    treeCoords.forEach(([tx, ty, sc], i) => {
      const wp = cadToWorld(tx, ty, 0);
      const yaw = hash01(i, 61) * Math.PI * 2;
      if (tx === -108) columnar.push(mtx(wp.x, -0.05, wp.z, yaw, 0.85 + sc * 0.2));
      else spreading.push(mtx(wp.x, -0.05, wp.z, yaw, 0.72 + sc * 0.3));
    });
    const foliageTint = (salt: number) => (part: string, i: number, out: THREE.Color) => {
      if (part !== 'leaves' && part !== 'fronds') return;
      const a = hash01(i, salt);
      const b = hash01(i, salt + 1);
      out.setRGB(0.82 + 0.28 * a, 0.88 + 0.2 * b, 0.72 + 0.22 * a * b);
    };
    venueAssetGroup.add(instantiateAsset(lib, 'tree_spreading', spreading, foliageTint(71)));
    venueAssetGroup.add(instantiateAsset(lib, 'tree_columnar', columnar, foliageTint(73)));

    root.updateMatrixWorld(true);
    const palms: THREE.Matrix4[] = [];
    palmPlaceholders.forEach((g, i) => {
      g.getWorldPosition(_p);
      const s = g.getWorldScale(new THREE.Vector3()).x;
      palms.push(mtx(_p.x, 0, _p.z, hash01(i, 79) * Math.PI * 2, s * 1.05));
      g.visible = false;
    });
    pottedPalmCrowns.forEach((crown, i) => {
      palms.push(mtx(crown.position.x, 1.0, crown.position.z, hash01(i, 83) * Math.PI * 2, 0.4));
      crown.visible = false;
    });
    venueAssetGroup.add(instantiateAsset(lib, 'palm', palms, foliageTint(89)));

    const buses: THREE.Matrix4[] = busGroups.map((b) => mtx(b.position.x, 0.02, b.position.z, b.rotation.y));
    busGroups.forEach((b) => {
      b.visible = false;
    });
    venueAssetGroup.add(instantiateAsset(lib, 'bus', buses, null));

    upgradeExplorers(lib);

    // Keynote speaker + VIP panel on the 45° stage
    const panel = stagePeople.filter((p) => p.seated);
    const speakers = stagePeople.filter((p) => !p.seated);
    const worldOf = (o: THREE.Object3D) => o.matrixWorld.clone();
    venueAssetGroup.add(
      instantiateAsset(lib, 'person_seated', panel.map((p) => worldOf(p.anchor)), personColor((i) => panel[i].top))
    );
    venueAssetGroup.add(
      instantiateAsset(lib, 'person_standing', speakers.map((p) => worldOf(p.anchor)), personColor((i) => speakers[i].top))
    );
    stagePeople.forEach((p) => p.parts.forEach((m) => (m.visible = false)));

    // Retire the procedural placeholders
    [
      podTopInst,
      podBaseInst,
      benchInst,
      torsoInst,
      headInst,
      laptopInst,
      roleLegsInst,
      roleTorsoInst,
      roleHeadInst,
      roleClipInst,
      qTorsoInst,
      qHeadInst,
      trunkInst,
      crownInstA,
      crownInstB,
    ].forEach((o) => {
      o.visible = false;
    });

    applyLightingMood(activeLightingMood);
    renderer.shadowMap.needsUpdate = true;
  };

  // ---------------------------------------------------------------------------
  // 17C. LIGHTING MOODS
  // ---------------------------------------------------------------------------
  const applyLightingMood = (moodId: LightingMoodId) => {
    activeLightingMood = moodId;
    const cfg = LIGHTING_MOODS[moodId];
    const isNight = moodId === 'night-keynote';
    const isGolden = moodId === 'golden-hour';

    sunLight.color.setHex(isNight ? 0x9db4e0 : cfg.sunColor);
    sunLight.intensity = isNight ? 0.32 : isGolden ? 3.1 : 3.4;
    sunLight.position.set(cfg.sunPosition.x, cfg.sunPosition.y, cfg.sunPosition.z).add(sunLight.target.position);
    skyEnv.applyMood(moodId, new THREE.Vector3(cfg.sunPosition.x, cfg.sunPosition.y, cfg.sunPosition.z));

    hemiLight.color.setHex(isNight ? 0x22324e : cfg.hemiSkyColor);
    hemiLight.groundColor.setHex(isNight ? 0x0c0e12 : cfg.hemiGroundColor);
    hemiLight.intensity = isNight ? 0.12 : isGolden ? 0.32 : 0.38;

    rimLight.color.setHex(isNight ? 0x6a86b8 : isGolden ? 0x9cc3ec : 0xdcecff);
    rimLight.intensity = isNight ? 0.1 : isGolden ? 0.35 : 0.3;

    renderer.toneMappingExposure = isNight ? 1.3 : isGolden ? 1.0 : 0.92;
    stageLedMat.emissiveIntensity = isNight ? 0.62 : isGolden ? 0.8 : 1.0;
    imagLedMat.emissiveIntensity = stageLedMat.emissiveIntensity;

    stageGlowLight.intensity = isNight ? 20 : isGolden ? 8 : 3;
    stageKey.intensity = isNight ? 420 : isGolden ? 160 : 60;
    interiorLights.forEach((l) => {
      l.intensity = (isNight ? 9 : isGolden ? 2.2 : 1.2) * (l.userData.weight as number);
    });

    lightMappedMats.forEach((m) => {
      m.lightMapIntensity = isNight ? 2.6 : isGolden ? 0.35 : 0;
    });

    matWarmInterior.emissiveIntensity = isNight ? 0.32 : 0.08;
    matLaptopGlow.emissiveIntensity = isNight ? 1.4 : 0.65;
    matHighBayLed.emissiveIntensity = isNight ? 6 : isGolden ? 3 : 1.2;
    matStreetLampGlow.emissiveIntensity = isNight ? 8 : isGolden ? 2.5 : 0;
    matFixtureLens.emissiveIntensity = isNight ? 6 : isGolden ? 2 : 0.4;
    // At night the PVC canopy glows from the hall lighting transmitted through it
    matRoofMembrane.emissiveIntensity = isNight ? 0.1 : 0;
    matRoofMembrane.opacity = isNight ? 0.24 : 0.34;

    // Chandigarh University Academic Block A3: lit rooms at night, reflective glass by day
    facadeMaps.forEach(({ mat }) => {
      mat.emissiveIntensity = isNight ? 1.35 : isGolden ? 0.22 : 0;
    });
    matCuConcreteWhite.emissiveIntensity = isNight ? 0.02 : 0;
    matCuRoofSign.emissiveIntensity = isNight ? 1.6 : isGolden ? 0.7 : 0.3;
    matGhSign.emissiveIntensity = isNight ? 1.4 : isGolden ? 0.5 : 0.25;
    matCuA3Plaque.emissiveIntensity = isNight ? 0.9 : isGolden ? 0.36 : 0.12;
    matCuMural.emissiveIntensity = isNight ? 0.25 : 0;
    matCuCafeSign.emissiveIntensity = isNight ? 1.2 : isGolden ? 0.4 : 0.1;
    matCuLobbyGlow.emissiveIntensity = isNight ? 1.6 : isGolden ? 0.6 : 0.2;

    if (attachedLib) {
      attachedLib.emissive.laptopScreen.emissiveIntensity = isNight ? 1.6 : 0.9;
      attachedLib.emissive.busHeadlights.emissiveIntensity = isNight ? 3 : 0.2;
      attachedLib.emissive.busTaillights.emissiveIntensity = isNight ? 1.5 : 0.1;
    }

    stageBeamMats.forEach((m) => {
      m.uniforms.intensity.value = isNight ? 0.2 : isGolden ? 0.05 : 0.02;
    });

    trackGantryMats.forEach((m, id) => {
      m.emissiveIntensity =
        activeSelectedTrackId === id ? cfg.gantryEmissive + 0.55 : cfg.gantryEmissive;
    });
    renderer.shadowMap.needsUpdate = true;
  };

  const applyRoofMode = (roofMode: RoofModeId) => {
    renderer.shadowMap.needsUpdate = true;
    if (roofMode === 'translucent') {
      trussGroup.visible = true;
      roofMembraneGroup.visible = true;
      matRoofMembrane.opacity = activeLightingMood === 'night-keynote' ? 0.24 : 0.34;
    } else if (roofMode === 'truss-only') {
      trussGroup.visible = true;
      roofMembraneGroup.visible = false;
    } else {
      // open-cutaway: hides both canopy & overhead trusses for clean 6,200-seat inspection
      trussGroup.visible = false;
      roofMembraneGroup.visible = false;
    }
  };

  const applyOverlayMode = (overlayMode: OverlayModeId) => {
    if (overlayMode === 'tracks') {
      trackZoneGroup.visible = true;
      sightlinesGroup.visible = false;
    } else if (overlayMode === 'sightlines') {
      trackZoneGroup.visible = true;
      sightlinesGroup.visible = true;
    } else {
      trackZoneGroup.visible = false;
      sightlinesGroup.visible = false;
    }
  };

  const setSelectedTrack = (trackId: string | null) => {
    activeSelectedTrackId = trackId;
    const cfg = LIGHTING_MOODS[activeLightingMood];

    trackHighlightRails.forEach((mat, id) => {
      mat.emissiveIntensity = id === trackId ? 1.65 : 0.42;
    });
    trackFloorMats.forEach((mat, id) => {
      const base = mat.userData.baseColor as THREE.Color;
      if (!trackId || id === trackId) mat.color.copy(base);
      else mat.color.copy(base).multiplyScalar(0.55);
      mat.emissiveIntensity = trackId && id === trackId ? 0.06 : 0;
    });
    trackGantryMats.forEach((mat, id) => {
      mat.emissiveIntensity = id === trackId ? cfg.gantryEmissive + 0.55 : cfg.gantryEmissive;
    });
  };

  // Initialize defaults — Night Keynote lighting by default
  applyLightingMood('night-keynote');
  applyRoofMode('translucent');
  applyOverlayMode('tracks');
  setActiveExplorerArea('stage-plaza');

  return {
    root,
    interactables,
    explorerAreas,
    applyLightingMood,
    applyRoofMode,
    applyOverlayMode,
    setSelectedTrack,
    updateExplorerCharacter,
    setActiveExplorerArea,
    setExplorerVisibility,
    updateHologramState,
    attachVenueAssets,
    setShadowMapSize: (size: number) => {
      if (isSoftwareGl || sunLight.shadow.mapSize.x === size) return;
      sunLight.shadow.mapSize.set(size, size);
      sunLight.shadow.map?.dispose();
      sunLight.shadow.map = null;
      renderer.shadowMap.needsUpdate = true;
    },
    dispose: () => {
      scene.remove(root);
      skyEnv.dispose();
      scene.remove(hemiLight, sunLight, sunLight.target, rimLight, stageGlowLight, stageKey, stageKey.target);
      interiorLights.forEach((l) => scene.remove(l, l.target));
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      extraTextures.forEach((t) => t.dispose());
      loadedTextures.forEach((t) => t.dispose());
    },
  };
}
