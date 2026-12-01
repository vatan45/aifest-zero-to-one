import * as THREE from 'three';

/**
 * Procedural elevation textures for the 3-floor Chandigarh University Guest House that sits in the
 * 140 × 170 ft notch east of the arena (Zone D / Zone F side).
 *
 * Style: warm cream plaster, light concrete floor bands, aluminium sliding windows (some with
 * curtains drawn, which read as lit rooms at night via deriveFacadeMaps), balcony doors with
 * railings every third bay, and shadowed chajja (sunshade) lines above each window.
 */

export const GUEST_HOUSE_FLOORS = 3;
export const GUEST_HOUSE_FLOOR_HEIGHT_M = 3.4;

function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function createGuestHouseFacadeTexture(
  widthMeters: number,
  seed: number,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const bays = Math.max(4, Math.round(widthMeters / 3.7));
  const bayPx = 128;
  const w = bays * bayPx;
  const heightMeters = GUEST_HOUSE_FLOORS * GUEST_HOUSE_FLOOR_HEIGHT_M;
  const pxPerM = w / widthMeters;
  const h = Math.round(heightMeters * pxPerM);
  const floorPx = h / GUEST_HOUSE_FLOORS;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rand = seeded(seed);

  // Cream textured plaster
  ctx.fillStyle = '#EDE6DA';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < w * h * 0.004; i++) {
    const v = 214 + Math.floor(rand() * 26);
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 16},0.25)`;
    ctx.fillRect(rand() * w, rand() * h, 2, 2);
  }
  // Rain streaks below sills
  for (let i = 0; i < bays * 2; i++) {
    const x = rand() * w;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(120,110,95,0.0)');
    grad.addColorStop(1, 'rgba(120,110,95,0.10)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, rand() * h * 0.5, 3 + rand() * 5, h);
  }

  for (let f = 0; f < GUEST_HOUSE_FLOORS; f++) {
    // Floor index 0 = top floor in canvas space
    const top = f * floorPx;
    const bottom = top + floorPx;
    // Exposed concrete floor-slab band at the bottom of each storey
    ctx.fillStyle = '#D4CFC6';
    ctx.fillRect(0, bottom - 0.28 * pxPerM, w, 0.28 * pxPerM);
    ctx.fillStyle = 'rgba(80,70,60,0.18)';
    ctx.fillRect(0, bottom - 0.28 * pxPerM, w, 2);

    for (let b = 0; b < bays; b++) {
      const bx = b * bayPx;
      // Pilaster between bays
      ctx.fillStyle = '#E2DACC';
      ctx.fillRect(bx, top, 6, floorPx);

      const isBalcony = b % 3 === 1;
      const winW = (isBalcony ? 1.5 : 1.8) * pxPerM;
      const winH = (isBalcony ? 2.25 : 1.35) * pxPerM;
      const sill = (isBalcony ? 0.2 : 0.95) * pxPerM;
      const x0 = bx + (bayPx - winW) / 2;
      const y0 = bottom - 0.28 * pxPerM - sill - winH;

      // Chajja (sunshade) shadow band above each opening
      ctx.fillStyle = 'rgba(90,82,70,0.35)';
      ctx.fillRect(x0 - 0.35 * pxPerM, y0 - 0.12 * pxPerM, winW + 0.7 * pxPerM, 0.22 * pxPerM);

      // Aluminium frame
      ctx.fillStyle = '#C9CED3';
      ctx.fillRect(x0 - 3, y0 - 3, winW + 6, winH + 6);

      // Glass panes (two sliding leaves); some rooms have warm curtains drawn
      const curtained = rand() < 0.38;
      for (let p = 0; p < 2; p++) {
        const px = x0 + p * (winW / 2);
        const grad = ctx.createLinearGradient(px, y0, px, y0 + winH);
        if (curtained) {
          grad.addColorStop(0, '#C9B48E');
          grad.addColorStop(1, '#E2CFA4');
        } else {
          grad.addColorStop(0, '#2C3F47');
          grad.addColorStop(0.6, '#3F555D');
          grad.addColorStop(1, '#263840');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(px + 2, y0 + 2, winW / 2 - 4, winH - 4);
        if (!curtained) {
          ctx.fillStyle = 'rgba(220,235,245,0.12)';
          ctx.fillRect(px + 4, y0 + 4, (winW / 2) * 0.35, winH * 0.45);
        }
      }
      // Centre meeting stile
      ctx.fillStyle = '#B8BEC4';
      ctx.fillRect(x0 + winW / 2 - 2, y0, 4, winH);

      if (isBalcony) {
        // Balcony railing (mild-steel balusters)
        const railTop = bottom - 0.28 * pxPerM - 1.0 * pxPerM;
        ctx.fillStyle = '#5B5F63';
        ctx.fillRect(x0 - 0.45 * pxPerM, railTop, winW + 0.9 * pxPerM, 3);
        for (let r = x0 - 0.45 * pxPerM; r < x0 + winW + 0.45 * pxPerM; r += 7) {
          ctx.fillRect(r, railTop, 2, 1.0 * pxPerM);
        }
      } else if (rand() < 0.22) {
        // Split-AC outdoor unit under the sill
        const acW = 0.85 * pxPerM;
        const acH = 0.55 * pxPerM;
        const ax = x0 + winW - acW;
        const ay = y0 + winH + 0.12 * pxPerM;
        ctx.fillStyle = '#E4E6E8';
        ctx.fillRect(ax, ay, acW, acH);
        ctx.fillStyle = '#8D9399';
        ctx.beginPath();
        ctx.arc(ax + acW * 0.36, ay + acH / 2, acH * 0.33, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function createGuestHouseSignTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 1024;
  const h = 192;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#16233A';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#C8102E';
  ctx.fillRect(28, 34, 124, 124);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 64px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CU', 90, 98);
  ctx.textAlign = 'left';
  ctx.font = 'bold 78px Arial, Helvetica, sans-serif';
  ctx.fillText('GUEST HOUSE', 184, 84);
  ctx.font = '600 30px Arial, Helvetica, sans-serif';
  ctx.fillStyle = '#C9D4E4';
  ctx.fillText('CHANDIGARH UNIVERSITY', 188, 148);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}
