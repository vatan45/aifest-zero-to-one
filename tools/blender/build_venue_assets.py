"""
Blender asset builder for the Zero to One 3D arena (run with the `bpy` module or Blender itself).

Models every repeated real-world object in the venue procedurally, bakes ambient occlusion into
vertex colours with Cycles, and exports one GLB that the three.js scene instancing system consumes.

    python tools/blender/build_venue_assets.py            # bpy module (pip install bpy)
    blender -b -P tools/blender/build_venue_assets.py     # or a Blender install

Output: public/models/venue_assets.glb

Conventions
-----------
* Authored in three.js space through V(x, y, z): metres, Y up, +Z = the object's front.
* Every asset is an Empty named `asset_<name>` whose children are meshes named `<name>__<part>`.
  The three.js side looks parts up by these names and assigns its own PBR materials, so the
  Blender materials only carry factors / foliage textures.
* COLOR_0 holds baked ambient occlusion (linear, remapped so the darkest crease is ~0.35).
"""

from __future__ import annotations

import math
import os
import random
import sys

import bpy  # noqa: I001 - bpy must be imported before bmesh/mathutils
import bmesh
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT_PATH = os.path.join(ROOT, 'public', 'models', 'venue_assets.glb')
TEX_DIR = os.path.join(HERE, 'textures')


def V(x: float, y: float, z: float) -> Vector:
    """three.js (Y-up, +Z forward) -> Blender (Z-up, -Y forward)."""
    return Vector((x, -z, y))


# ---------------------------------------------------------------------------
# Scene / material helpers
# ---------------------------------------------------------------------------

def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 48
    world = bpy.data.worlds.new('BakeWorld')
    sc.world = world
    world.light_settings.distance = 0.45


_materials: dict[str, bpy.types.Material] = {}


def material(name: str, color=(0.8, 0.8, 0.8), rough=0.6, metal=0.0, emissive=None,
             texture: str | None = None) -> bpy.types.Material:
    if name in _materials:
        return _materials[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*color, 1.0)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emissive is not None:
        bsdf.inputs['Emission Color'].default_value = (*emissive, 1.0)
        bsdf.inputs['Emission Strength'].default_value = 1.0
    if texture:
        img = bpy.data.images.load(os.path.join(TEX_DIR, texture))
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = img
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        nt.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    _materials[name] = mat
    return mat


def new_object(name: str, bm: bmesh.types.BMesh, mat: bpy.types.Material, parent: bpy.types.Object,
               smooth: bool = True, recalc: bool = True) -> bpy.types.Object:
    me = bpy.data.meshes.new(name)
    if recalc:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def new_root(name: str, offset: Vector) -> bpy.types.Object:
    root = bpy.data.objects.new(f'asset_{name}', None)
    bpy.context.scene.collection.objects.link(root)
    root.location = offset
    return root


# ---------------------------------------------------------------------------
# Geometry primitives (all appended into an existing BMesh)
# ---------------------------------------------------------------------------

def _frame(t: Vector, hint: Vector) -> tuple[Vector, Vector]:
    side = hint.cross(t)
    if side.length < 1e-5:
        side = Vector((1, 0, 0)).cross(t)
        if side.length < 1e-5:
            side = Vector((0, 1, 0)).cross(t)
    side.normalize()
    fwd = t.cross(side).normalized()
    return side, fwd


def loft(bm, pts: list[Vector], radii: list[tuple[float, float]], segs: int = 8,
         hint: Vector = Vector((0, -1, 0)), cap_start: bool = True, cap_end: bool = True,
         dome: float = 0.7) -> None:
    """Sweep elliptical rings along a polyline (rx along `side`, ry along `fwd`) with domed caps."""
    rings = []
    tangents = []
    for i, p in enumerate(pts):
        if i == 0:
            t = pts[1] - pts[0]
        elif i == len(pts) - 1:
            t = pts[-1] - pts[-2]
        else:
            t = (pts[i + 1] - pts[i]).normalized() + (pts[i] - pts[i - 1]).normalized()
        t.normalize()
        tangents.append(t)
        side, fwd = _frame(t, hint)
        rx, ry = radii[i]
        ring = [bm.verts.new(p + side * (math.cos(2 * math.pi * k / segs) * rx)
                             + fwd * (math.sin(2 * math.pi * k / segs) * ry)) for k in range(segs)]
        rings.append(ring)
    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        for k in range(segs):
            bm.faces.new((a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k]))
    if cap_start:
        r = radii[0]
        c = bm.verts.new(pts[0] - tangents[0] * (min(r) * dome))
        ring = rings[0]
        for k in range(segs):
            bm.faces.new((ring[(k + 1) % segs], ring[k], c))
    if cap_end:
        r = radii[-1]
        c = bm.verts.new(pts[-1] + tangents[-1] * (min(r) * dome))
        ring = rings[-1]
        for k in range(segs):
            bm.faces.new((ring[k], ring[(k + 1) % segs], c))


def ellipsoid(bm, center: Vector, radii: Vector, u: int = 10, v: int = 7, rot: Matrix | None = None) -> list:
    ret = bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    verts = ret['verts']
    m = Matrix.Diagonal((radii.x, radii.y, radii.z, 1.0))
    if rot is not None:
        m = rot.to_4x4() @ m
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ m, verts=verts)
    return verts


def box(bm, center: Vector, size: Vector, bevel: float = 0.0, segments: int = 2,
        rot: Matrix | None = None) -> None:
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret['verts']
    m = Matrix.Diagonal((size.x, size.y, size.z, 1.0))
    if rot is not None:
        m = rot.to_4x4() @ m
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ m, verts=verts)
    if bevel > 0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=verts + edges, offset=bevel, segments=segments, affect='EDGES',
                        profile=0.5)


def cylinder(bm, a: Vector, b: Vector, r1: float, r2: float, segs: int = 8, caps: bool = True) -> None:
    loft(bm, [a, b], [(r1, r1), (r2, r2)], segs=segs, cap_start=caps, cap_end=caps, dome=0.0)


def lathe(bm, profile: list[tuple[float, float]], segs: int = 24, wobble=None) -> None:
    """Revolve (radius, height) profile around +Y (three space)."""
    rings = []
    for (r, h) in profile:
        ring = []
        for k in range(segs):
            a = 2 * math.pi * k / segs
            rr = r * (wobble(a, h) if wobble else 1.0)
            ring.append(bm.verts.new(V(math.cos(a) * rr, h, math.sin(a) * rr)))
        rings.append(ring)
    for i in range(len(rings) - 1):
        for k in range(segs):
            a, b = rings[i], rings[i + 1]
            bm.faces.new((a[k], b[k], b[(k + 1) % segs], a[(k + 1) % segs]))
    if profile[0][0] > 1e-4:
        c = bm.verts.new(V(0, profile[0][1], 0))
        for k in range(segs):
            bm.faces.new((rings[0][(k + 1) % segs], rings[0][k], c))
    if profile[-1][0] > 1e-4:
        c = bm.verts.new(V(0, profile[-1][1], 0))
        for k in range(segs):
            bm.faces.new((rings[-1][k], rings[-1][(k + 1) % segs], c))


# ---------------------------------------------------------------------------
# People
# ---------------------------------------------------------------------------

def build_person(name: str, offset: Vector, pose: str) -> bpy.types.Object:
    """Low-poly but anatomically proportioned person split into material parts."""
    root = new_root(name, offset)
    fwd_hint = Vector((0, -1, 0))  # ellipse width along X, depth along three +Z

    if pose == 'seated':
        lean = 0.16
        def T(y):
            return (y - 0.56) * lean
        torso_rings = [(0.56, 0.155, 0.11), (0.70, 0.145, 0.10), (0.86, 0.165, 0.11),
                       (0.98, 0.18, 0.105), (1.05, 0.12, 0.08), (1.08, 0.065, 0.06)]
        shoulder_y = 1.0
        arm_pts = [(0.185, shoulder_y, T(shoulder_y)), (0.225, 0.80, 0.16), (0.145, 0.80, 0.39)]
        hand = (0.135, 0.795, 0.45)
        hips = [(0.62, 0.15, 0.1), (0.54, 0.172, 0.125), (0.47, 0.155, 0.115)]
        leg_pts = [(0.095, 0.53, 0.02), (0.105, 0.545, 0.42), (0.105, 0.11, 0.46)]
        foot = [(0.105, 0.07, 0.43), (0.105, 0.05, 0.6)]
        neck = [(0, 1.04, T(1.04)), (0, 1.15, T(1.04) + 0.035)]
        head_c = (0, 1.255, T(1.04) + 0.075)
    else:
        lean = 0.0
        def T(y):
            return 0.0
        torso_rings = [(0.96, 0.155, 0.105), (1.12, 0.145, 0.095), (1.30, 0.165, 0.105),
                       (1.42, 0.185, 0.1), (1.49, 0.12, 0.075), (1.52, 0.065, 0.06)]
        shoulder_y = 1.44
        if pose == 'standing_tablet':
            arm_pts = [(0.19, shoulder_y, 0.0), (0.225, 1.17, 0.07), (0.12, 1.13, 0.31)]
            hand = (0.1, 1.125, 0.37)
        else:
            arm_pts = [(0.19, shoulder_y, 0.0), (0.235, 1.16, -0.03), (0.245, 0.9, 0.04)]
            hand = (0.245, 0.83, 0.05)
        hips = [(1.06, 0.15, 0.1), (0.97, 0.172, 0.12), (0.88, 0.155, 0.11)]
        leg_pts = [(0.095, 0.94, 0.0), (0.1, 0.5, 0.025), (0.105, 0.11, -0.01)]
        foot = [(0.105, 0.07, -0.04), (0.105, 0.05, 0.14)]
        neck = [(0, 1.48, 0.0), (0, 1.6, 0.02)]
        head_c = (0, 1.7, 0.03)

    # --- top (hoodie / shirt): torso + both sleeves
    bm = bmesh.new()
    loft(bm, [V(0, y, T(y)) for (y, _, _) in torso_rings], [(rx, ry) for (_, rx, ry) in torso_rings],
         segs=10, hint=fwd_hint, dome=0.4)
    for s in (-1, 1):
        pts = [V(s * x, y, z) for (x, y, z) in arm_pts]
        loft(bm, pts, [(0.058, 0.058), (0.047, 0.047), (0.038, 0.038)], segs=7, dome=0.5)
    new_object(f'{name}__top', bm, material('cloth_top', (0.25, 0.3, 0.38), 0.85), root)

    # --- bottom (trousers): pelvis + legs
    bm = bmesh.new()
    loft(bm, [V(0, y, T(y) - 0.01) for (y, _, _) in hips], [(rx, ry) for (_, rx, ry) in hips],
         segs=10, hint=fwd_hint, dome=0.5)
    for s in (-1, 1):
        pts = [V(s * x, y, z) for (x, y, z) in leg_pts]
        loft(bm, pts, [(0.088, 0.088), (0.062, 0.062), (0.046, 0.046)], segs=7, dome=0.4)
    new_object(f'{name}__bottom', bm, material('cloth_bottom', (0.1, 0.12, 0.16), 0.9), root)

    # --- shoes
    bm = bmesh.new()
    for s in (-1, 1):
        pts = [V(s * x, y, z) for (x, y, z) in foot]
        loft(bm, pts, [(0.05, 0.042), (0.045, 0.035)], segs=7, hint=Vector((0, 0, 1)), dome=0.8)
    new_object(f'{name}__shoes', bm, material('shoes', (0.85, 0.85, 0.85), 0.6), root)

    # --- skin: neck, head, hands
    bm = bmesh.new()
    loft(bm, [V(*neck[0]), V(*neck[1])], [(0.05, 0.05), (0.048, 0.048)], segs=7)
    hc = V(*head_c)
    ellipsoid(bm, hc, Vector((0.079, 0.093, 0.106)), u=10, v=7)  # (x, depth, height) in Blender
    for s in (-1, 1):
        ellipsoid(bm, V(s * hand[0], hand[1], hand[2]), Vector((0.04, 0.07, 0.024)), u=6, v=5)
    new_object(f'{name}__skin', bm, material('skin', (0.62, 0.45, 0.35), 0.55), root)

    # --- hair cap
    bm = bmesh.new()
    verts = ellipsoid(bm, hc + V(0, 0.012, -0.008), Vector((0.085, 0.1, 0.108)), u=10, v=7)
    # remove everything below a plane that dips toward the back of the head (face stays clear)
    kill = []
    for vtx in verts:
        local = vtx.co - hc
        front = -local.y  # three +Z
        cut = 0.025 + front * 0.55
        if local.z < cut and front > -0.03:
            kill.append(vtx)
        elif local.z < -0.05:
            kill.append(vtx)
    bmesh.ops.delete(bm, geom=kill, context='VERTS')
    new_object(f'{name}__hair', bm, material('hair', (0.03, 0.025, 0.02), 0.7), root)

    if pose == 'standing_tablet':
        bm = bmesh.new()
        box(bm, V(0, 1.14, 0.36), Vector((0.24, 0.17, 0.012)), bevel=0.006, segments=1,
            rot=Matrix.Rotation(math.radians(-50), 3, 'X'))
        new_object(f'{name}__prop', bm, material('tablet', (0.05, 0.05, 0.06), 0.3, 0.3), root, smooth=False)
    return root


def build_explorer(offset: Vector) -> bpy.types.Object:
    """Standing person split at the hips/shoulders so three.js can animate a walk cycle.

    Pivots (three space): legs at (+-0.095, 0.94, 0), arms at (+-0.19, 1.44, 0).
    """
    root = new_root('explorer', offset)
    fwd_hint = Vector((0, -1, 0))
    top = material('cloth_top', (0.25, 0.3, 0.38), 0.85)
    bottom = material('cloth_bottom', (0.1, 0.12, 0.16), 0.9)
    skin = material('skin', (0.62, 0.45, 0.35), 0.55)

    torso_rings = [(0.96, 0.155, 0.105), (1.12, 0.145, 0.095), (1.30, 0.165, 0.105),
                   (1.42, 0.185, 0.1), (1.49, 0.12, 0.075), (1.52, 0.065, 0.06)]
    bm = bmesh.new()
    loft(bm, [V(0, y, 0) for (y, _, _) in torso_rings], [(rx, ry) for (_, rx, ry) in torso_rings],
         segs=12, hint=fwd_hint, dome=0.4)
    # hood folded at the back of the neck
    loft(bm, [V(0, 1.5, -0.07), V(0, 1.53, -0.11)], [(0.11, 0.05), (0.09, 0.04)], segs=8, hint=fwd_hint)
    new_object('explorer__torso', bm, top, root)

    bm = bmesh.new()
    hips = [(1.06, 0.15, 0.1), (0.97, 0.172, 0.12), (0.88, 0.155, 0.11)]
    loft(bm, [V(0, y, -0.01) for (y, _, _) in hips], [(rx, ry) for (_, rx, ry) in hips], segs=12, hint=fwd_hint)
    new_object('explorer__hips', bm, bottom, root)

    for side, tag in ((-1, 'L'), (1, 'R')):
        bm = bmesh.new()
        loft(bm, [V(side * 0.095, 0.95, 0.0), V(side * 0.1, 0.5, 0.025), V(side * 0.105, 0.11, -0.01)],
             [(0.09, 0.09), (0.063, 0.063), (0.047, 0.047)], segs=9, dome=0.4)
        new_object(f'explorer__leg{tag}', bm, bottom, root)
        bm = bmesh.new()
        loft(bm, [V(side * 0.105, 0.07, -0.04), V(side * 0.105, 0.05, 0.14)], [(0.05, 0.042), (0.045, 0.035)],
             segs=8, hint=Vector((0, 0, 1)), dome=0.8)
        new_object(f'explorer__shoe{tag}', bm, material('shoes', (0.85, 0.85, 0.85), 0.6), root)
        bm = bmesh.new()
        loft(bm, [V(side * 0.19, 1.44, 0.0), V(side * 0.235, 1.16, -0.03), V(side * 0.245, 0.9, 0.04)],
             [(0.06, 0.06), (0.048, 0.048), (0.04, 0.04)], segs=8, dome=0.5)
        new_object(f'explorer__arm{tag}', bm, top, root)
        bm = bmesh.new()
        ellipsoid(bm, V(side * 0.245, 0.83, 0.05), Vector((0.04, 0.07, 0.026)), u=7, v=5)
        new_object(f'explorer__hand{tag}', bm, skin, root)

    hc = V(0, 1.7, 0.03)
    bm = bmesh.new()
    loft(bm, [V(0, 1.48, 0.0), V(0, 1.6, 0.02)], [(0.05, 0.05), (0.048, 0.048)], segs=8)
    ellipsoid(bm, hc, Vector((0.079, 0.093, 0.106)), u=14, v=10)
    ellipsoid(bm, hc + V(0, -0.012, 0.09), Vector((0.016, 0.02, 0.024)), u=6, v=4)
    for sx in (-1, 1):  # ears
        ellipsoid(bm, hc + V(sx * 0.078, 0.0, -0.005), Vector((0.012, 0.025, 0.03)), u=5, v=4)
    new_object('explorer__head', bm, skin, root)

    bm = bmesh.new()
    verts = ellipsoid(bm, hc + V(0, 0.014, -0.008), Vector((0.086, 0.101, 0.109)), u=14, v=10)
    kill = []
    for vtx in verts:
        local = vtx.co - hc
        front = -local.y
        if (local.z < 0.025 + front * 0.55 and front > -0.03) or local.z < -0.05:
            kill.append(vtx)
    bmesh.ops.delete(bm, geom=kill, context='VERTS')
    new_object('explorer__hair', bm, material('hair', (0.03, 0.025, 0.02), 0.7), root)

    bm = bmesh.new()
    box(bm, V(0, 1.24, -0.2), Vector((0.3, 0.14, 0.42)), bevel=0.04, segments=2)
    for sx in (-1, 1):
        loft(bm, [V(sx * 0.1, 1.44, -0.12), V(sx * 0.12, 1.47, 0.0), V(sx * 0.12, 1.2, 0.1)],
             [(0.022, 0.008), (0.022, 0.008), (0.022, 0.008)], segs=4)
    new_object('explorer__pack', bm, material('backpack', (0.05, 0.06, 0.08), 0.6), root)
    return root


# ---------------------------------------------------------------------------
# Furniture
# ---------------------------------------------------------------------------

def build_chair(offset: Vector) -> bpy.types.Object:
    """Polypropylene stacking chair with chrome tube frame, front = +Z."""
    root = new_root('chair', offset)
    bm = bmesh.new()
    # seat pan (slightly dished) and curved back shell
    box(bm, V(0, 0.445, -0.02), Vector((0.44, 0.42, 0.03)), bevel=0.012, segments=2)
    back_pts = []
    for i in range(6):
        t = i / 5
        y = 0.56 + t * 0.3
        z = -0.23 - t * 0.06
        back_pts.append((y, z))
    rows = []
    cols = 7
    for (y, z) in back_pts:
        row = []
        for c in range(cols):
            u = c / (cols - 1) - 0.5
            x = u * 0.42
            zz = z + (u * u) * 0.12  # wrap-around curvature
            row.append(bm.verts.new(V(x, y, zz)))
        rows.append(row)
    front = []
    for r in range(len(rows) - 1):
        for c in range(cols - 1):
            front.append(bm.faces.new((rows[r][c], rows[r][c + 1], rows[r + 1][c + 1], rows[r + 1][c])))
    ret = bmesh.ops.solidify(bm, geom=front, thickness=0.018)
    new_object('chair__shell', bm, material('chair_shell', (0.06, 0.065, 0.075), 0.45), root)

    bm = bmesh.new()
    for sx in (-1, 1):
        cylinder(bm, V(sx * 0.2, 0.43, 0.18), V(sx * 0.225, 0.0, 0.22), 0.011, 0.011, segs=6, caps=False)
        cylinder(bm, V(sx * 0.2, 0.43, -0.2), V(sx * 0.225, 0.0, -0.25), 0.011, 0.011, segs=6, caps=False)
        cylinder(bm, V(sx * 0.2, 0.43, -0.2), V(sx * 0.205, 0.8, -0.28), 0.011, 0.011, segs=6, caps=False)
        cylinder(bm, V(sx * 0.21, 0.43, 0.19), V(sx * 0.21, 0.43, -0.21), 0.01, 0.01, segs=6, caps=False)
    new_object('chair__frame', bm, material('chrome', (0.75, 0.76, 0.78), 0.25, 1.0), root)
    return root


def build_table(offset: Vector) -> bpy.types.Object:
    """1.9 m round hackathon pod table: laminate top, fitted skirt, pedestal, central power hub."""
    root = new_root('table', offset)
    R = 0.95
    bm = bmesh.new()
    lathe(bm, [(0.0, 0.755), (R - 0.015, 0.755), (R, 0.745), (R, 0.722), (0.0, 0.722)], segs=36)
    new_object('table__top', bm, material('table_top', (0.86, 0.86, 0.84), 0.35), root)

    bm = bmesh.new()
    pleats = lambda a, h: 1.0 + 0.012 * math.sin(a * 36) * (0.75 - h) * 6
    lathe(bm, [(R + 0.004, 0.73), (R + 0.01, 0.645)], segs=54, wobble=pleats)
    new_object('table__skirt', bm, material('table_skirt', (0.03, 0.035, 0.045), 0.95), root)

    bm = bmesh.new()
    cylinder(bm, V(0, 0.0, 0), V(0, 0.72, 0), 0.055, 0.05, segs=12)
    for k in range(4):
        a = k * math.pi / 2 + math.pi / 4
        box(bm, V(math.cos(a) * 0.2, 0.025, math.sin(a) * 0.2), Vector((0.42, 0.06, 0.04)),
            rot=Matrix.Rotation(-a, 3, 'Z'))
    new_object('table__base', bm, material('dark_metal', (0.08, 0.085, 0.09), 0.4, 0.8), root)

    bm = bmesh.new()
    lathe(bm, [(0.0, 0.755), (0.085, 0.755), (0.085, 0.79), (0.07, 0.83), (0.0, 0.835)], segs=12)
    new_object('table__hub', bm, material('hub', (0.05, 0.055, 0.06), 0.5), root)
    return root


_C4 = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))


def three_matrix(m: Matrix) -> Matrix:
    """Convert a 4x4 transform authored in three.js space into Blender space."""
    return _C4 @ m @ _C4.inverted()


def quad(bm, corners_three: list[tuple[float, float, float]]) -> None:
    """Single UV-mapped quad from three-space corners, counter-clockwise as seen from its front."""
    uv = bm.loops.layers.uv.verify()
    f = bm.faces.new([bm.verts.new(V(*c)) for c in corners_three])
    for loop, co in zip(f.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
        loop[uv].uv = co


def build_laptop(offset: Vector) -> bpy.types.Object:
    """Open laptop: keyboard toward +Z, display tilted back and facing the user at +Z."""
    root = new_root('laptop', offset)
    hinge = Matrix.Translation(V(0, 0.018, -0.105))
    open_rot = three_matrix(Matrix.Rotation(math.radians(-112), 4, 'X'))
    lid_xf = hinge @ open_rot

    bm = bmesh.new()
    box(bm, V(0, 0.009, 0.0), Vector((0.32, 0.22, 0.018)), bevel=0.005, segments=2)
    lid = bmesh.new()
    box(lid, V(0, 0.0035, 0.105), Vector((0.32, 0.21, 0.007)), bevel=0.003, segments=1)
    bmesh.ops.transform(lid, matrix=lid_xf, verts=lid.verts[:])
    tmp = bpy.data.meshes.new('tmp_lid')
    lid.to_mesh(tmp)
    lid.free()
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)
    new_object('laptop__body', bm, material('laptop_body', (0.55, 0.57, 0.6), 0.32, 0.9), root)

    bm = bmesh.new()
    quad(bm, [(-0.135, 0.0185, 0.07), (0.135, 0.0185, 0.07), (0.135, 0.0185, -0.035), (-0.135, 0.0185, -0.035)])
    new_object('laptop__keys', bm, material('keys', (0.04, 0.04, 0.045), 0.6), root, smooth=False, recalc=False)

    bm = bmesh.new()
    # closed-lid space: display sits just under the lid, facing -Y; opening swings it toward the user
    quad(bm, [(-0.145, -0.0006, 0.017), (0.145, -0.0006, 0.017), (0.145, -0.0006, 0.197), (-0.145, -0.0006, 0.197)])
    bmesh.ops.transform(bm, matrix=lid_xf, verts=bm.verts[:])
    new_object('laptop__screen', bm, material('screen', (0.1, 0.2, 0.3), 0.15, emissive=(0.5, 0.8, 1.0)), root,
               smooth=False, recalc=False)
    return root


def build_workbench(offset: Vector) -> bpy.types.Object:
    """Zone F electronics / robotics workbench (2.3 x 1.25 m) with ESD mat, frame and test gear."""
    root = new_root('workbench', offset)
    bm = bmesh.new()
    box(bm, V(0, 0.75, 0), Vector((2.3, 1.25, 0.04)), bevel=0.01, segments=1)
    new_object('workbench__top', bm, material('esd_mat', (0.08, 0.3, 0.22), 0.7), root)
    bm = bmesh.new()
    for sx in (-1, 1):
        for sz in (-1, 1):
            box(bm, V(sx * 1.08, 0.365, sz * 0.55), Vector((0.05, 0.05, 0.73)))
        box(bm, V(sx * 1.08, 0.12, 0), Vector((0.05, 1.1, 0.05)))
    box(bm, V(0, 0.12, -0.55), Vector((2.16, 0.05, 0.05)))
    box(bm, V(0, 1.25, -0.56), Vector((2.2, 0.32, 0.025)))  # instrument shelf
    for sx in (-1, 1):
        box(bm, V(sx * 1.08, 1.0, -0.6), Vector((0.04, 0.04, 0.5)))
    new_object('workbench__frame', bm, material('bench_steel', (0.55, 0.57, 0.6), 0.4, 0.85), root, smooth=False)
    bm = bmesh.new()
    box(bm, V(-0.6, 1.39, -0.56), Vector((0.42, 0.26, 0.24)), bevel=0.01, segments=1)  # oscilloscope
    box(bm, V(0.15, 1.34, -0.56), Vector((0.3, 0.24, 0.14)), bevel=0.01, segments=1)   # bench PSU
    box(bm, V(0.7, 0.81, 0.1), Vector((0.36, 0.26, 0.08)), bevel=0.01, segments=1)     # robot chassis
    cylinder(bm, V(0.58, 0.8, 0.26), V(0.58, 0.8, 0.3), 0.05, 0.05, segs=10)
    cylinder(bm, V(0.82, 0.8, 0.26), V(0.82, 0.8, 0.3), 0.05, 0.05, segs=10)
    box(bm, V(-0.25, 0.78, 0.2), Vector((0.3, 0.2, 0.02)))                             # dev board
    new_object('workbench__gear', bm, material('gear', (0.12, 0.13, 0.15), 0.45, 0.2), root)
    return root


# ---------------------------------------------------------------------------
# Vegetation
# ---------------------------------------------------------------------------

def _set_card_normals(ob: bpy.types.Object, center: Vector, up_bias: float = 0.35) -> None:
    me = ob.data
    normals = []
    for v in me.vertices:
        n = (v.co - center)
        n.z += up_bias * n.length
        if n.length < 1e-5:
            n = Vector((0, 0, 1))
        normals.append(n.normalized())
    me.normals_split_custom_set_from_vertices(normals)


def _card(bm, uv_layer, center: Vector, normal: Vector, size: float, spin: float) -> None:
    n = normal.normalized()
    side, up = _frame(n, Vector((0, 0, 1)))
    rot = Matrix.Rotation(spin, 3, n)
    side, up = rot @ side, rot @ up
    h = size * 0.5
    corners = [center - side * h - up * h, center + side * h - up * h,
               center + side * h + up * h, center - side * h + up * h]
    uvs = [(0, 0), (1, 0), (1, 1), (0, 1)]
    # Front face plus a reversed duplicate so foliage renders single-sided (FrontSide) while both
    # sides keep the same outward "canopy" normal; avoids grey Fresnel sheen on flipped normals.
    front = bm.faces.new([bm.verts.new(c) for c in corners])
    for loop, uv in zip(front.loops, uvs):
        loop[uv_layer].uv = uv
    back = bm.faces.new([bm.verts.new(c) for c in reversed(corners)])
    for loop, uv in zip(back.loops, list(reversed(uvs))):
        loop[uv_layer].uv = uv


def build_tree(name: str, offset: Vector, kind: str, seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    root = new_root(name, offset)
    bark = bmesh.new()
    leaves = bmesh.new()
    uv = leaves.loops.layers.uv.new('UVMap')
    anchors: list[tuple[Vector, float]] = []

    def grow(start: Vector, direction: Vector, length: float, radius: float, depth: int, max_depth: int):
        bend = Vector((rng.uniform(-0.25, 0.25), rng.uniform(-0.25, 0.25), rng.uniform(-0.05, 0.12)))
        mid = start + direction * (length * 0.5) + bend * length * 0.25
        end = start + (direction + bend * 0.5).normalized() * length
        loft(bark, [start, mid, end], [(radius, radius), (radius * 0.82, radius * 0.82), (radius * 0.62, radius * 0.62)],
             segs=max(5, 8 - depth), cap_start=False, dome=0.3)
        if depth >= max_depth:
            anchors.append((end, length))
            anchors.append((mid, length * 0.8))
            return
        kids = rng.randint(3, 4) if depth == 0 else rng.randint(2, 3)
        for k in range(kids):
            az = (k / kids) * 2 * math.pi + rng.uniform(-0.4, 0.4)
            if kind == 'columnar':
                tilt = math.radians(rng.uniform(22, 32))
            else:
                tilt = math.radians(rng.uniform(35, 58)) if depth == 0 else math.radians(rng.uniform(25, 55))
            dirn = Vector((math.cos(az) * math.sin(tilt), math.sin(az) * math.sin(tilt), math.cos(tilt)))
            dirn = (dirn + direction * 0.35).normalized()
            grow(end, dirn, length * rng.uniform(0.62, 0.78), radius * 0.6, depth + 1, max_depth)

    if kind == 'spreading':
        # Neem / rain-tree style broad dome canopy
        trunk_top = Vector((0, 0, 2.3))
        loft(bark, [Vector((0, 0, -0.1)), Vector((0.05, 0.02, 1.2)), trunk_top],
             [(0.32, 0.32), (0.23, 0.23), (0.2, 0.2)], segs=9, cap_start=False, dome=0.2)
        grow(trunk_top, Vector((0, 0, 1)), 2.1, 0.17, 0, 3)
        crown_center = Vector((0, 0, 5.6))
        shell = (4.6, 4.6, 2.7)  # ellipsoid radii x, y, z (Blender)
        shell_cards, shell_size, tip_cards, tip_size = 150, (1.6, 2.3), 2, (1.3, 1.9)
    else:
        # Ashoka (Polyalthia longifolia) style columnar campus tree
        loft(bark, [Vector((0, 0, -0.1)), Vector((0, 0, 4.0)), Vector((0.03, 0, 9.5))],
             [(0.2, 0.2), (0.15, 0.15), (0.05, 0.05)], segs=8, cap_start=False, dome=0.4)
        for i in range(22):
            h = 2.6 + i * 0.31
            az = i * 2.39996
            reach = (1.25 - (h - 1.8) / 8.5) * 1.5 + 0.3
            dirn = Vector((math.cos(az), math.sin(az), -0.35)).normalized()
            start = Vector((0, 0, h))
            end = start + dirn * reach
            loft(bark, [start, end], [(0.035, 0.035), (0.015, 0.015)], segs=5, cap_start=False, dome=0.3)
            anchors.append((end, reach))
        crown_center = Vector((0, 0, 5.6))
        shell = None
        shell_cards, shell_size, tip_cards, tip_size = 190, (0.85, 1.25), 2, (0.8, 1.1)

    # Interior cards at branch tips give depth and self-shadowing inside the canopy
    for (p, L) in anchors:
        for _ in range(tip_cards):
            jitter = Vector((rng.uniform(-0.5, 0.5), rng.uniform(-0.5, 0.5), rng.uniform(-0.3, 0.4)))
            c = p + jitter * (0.8 if kind == 'spreading' else 0.4)
            n = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-0.3, 1))).normalized()
            _card(leaves, uv, c, n, rng.uniform(*tip_size), rng.uniform(0, 2 * math.pi))

    # Outer shell cards define a full, irregular silhouette
    for i in range(shell_cards):
        if kind == 'spreading':
            # golden-spiral points on the upper ~70% of an ellipsoid, with lumpy radius
            t = (i + 0.5) / shell_cards
            z = 1.0 - 1.55 * t
            r = math.sqrt(max(0.0, 1.0 - z * z))
            az = i * 2.39996
            lump = 0.82 + 0.28 * (0.5 + 0.5 * math.sin(az * 3.0 + z * 4.0)) + rng.uniform(-0.08, 0.08)
            unit = Vector((math.cos(az) * r, math.sin(az) * r, z))
            c = crown_center + Vector((unit.x * shell[0], unit.y * shell[1], unit.z * shell[2])) * lump
        else:
            t = rng.random()
            h = 1.9 + t * 7.7
            prof = math.sin(math.pi * min(1.0, (h - 1.4) / 8.6)) ** 0.75
            rad = 0.25 + 1.35 * prof
            az = rng.uniform(0, 2 * math.pi)
            unit = Vector((math.cos(az), math.sin(az), -0.15))
            c = Vector((0, 0, h)) + Vector((math.cos(az) * rad, math.sin(az) * rad, 0)) * rng.uniform(0.75, 1.05)
        n = (unit.normalized() + Vector((rng.uniform(-0.5, 0.5), rng.uniform(-0.5, 0.5), rng.uniform(-0.3, 0.5)))).normalized()
        _card(leaves, uv, c, n, rng.uniform(*shell_size), rng.uniform(0, 2 * math.pi))

    new_object(f'{name}__bark', bark, material('bark', (0.24, 0.19, 0.15), 0.92), root)
    atlas = 'leaf_cluster_a.png' if kind == 'spreading' else 'leaf_cluster_b.png'
    lob = new_object(f'{name}__leaves', leaves, material(f'leaves_{kind}', (1, 1, 1), 0.75, texture=atlas), root,
                     recalc=False)
    _set_card_normals(lob, crown_center)
    return root


def build_palm(offset: Vector, seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    root = new_root('palm', offset)
    bm = bmesh.new()
    pts = []
    radii = []
    H = 6.6
    for i in range(23):
        t = i / 22
        x = math.sin(t * 1.4) * 0.35
        pts.append(Vector((x, 0, -0.1 + t * H)))
        r = 0.21 - 0.06 * t
        radii.append((r * (1.0 if i % 2 else 0.93),) * 2)
    loft(bm, pts, radii, segs=10, cap_start=False, dome=0.2)
    top = pts[-1]
    # leaf-base boots
    ellipsoid(bm, top + Vector((0, 0, 0.1)), Vector((0.26, 0.26, 0.38)), u=10, v=6)
    new_object('palm__trunk', bm, material('palm_trunk', (0.36, 0.31, 0.25), 0.95), root)

    fr = bmesh.new()
    uv = fr.loops.layers.uv.new('UVMap')
    count = 20
    for k in range(count):
        az = k * 2.39996 + rng.uniform(-0.2, 0.2)
        pitch = rng.uniform(0.25, 1.05)  # elevation of the frond base (radians above horizontal)
        L = rng.uniform(3.4, 4.3)
        W = L * 0.42
        d = Vector((math.cos(az), math.sin(az), 0))
        side = Vector((-d.y, d.x, 0))
        segs = 8
        rows = []
        for s in range(segs + 1):
            t = s / segs
            horiz = math.cos(pitch) * t * L
            vert = math.sin(pitch) * t * L - 1.25 * (t * L) ** 2 / L * (1.0 + (0.7 - pitch))
            center = top + d * horiz + Vector((0, 0, vert + 0.25))
            w = W * 0.5 * (0.35 + 0.65 * math.sin(math.pi * min(1.0, t * 1.1)))
            fold = 0.16 * w
            row = [fr.verts.new(center - side * w - Vector((0, 0, fold))),
                   fr.verts.new(center),
                   fr.verts.new(center + side * w - Vector((0, 0, fold)))]
            rows.append((row, t))
        for s in range(segs):
            (a, ta), (b, tb) = rows[s], rows[s + 1]
            for c in range(2):
                us = [c * 0.5, (c + 1) * 0.5, (c + 1) * 0.5, c * 0.5]
                vs = [1 - ta, 1 - ta, 1 - tb, 1 - tb]
                f = fr.faces.new((a[c], a[c + 1], b[c + 1], b[c]))
                for loop, uu, vv in zip(f.loops, us, vs):
                    loop[uv].uv = (uu, vv)
                # reversed twin with its own vertices (single-sided rendering, shared outward normals)
                twin = [fr.verts.new(v.co.copy()) for v in (b[c], b[c + 1], a[c + 1], a[c])]
                f2 = fr.faces.new(twin)
                for loop, uu, vv in zip(f2.loops, list(reversed(us)), list(reversed(vs))):
                    loop[uv].uv = (uu, vv)
    fob = new_object('palm__fronds', fr, material('palm_fronds', (1, 1, 1), 0.7, texture='palm_frond.png'), root,
                     recalc=False)
    _set_card_normals(fob, top - Vector((0, 0, 0.8)), up_bias=0.6)
    return root


# ---------------------------------------------------------------------------
# Vehicles
# ---------------------------------------------------------------------------

def build_bus(offset: Vector) -> bpy.types.Object:
    """Yellow 11 m campus bus, front = +Z."""
    root = new_root('bus', offset)
    L, Wd, base, top = 11.0, 2.5, 0.42, 3.25
    bm = bmesh.new()
    box(bm, V(0, (base + top) / 2, 0), Vector((Wd, L, top - base)), bevel=0.14, segments=3)
    new_object('bus__paint', bm, material('bus_paint', (0.85, 0.6, 0.02), 0.32, 0.0), root)

    bm = bmesh.new()
    # side windows (both sides), split by pillars
    n_win = 8
    span0, span1 = -4.85, 3.9
    pitch = (span1 - span0) / n_win
    for sx in (-1, 1):
        for i in range(n_win):
            z0 = span0 + i * pitch + 0.07
            z1 = z0 + pitch - 0.14
            box(bm, V(sx * (Wd / 2 + 0.004), 2.22, (z0 + z1) / 2), Vector((0.02, z1 - z0, 0.95)))
    # door (right/passenger side, front)
    box(bm, V(Wd / 2 + 0.004, 1.55, 4.55), Vector((0.02, 0.95, 2.1)))
    # windshield and rear glass
    box(bm, V(0, 2.05, L / 2 + 0.004), Vector((Wd - 0.22, 0.02, 1.45)))
    box(bm, V(0, 2.35, -L / 2 - 0.004), Vector((Wd - 0.4, 0.02, 0.85)))
    new_object('bus__glass', bm, material('bus_glass', (0.02, 0.03, 0.04), 0.06, 0.0), root, smooth=False)

    bm = bmesh.new()
    for zz, d in ((L / 2 + 0.06, 1), (-L / 2 - 0.06, -1)):
        box(bm, V(0, 0.6, zz), Vector((Wd + 0.06, 0.12, 0.3)), bevel=0.04, segments=2)
    box(bm, V(0, 0.52, 0), Vector((Wd + 0.02, L - 0.4, 0.18)), bevel=0.03, segments=1)  # rubbing strip / skirt
    box(bm, V(0, 3.0, L / 2 + 0.02), Vector((Wd - 0.5, 0.06, 0.26)), bevel=0.02, segments=1)  # destination board
    for sx in (-1, 1):  # mirror arms + heads
        cylinder(bm, V(sx * 1.2, 2.6, 5.35), V(sx * 1.55, 2.6, 5.75), 0.02, 0.02, segs=5)
        box(bm, V(sx * 1.55, 2.25, 5.78), Vector((0.08, 0.2, 0.5)), bevel=0.02, segments=1)
    new_object('bus__trim', bm, material('bus_trim', (0.02, 0.02, 0.022), 0.6), root)

    tire = bmesh.new()
    hub = bmesh.new()
    for zz in (3.45, -2.75):
        for sx in (-1, 1):
            c = V(sx * (Wd / 2 - 0.16), 0.5, zz)
            axis = Vector((1, 0, 0))
            a = c - axis * 0.16
            b = c + axis * 0.16
            loft(tire, [a, a + axis * 0.03, b - axis * 0.03, b], [(0.44, 0.44), (0.5, 0.5), (0.5, 0.5), (0.44, 0.44)],
                 segs=18, dome=0.0)
            cylinder(hub, c + axis * sx * 0.155, c + axis * sx * 0.175, 0.3, 0.26, segs=14)
    new_object('bus__tires', tire, material('tire', (0.025, 0.025, 0.025), 0.85), root)
    new_object('bus__hubs', hub, material('bus_hub', (0.7, 0.7, 0.72), 0.3, 1.0), root)

    bm = bmesh.new()
    for sx in (-1, 1):
        box(bm, V(sx * 0.95, 0.95, L / 2 + 0.01), Vector((0.32, 0.02, 0.16)))
    new_object('bus__headlights', bm, material('headlight', (1, 1, 0.95), 0.1, emissive=(1, 0.95, 0.85)), root,
               smooth=False)
    bm = bmesh.new()
    for sx in (-1, 1):
        box(bm, V(sx * 1.05, 1.0, -L / 2 - 0.01), Vector((0.2, 0.02, 0.35)))
    new_object('bus__taillights', bm, material('taillight', (0.6, 0.02, 0.02), 0.2, emissive=(1, 0.05, 0.02)), root,
               smooth=False)
    return root


# ---------------------------------------------------------------------------
# Bake + export
# ---------------------------------------------------------------------------

def bake_ao(roots: list[bpy.types.Object], distance_by_root: dict[str, float]) -> None:
    sc = bpy.context.scene
    bpy.ops.mesh.primitive_plane_add(size=2000, location=(0, 0, 0))
    ground = bpy.context.active_object
    ground.name = 'bake_ground'
    for r in roots:
        sc.world.light_settings.distance = distance_by_root.get(r.name, 0.45)
        for ob in r.children:
            if ob.type != 'MESH':
                continue
            me = ob.data
            attr = me.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT')
            me.color_attributes.active_color = attr
            me.color_attributes.render_color_index = me.color_attributes.find('AO')
            bpy.ops.object.select_all(action='DESELECT')
            ob.select_set(True)
            bpy.context.view_layer.objects.active = ob
            bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
            for d in attr.data:
                ao = d.color[0]
                ao = 0.35 + 0.65 * ao
                d.color = (ao, ao, ao, 1.0)
        print(f'  baked AO: {r.name}', flush=True)
    bpy.data.objects.remove(ground, do_unlink=True)


def main() -> None:
    reset_scene()
    roots: list[bpy.types.Object] = []
    spacing = 60.0
    slot = [0]

    def nxt() -> Vector:
        slot[0] += 1
        return Vector(((slot[0] % 6) * spacing, (slot[0] // 6) * spacing, 0))

    roots.append(build_person('person_seated', nxt(), 'seated'))
    roots.append(build_person('person_standing', nxt(), 'standing'))
    roots.append(build_person('person_tablet', nxt(), 'standing_tablet'))
    roots.append(build_explorer(nxt()))
    roots.append(build_chair(nxt()))
    roots.append(build_table(nxt()))
    roots.append(build_laptop(nxt()))
    roots.append(build_workbench(nxt()))
    roots.append(build_tree('tree_spreading', nxt(), 'spreading', 7))
    roots.append(build_tree('tree_columnar', nxt(), 'columnar', 9))
    roots.append(build_palm(nxt(), 5))
    roots.append(build_bus(nxt()))

    # The seated person needs the chair + table + laptop around it while baking so thighs,
    # hands and the seat pick up realistic contact occlusion.
    seat_root = roots[0]
    helpers = []
    for src in ('asset_chair', 'asset_table', 'asset_laptop'):
        r = bpy.data.objects[src]
        for ob in r.children:
            dup = ob.copy()
            dup.data = ob.data.copy()
            bpy.context.scene.collection.objects.link(dup)
            dup.parent = None
            local = ob.matrix_world.copy()
            local.translation -= r.location
            if src == 'asset_chair':
                place = Matrix.Translation(seat_root.location)
            else:
                # table centre 1.38 m in front of the seat, laptop at the near edge
                if src == 'asset_table':
                    place = Matrix.Translation(seat_root.location + V(0, 0, 1.38))
                else:
                    place = Matrix.Translation(seat_root.location + V(0, 0.755, 0.6)) @ \
                        Matrix.Rotation(math.pi, 4, 'Z')
            dup.matrix_world = place @ local
            helpers.append(dup)

    dist = {'asset_tree_spreading': 1.6, 'asset_tree_columnar': 1.2, 'asset_palm': 1.0, 'asset_bus': 0.9,
            'asset_table': 0.5}
    bake_ao(roots, dist)
    for h in helpers:
        bpy.data.objects.remove(h, do_unlink=True)

    for r in roots:
        r.location = (0, 0, 0)

    bpy.ops.object.select_all(action='DESELECT')
    for r in roots:
        r.select_set(True)
        for ob in r.children:
            ob.select_set(True)
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_PATH,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_texcoords=True,
        export_vertex_color='ACTIVE',
        export_all_vertex_colors=False,
        export_materials='EXPORT',
        export_image_format='AUTO',
    )
    tris = 0
    for r in roots:
        t = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in r.children if ob.type == 'MESH')
        tris += t
        print(f'  {r.name}: {t} tris')
    print(f'Exported {OUT_PATH} ({os.path.getsize(OUT_PATH) / 1024:.0f} KB, {tris} tris total)')


if __name__ == '__main__':
    main()
