"""
Seamless PBR texture generator for the Zero to One 3D arena.

Every map is synthesised in the frequency domain (FFT spectral synthesis) or with
periodic Voronoi cells, so all outputs tile perfectly with no visible seams.

Outputs (public/textures/<set>/):
  albedo.webp  sRGB base colour
  normal.webp  tangent-space normal map (OpenGL / +Y convention, as three.js expects)
  orm.webp     packed R = ambient occlusion, G = roughness, B = metalness (glTF layout)

Plus RGBA foliage atlases used by the Blender asset builder (tools/blender).

Usage:
  python tools/texturegen/generate_pbr_textures.py [--out public/textures] [--size 1024]
Requires numpy, scipy, pillow.
"""

from __future__ import annotations

import argparse
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.spatial import cKDTree

# ---------------------------------------------------------------------------
# Core seamless noise primitives
# ---------------------------------------------------------------------------


def _freq_grid(n: int) -> np.ndarray:
    f = np.fft.fftfreq(n) * n
    return np.hypot(f[:, None], f[None, :])


def spectral_noise(n: int, beta: float, seed: int, fmin: float = 1.0, fmax: float | None = None,
                   aniso: tuple[float, float] = (1.0, 1.0)) -> np.ndarray:
    """Tileable 1/f^beta noise normalised to 0..1. Frequencies are cycles per tile."""
    rng = np.random.default_rng(seed)
    spectrum = np.fft.fft2(rng.standard_normal((n, n)))
    fy = np.fft.fftfreq(n)[:, None] * n * aniso[1]
    fx = np.fft.fftfreq(n)[None, :] * n * aniso[0]
    f = np.hypot(fx, fy)
    f[0, 0] = 1.0
    amp = f ** (-beta / 2.0)
    amp *= 1.0 / (1.0 + np.exp(np.clip(-(f - fmin) * 2.0, -60.0, 60.0)))  # soft high-pass
    if fmax is not None:
        amp *= 1.0 / (1.0 + np.exp(np.clip((f - fmax) / max(1.0, fmax * 0.08), -60.0, 60.0)))
    amp[0, 0] = 0.0
    out = np.real(np.fft.ifft2(spectrum * amp))
    out -= out.min()
    out /= max(1e-9, out.max())
    return out


def periodic_worley(n: int, count: int, seed: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Periodic Worley noise: returns (F1 distance, F2 distance, cell id) in pixel units."""
    rng = np.random.default_rng(seed)
    pts = rng.random((count, 2)) * n
    tree = cKDTree(pts, boxsize=n)
    yy, xx = np.mgrid[0:n, 0:n]
    query = np.stack([yy.ravel() + 0.5, xx.ravel() + 0.5], axis=1) % n
    d, idx = tree.query(query, k=2)
    return d[:, 0].reshape(n, n), d[:, 1].reshape(n, n), idx[:, 0].reshape(n, n)


def blur_periodic(img: np.ndarray, sigma_px: float) -> np.ndarray:
    n0, n1 = img.shape
    fy = np.fft.fftfreq(n0)[:, None]
    fx = np.fft.fftfreq(n1)[None, :]
    g = np.exp(-2.0 * (math.pi ** 2) * (sigma_px ** 2) * (fx ** 2 + fy ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(img) * g))


def height_to_normal(height: np.ndarray, strength: float) -> np.ndarray:
    """Seamless normal map (OpenGL convention: +Y = up the texture / +V)."""
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    # Image rows grow downward (= -V once three.js flips Y), so dh/dv = -dy.
    nx = -dx * strength
    ny = dy * strength
    nz = np.ones_like(height)
    length = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.stack([nx / length, ny / length, nz / length], axis=-1)
    return np.clip(normal * 0.5 + 0.5, 0.0, 1.0)


def cavity_ao(height: np.ndarray, radius_px: float, strength: float) -> np.ndarray:
    """Cheap seamless AO: how far each texel sits below its blurred neighbourhood."""
    local = blur_periodic(height, radius_px)
    ao = 1.0 - np.clip((local - height) * strength, 0.0, 1.0)
    return np.clip(ao, 0.0, 1.0)


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1.0 / 2.4) - 0.055)


def hex_lin(hex_str: str) -> np.ndarray:
    hex_str = hex_str.lstrip('#')
    rgb = np.array([int(hex_str[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])
    return srgb_to_linear(rgb)


def lerp(a, b, t):
    return a + (b - a) * t


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def save_rgb(path: str, rgb01: np.ndarray, quality: int = 90) -> None:
    img = Image.fromarray(np.clip(rgb01 * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGB')
    img.save(path, 'WEBP', quality=quality, method=6)


def save_set(out_dir: str, name: str, albedo_lin: np.ndarray, normal01: np.ndarray,
             ao: np.ndarray, rough: np.ndarray, metal: np.ndarray | float = 0.0,
             orm_size: int | None = None) -> None:
    d = os.path.join(out_dir, name)
    os.makedirs(d, exist_ok=True)
    save_rgb(os.path.join(d, 'albedo.webp'), linear_to_srgb(albedo_lin), quality=88)
    save_rgb(os.path.join(d, 'normal.webp'), normal01, quality=92)
    if np.isscalar(metal):
        metal = np.full_like(rough, float(metal))
    orm = np.stack([ao, rough, metal], axis=-1)
    img = Image.fromarray(np.clip(orm * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGB')
    if orm_size and orm_size != img.width:
        img = img.resize((orm_size, orm_size), Image.LANCZOS)
    img.save(os.path.join(d, 'orm.webp'), 'WEBP', quality=88, method=6)
    print(f'  wrote {name}')


# ---------------------------------------------------------------------------
# Material recipes
# ---------------------------------------------------------------------------


def make_asphalt(n: int, out: str) -> None:
    """Aged campus asphalt (tile = 4 m): exposed aggregate, binder, wear, oil and patch repairs."""
    d1, d2, cell = periodic_worley(n, int(n * n / 30), 11)
    stone_mask = smoothstep(2.6, 1.2, d1) * (d2 - d1 > 0.7)
    rng = np.random.default_rng(3)
    stone_tone = rng.random(cell.max() + 1)[cell]

    fine = spectral_noise(n, 0.6, 21, fmin=60)
    mid = spectral_noise(n, 1.8, 22, fmin=3, fmax=80)
    broad = spectral_noise(n, 2.6, 23, fmin=1, fmax=10)
    oil = smoothstep(0.70, 0.86, spectral_noise(n, 2.4, 24, fmin=2, fmax=24))
    patch = smoothstep(0.62, 0.64, spectral_noise(n, 3.2, 25, fmin=1, fmax=6))

    binder = lerp(hex_lin('#3A3C3F'), hex_lin('#55575A'), (broad * 0.7 + mid * 0.3)[..., None])
    stones = lerp(hex_lin('#4E4F50'), hex_lin('#9C9A94'), stone_tone[..., None])
    albedo = lerp(binder, stones, (stone_mask * 0.85)[..., None])
    albedo *= (0.86 + 0.28 * fine)[..., None]
    albedo = lerp(albedo, albedo * 0.55, (oil * 0.75)[..., None])  # oil / tyre staining
    albedo = lerp(albedo, albedo * 0.78 + hex_lin('#2E3033') * 0.2, (patch * 0.9)[..., None])

    height = stone_mask * (0.55 + 0.45 * stone_tone) + fine * 0.25 + mid * 0.2 - patch * 0.05
    normal = height_to_normal(height, 5.5)
    ao = cavity_ao(height, 2.0, 1.6) * 0.92 + 0.08
    rough = np.clip(0.93 - stone_mask * 0.08 - oil * 0.22 + (fine - 0.5) * 0.06, 0.55, 1.0)
    save_set(out, 'asphalt', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


def make_concrete(n: int, out: str) -> None:
    """Sealed bus-park concrete slab (tile = 6 m) with saw-cut control joints at tile edges."""
    broad = spectral_noise(n, 2.8, 31, fmin=1, fmax=12)
    mottled = spectral_noise(n, 2.0, 32, fmin=4, fmax=90)
    fine = spectral_noise(n, 0.7, 33, fmin=90)
    d1, _, _ = periodic_worley(n, 2600, 34)
    pores = smoothstep(1.6, 0.4, d1) * (spectral_noise(n, 0.2, 35) > 0.45)
    trowel = spectral_noise(n, 2.2, 36, fmin=3, fmax=60, aniso=(0.25, 1.0))
    stains = smoothstep(0.66, 0.84, spectral_noise(n, 2.5, 37, fmin=2, fmax=20))
    tyre = smoothstep(0.55, 0.9, spectral_noise(n, 2.0, 38, fmin=1, fmax=30, aniso=(1.0, 0.08)))

    base = lerp(hex_lin('#9D9C97'), hex_lin('#BDBBB4'), (broad * 0.6 + mottled * 0.4)[..., None])
    albedo = base * (0.9 + 0.2 * fine)[..., None] * (0.96 + 0.08 * trowel)[..., None]
    albedo = lerp(albedo, albedo * 0.62, (pores * 0.8)[..., None])
    albedo = lerp(albedo, albedo * 0.78, (stains * 0.55)[..., None])
    albedo = lerp(albedo, albedo * 0.83, (tyre * 0.35)[..., None])

    # Saw-cut control joints along the tile border (6 m bays)
    yy, xx = np.mgrid[0:n, 0:n]
    edge = np.minimum(np.minimum(xx, n - 1 - xx), np.minimum(yy, n - 1 - yy)).astype(float)
    joint = smoothstep(2.2, 0.6, edge)
    albedo = lerp(albedo, hex_lin('#45443F'), (joint * 0.85)[..., None])

    height = fine * 0.18 + mottled * 0.12 - pores * 0.5 - joint * 1.6 + trowel * 0.08
    normal = height_to_normal(height, 4.0)
    ao = np.clip(cavity_ao(height, 2.5, 1.2) * (1.0 - joint * 0.45), 0.0, 1.0)
    rough = np.clip(0.62 + mottled * 0.12 + pores * 0.2 + joint * 0.25 - tyre * 0.06 - stains * 0.08, 0.3, 1.0)
    save_set(out, 'concrete', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


def make_grass(n: int, out: str) -> None:
    """Campus lawn (tile = 5 m) with blade detail, clumping and dry patches."""
    blades_a = spectral_noise(n, 0.35, 41, fmin=140, aniso=(1.0, 0.55))
    blades_b = spectral_noise(n, 0.35, 42, fmin=140, aniso=(0.55, 1.0))
    blades = np.maximum(blades_a, blades_b)
    clumps = spectral_noise(n, 1.6, 43, fmin=10, fmax=120)
    broad = spectral_noise(n, 2.8, 44, fmin=1, fmax=8)
    dry = smoothstep(0.5, 0.95, spectral_noise(n, 2.0, 45, fmin=2, fmax=40)) * 0.7
    soil = smoothstep(0.83, 0.93, spectral_noise(n, 1.4, 46, fmin=8, fmax=160)) * dry

    lush = lerp(hex_lin('#3F6A2A'), hex_lin('#6F9A3E'), (blades * 0.75 + clumps * 0.25)[..., None])
    deep = lerp(hex_lin('#2C4D1E'), hex_lin('#4D7A2F'), blades[..., None])
    albedo = lerp(deep, lush, (0.35 + 0.65 * clumps)[..., None])
    straw = lerp(hex_lin('#7F7A45'), hex_lin('#A79C5E'), blades[..., None])
    albedo = lerp(albedo, straw, (dry * 0.35)[..., None])
    albedo = lerp(albedo, hex_lin('#5E4B37'), (soil * 0.8)[..., None])
    albedo *= (0.86 + 0.24 * broad)[..., None]

    height = blades * 0.8 + clumps * 0.5 - soil * 0.5
    normal = height_to_normal(height, 6.0)
    ao = cavity_ao(height, 1.8, 1.8) * 0.85 + 0.15
    rough = np.clip(0.88 + (1 - blades) * 0.08 - dry * 0.04, 0.7, 1.0)
    save_set(out, 'grass', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


def make_carpet(n: int, out: str) -> None:
    """Exhibition carpet tiles (tile = 2 m = 4 x 4 tiles of 50 cm, quarter-turned)."""
    loops_h = spectral_noise(n, 0.3, 51, fmin=200, aniso=(0.35, 1.0))
    loops_v = spectral_noise(n, 0.3, 52, fmin=200, aniso=(1.0, 0.35))
    fibre = spectral_noise(n, 0.2, 53, fmin=320)
    broad = spectral_noise(n, 2.6, 54, fmin=1, fmax=10)
    wear = smoothstep(0.55, 0.85, spectral_noise(n, 2.2, 55, fmin=1, fmax=12))

    tiles = 4
    yy, xx = np.mgrid[0:n, 0:n]
    ti = (xx * tiles) // n
    tj = (yy * tiles) // n
    quarter = ((ti + tj) % 2).astype(bool)
    pile = np.where(quarter, loops_h, loops_v)
    tile_px = n / tiles
    local_x = (xx % tile_px)
    local_y = (yy % tile_px)
    seam_dist = np.minimum(np.minimum(local_x, tile_px - 1 - local_x), np.minimum(local_y, tile_px - 1 - local_y))
    seam = smoothstep(1.4, 0.2, seam_dist)
    sheen = np.where(quarter, 1.03, 0.97)

    grey = (0.62 + 0.22 * pile + 0.12 * fibre) * sheen * (0.98 + 0.04 * broad) * (1.0 - wear * 0.04)
    grey = grey * (1.0 - seam * 0.35)
    albedo = np.repeat(grey[..., None], 3, axis=-1) * 0.8
    height = pile * 0.7 + fibre * 0.3 - seam * 0.8
    normal = height_to_normal(height, 3.2)
    ao = cavity_ao(height, 1.5, 1.5) * 0.8 + 0.2
    rough = np.clip(0.94 + fibre * 0.05 - wear * 0.06, 0.8, 1.0)
    save_set(out, 'carpet', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


def make_pavers(n: int, out: str) -> None:
    """Concrete block pavers, running bond (tile = 3.2 m, 200 x 100 mm units)."""
    rows = 32
    cols = 16
    row_h = n / rows
    col_w = n / cols
    yy, xx = np.mgrid[0:n, 0:n].astype(float)
    r = np.floor(yy / row_h)
    shift = (r % 2) * (col_w * 0.5)
    xs = (xx + shift) % n
    c = np.floor(xs / col_w)
    lx = xs - c * col_w
    ly = yy - r * row_h
    edge = np.minimum(np.minimum(lx, col_w - lx), np.minimum(ly, row_h - ly))
    joint = smoothstep(2.4, 0.8, edge)
    bevel = smoothstep(0.8, 4.0, edge)

    rng = np.random.default_rng(61)
    uid = (r * cols + c).astype(int) % (rows * cols)
    tone = rng.random(rows * cols)[uid]
    fine = spectral_noise(n, 0.6, 62, fmin=100)
    broad = spectral_noise(n, 2.5, 63, fmin=1, fmax=10)
    dirt = smoothstep(0.6, 0.85, spectral_noise(n, 2.0, 64, fmin=2, fmax=40))

    base = lerp(hex_lin('#B2ACA2'), hex_lin('#C6BFB3'), tone[..., None])
    albedo = base * (0.9 + 0.18 * fine)[..., None] * (0.92 + 0.12 * broad)[..., None]
    albedo = lerp(albedo, albedo * 0.7, (dirt * 0.5)[..., None])
    albedo = lerp(albedo, hex_lin('#5B564E'), (joint * 0.9)[..., None])

    height = bevel * 0.8 + fine * 0.12 - joint * 0.4
    normal = height_to_normal(height, 3.0)
    ao = np.clip(cavity_ao(height, 2.0, 1.4) * (1.0 - joint * 0.4), 0, 1)
    rough = np.clip(0.8 + fine * 0.1 + joint * 0.1 - dirt * 0.05, 0.6, 1.0)
    save_set(out, 'pavers', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


def make_brushed_metal(n: int, out: str) -> None:
    """Brushed / satin structural aluminium (tile = 1 m)."""
    streaks = spectral_noise(n, 0.9, 71, fmin=4, aniso=(0.02, 1.0))
    fine = spectral_noise(n, 0.4, 72, fmin=200, aniso=(0.05, 1.0))
    smudge = spectral_noise(n, 2.4, 73, fmin=1, fmax=12)
    grey = 0.62 + 0.1 * streaks + 0.05 * fine - 0.06 * smudge
    albedo = np.repeat(grey[..., None], 3, axis=-1) * hex_lin('#E6E8EA') / 0.8
    height = streaks * 0.6 + fine * 0.4
    normal = height_to_normal(height, 1.2)
    ao = np.ones_like(grey)
    rough = np.clip(0.32 + streaks * 0.1 + smudge * 0.12, 0.2, 0.7)
    save_set(out, 'metal', albedo, normal, ao, rough, 1.0, orm_size=n // 2)


def make_membrane(n: int, out: str) -> None:
    """Tensioned PVC-coated polyester roof membrane with welded seams (tile = 3 m)."""
    weave_a = spectral_noise(n, 0.1, 81, fmin=300, aniso=(1.0, 0.02))
    weave_b = spectral_noise(n, 0.1, 82, fmin=300, aniso=(0.02, 1.0))
    grime = spectral_noise(n, 2.6, 83, fmin=1, fmax=10)
    streak = spectral_noise(n, 1.6, 84, fmin=2, fmax=60, aniso=(0.06, 1.0))
    yy, xx = np.mgrid[0:n, 0:n]
    seam_d = np.minimum(xx, n - 1 - xx).astype(float)
    seam = smoothstep(9.0, 3.0, seam_d)
    seam_edge = smoothstep(1.5, 0.0, np.abs(seam_d - 9.0))
    grey = 0.86 + 0.04 * (weave_a + weave_b) - 0.06 * grime - 0.04 * streak * grime
    albedo = np.repeat(grey[..., None], 3, axis=-1) * hex_lin('#F4F2EC') / 0.9
    height = (weave_a + weave_b) * 0.15 + seam * 0.6 - seam_edge * 0.3
    normal = height_to_normal(height, 2.5)
    ao = np.clip(1.0 - seam_edge * 0.2, 0, 1)
    rough = np.clip(0.48 + grime * 0.14 + seam * 0.05, 0.3, 0.8)
    save_set(out, 'membrane', albedo, normal, ao, rough, 0.0, orm_size=n // 2)


# ---------------------------------------------------------------------------
# Foliage atlases (RGBA cut-out cards consumed by the Blender asset builder)
# ---------------------------------------------------------------------------


def _leaf_polygon(cx, cy, length, width, angle):
    pts = []
    steps = 10
    for i in range(steps + 1):
        t = i / steps
        w = math.sin(math.pi * t) ** 0.8 * width * 0.5
        pts.append((t * length, w))
    for i in range(steps, -1, -1):
        t = i / steps
        w = math.sin(math.pi * t) ** 0.8 * width * 0.5
        pts.append((t * length, -w))
    ca, sa = math.cos(angle), math.sin(angle)
    return [(cx + x * ca - y * sa, cy + x * sa + y * ca) for x, y in pts]


def make_leaf_cluster(size: int, out_path: str, seed: int, palette: list[str]) -> None:
    ss = 2
    big = size * ss
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rng = np.random.default_rng(seed)
    cx = cy = big / 2
    # twigs
    for _ in range(14):
        a = rng.uniform(0, 2 * math.pi)
        L = rng.uniform(0.2, 0.44) * big
        draw.line([(cx, cy), (cx + math.cos(a) * L, cy + math.sin(a) * L)], fill=(74, 58, 40, 255), width=int(3 * ss))
    cols = [tuple(int(c * 255) for c in linear_to_srgb(hex_lin(h))) for h in palette]
    for i in range(900):
        r = (rng.random() ** 0.55) * 0.46 * big
        a = rng.uniform(0, 2 * math.pi)
        x = cx + math.cos(a) * r
        y = cy + math.sin(a) * r * 0.92
        L = rng.uniform(0.05, 0.085) * big
        W = L * rng.uniform(0.38, 0.55)
        ang = a + rng.normal(0, 0.9)
        depth = r / (0.46 * big)
        base = np.array(cols[rng.integers(len(cols))], dtype=float)
        shade = 0.62 + 0.55 * (1.0 - depth) * rng.uniform(0.75, 1.1)
        if rng.random() < 0.18:
            shade *= 1.25  # sun-catching leaves
        c = np.clip(base * shade, 0, 255).astype(int)
        draw.polygon(_leaf_polygon(x, y, L, W, ang), fill=(int(c[0]), int(c[1]), int(c[2]), 255))
    img = img.resize((size, size), Image.LANCZOS)
    # premultiplied edge dilation so mip-mapped alpha edges never fringe white/black
    rgb = img.convert('RGB').filter(ImageFilter.MaxFilter(5))
    alpha = img.getchannel('A')
    dilated = Image.composite(img.convert('RGB'), rgb, alpha)
    final = dilated.copy()
    final.putalpha(alpha)
    final.save(out_path, 'PNG', optimize=True)
    print(f'  wrote {os.path.basename(out_path)}')


def make_palm_frond(w: int, h: int, out_path: str, seed: int) -> None:
    ss = 2
    W, H = w * ss, h * ss
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rng = np.random.default_rng(seed)
    rachis_x = W / 2
    draw.line([(rachis_x, H * 0.02), (rachis_x, H * 0.98)], fill=(120, 112, 70, 255), width=int(5 * ss))
    greens = ['#3E6B2B', '#4F7F34', '#5F8E3B', '#365F27']
    cols = [tuple(int(c * 255) for c in linear_to_srgb(hex_lin(h_))) for h_ in greens]
    leaflets = 58
    for i in range(leaflets):
        t = (i + 0.5) / leaflets
        y = H * (0.05 + 0.9 * t)
        span = math.sin(math.pi * min(1.0, t * 1.08)) * W * 0.48 + W * 0.04
        for side in (-1, 1):
            L = span * rng.uniform(0.85, 1.0)
            ang = (math.pi / 2 + side * (math.pi / 2 - rng.uniform(0.55, 0.8)))
            ang = -ang if side < 0 else ang
            base_ang = math.atan2(-0.55, side * 1.0)
            c = np.array(cols[rng.integers(len(cols))], dtype=float) * rng.uniform(0.85, 1.15)
            c = np.clip(c, 0, 255).astype(int)
            draw.polygon(_leaf_polygon(rachis_x, y, L, L * 0.12, base_ang), fill=(int(c[0]), int(c[1]), int(c[2]), 255))
    img = img.resize((w, h), Image.LANCZOS)
    rgb = img.convert('RGB').filter(ImageFilter.MaxFilter(5))
    alpha = img.getchannel('A')
    final = Image.composite(img.convert('RGB'), rgb, alpha)
    final.putalpha(alpha)
    final.save(out_path, 'PNG', optimize=True)
    print(f'  wrote {os.path.basename(out_path)}')


def make_macro_variation(n: int, out: str) -> None:
    """Large-scale (~120 m) luminance/hue variation used to break visible tiling from the air."""
    a = spectral_noise(n, 2.4, 101, fmin=1, fmax=24)
    b = spectral_noise(n, 1.6, 102, fmin=4, fmax=64)
    c = spectral_noise(n, 2.8, 103, fmin=1, fmax=8)
    rgb = np.stack([a, b, c], axis=-1)
    d = os.path.join(out, 'macro')
    os.makedirs(d, exist_ok=True)
    save_rgb(os.path.join(d, 'variation.webp'), rgb, quality=85)
    print('  wrote macro variation')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', '..', 'public', 'textures'))
    ap.add_argument('--foliage-out', default=os.path.join(os.path.dirname(__file__), '..', 'blender', 'textures'))
    ap.add_argument('--size', type=int, default=1024)
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    n = args.size
    print(f'Generating seamless PBR sets at {n}px -> {out}')
    make_asphalt(n, out)
    make_concrete(n, out)
    make_grass(n, out)
    make_carpet(n, out)
    make_pavers(n, out)
    make_brushed_metal(n // 2, out)
    make_membrane(n // 2, out)
    make_macro_variation(512, out)

    fol = os.path.abspath(args.foliage_out)
    os.makedirs(fol, exist_ok=True)
    print(f'Generating foliage atlases -> {fol}')
    make_leaf_cluster(512, os.path.join(fol, 'leaf_cluster_a.png'), 91, ['#3B6B2A', '#4C7D33', '#2F5A22', '#5B8A3A'])
    make_leaf_cluster(512, os.path.join(fol, 'leaf_cluster_b.png'), 92, ['#466F2C', '#5A8434', '#6C8F3C', '#3A5E26'])
    make_palm_frond(256, 1024, os.path.join(fol, 'palm_frond.png'), 93)


if __name__ == '__main__':
    main()
