// "What's here?" for a point on the map:
//  - Gemarkung and Gemeinde from the open administrative boundaries WMS
//    (GetFeatureInfo, CC BY 4.0).
//  - The outline of the parcel under the point, traced from the official
//    parcel map picture. Bavaria publishes parcels openly only as an image
//    (the WMS is not queryable), so we flood-fill the area around the point
//    up to the drawn lines and follow the border of that area.
//
// The traced outline is as good as the Parzellarkarte itself (see README,
// "Accuracy"); buildings that touch a boundary cut notches into it.

import { toUTM, fromUTM } from './geo.js';

const PARCEL_WMS = 'https://geoservices.bayern.de/od/wms/alkis/v1/parzellarkarte';
const ADMIN_WMS = 'https://geoservices.bayern.de/od/wms/alkis/v1/verwaltungsgrenzen';
const OUTLINE_LAYER = 'by_alkis_parzellarkarte_umr_schwarz'; // black lines on transparent
export const TRACE_CRS = 'EPSG:25832'; // the service worker leaves these requests alone

// The WMS draws parcels only up to 1:5000, i.e. 1.4 m per pixel. Search in
// growing windows until the filled area no longer touches the image edge,
// then trace again at a finer resolution over just that area.
const SEARCH = [
  { res: 0.3, size: 1024 },  // ~300 m
  { res: 0.6, size: 2048 },  // ~1.2 km
  { res: 1.2, size: 3000 },  // ~3.6 km
];
const FINE_RES = 0.15;       // m per pixel at best
const MAX_PX = 3000;         // per side; keeps the canvas well within iOS limits
// A corner is dropped if it lies closer than this to the straight line
// between its neighbours: 0.6 % of that line's length, kept between 0.35 m
// and 2.5 m. Long forest boundaries are drawn with slight wobbles of 1–2 m
// (well below the map's accuracy there), while a small plot's real corners
// can be just 2 m off the line.
const SIMPLIFY = { min: 0.35, rel: 0.006, max: 2.5 };
const MIN_AREA_M2 = 5;       // smaller: we hit a label or a symbol

export class TraceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------

/** Gemarkung and Gemeinde at a point: { gemarkung: {name, code}, gemeinde: {name, code} } */
export async function adminAt(lat, lng, { signal } = {}) {
  const { e, n } = toUTM(lat, lng);
  const layers = 'by_alkis_gmkg_komplett,by_alkis_gmd_komplett';
  const bbox = [e - 50, n - 50, e + 50, n + 50].map((v) => v.toFixed(2)).join(',');
  const url = `${ADMIN_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=${layers}&QUERY_LAYERS=${layers}&STYLES=&CRS=${TRACE_CRS}&BBOX=${bbox}&WIDTH=101&HEIGHT=101&I=50&J=50&INFO_FORMAT=text/plain&FEATURE_COUNT=5`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`boundaries service: HTTP ${res.status}`);
  return parseAdmin(await res.text());
}

/** Parses the text/plain GetFeatureInfo answer of the boundaries WMS. */
export function parseAdmin(text) {
  const out = {};
  for (const block of text.split("Layer '").slice(1)) {
    const layer = block.slice(0, block.indexOf("'"));
    const name = /^\s*name = (.+)$/m.exec(block)?.[1].trim();
    const code = /^\s*code = (.+)$/m.exec(block)?.[1].trim();
    if (!name) continue;
    if (/gemarkung/i.test(layer)) out.gemarkung = { name, code };
    else if (/gemeinde/i.test(layer)) out.gemeinde = { name, code };
  }
  return out;
}

/** Fetches the outline picture for `box` and returns 1 for every drawn (line/text) pixel. */
async function wallImage(box, signal) {
  const { minE, maxN, res, w, h } = box;
  const bbox = [minE, maxN - h * res, minE + w * res, maxN].map((v) => v.toFixed(2)).join(',');
  const url = `${PARCEL_WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${OUTLINE_LAYER}&STYLES=&CRS=${TRACE_CRS}&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/png&TRANSPARENT=true`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new TraceError('service', `parcel map service: HTTP ${r.status}`);
  const blob = await r.blob();
  if (!blob.type.startsWith('image/')) throw new TraceError('service', 'parcel map service sent no image');
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  bmp.close?.();
  canvas.width = canvas.height = 0; // free the canvas memory right away (iOS)
  const wall = new Uint8Array(w * h);
  for (let i = 0, j = 3; i < wall.length; i++, j += 4) wall[i] = px[j] > 96 ? 1 : 0;
  return wall;
}

/**
 * Outline of the parcel at a point, traced from the parcel map picture.
 * Returns { points: [{lat, lng}], resolution (m per pixel of the final trace) }.
 */
export async function outlineAt(lat, lng, { signal } = {}) {
  const { e, n } = toUTM(lat, lng);
  const seedOf = (box) => [Math.floor((e - box.minE) / box.res), Math.floor((box.maxN - n) / box.res)];

  // 1. find a window that holds the whole parcel
  let hit = null;
  for (const { res, size } of SEARCH) {
    const box = { minE: e - (res * size) / 2, maxN: n + (res * size) / 2, res, w: size, h: size };
    const wall = await wallImage(box, signal);
    const region = fillRegion(wall, box.w, box.h, ...seedOf(box));
    if (!region.touches) { hit = { box, wall, region }; break; }
  }
  if (!hit) throw new TraceError('too-big', 'No closed parcel outline found within about 3 km. Press inside a parcel on the parcel map.');

  // 2. trace again at a finer resolution over just that area
  const { box: cb, region: cr } = hit;
  const spanE = (cr.maxX - cr.minX + 1) * cb.res;
  const spanN = (cr.maxY - cr.minY + 1) * cb.res;
  const pad = Math.max(10, 0.05 * Math.max(spanE, spanN));
  const res = Math.max(FINE_RES, (Math.max(spanE, spanN) + 2 * pad) / MAX_PX);
  if (res < cb.res * 0.8) {
    const box = {
      minE: cb.minE + cr.minX * cb.res - pad,
      maxN: cb.maxN - cr.minY * cb.res + pad,
      res,
      w: Math.ceil((spanE + 2 * pad) / res),
      h: Math.ceil((spanN + 2 * pad) / res),
    };
    const wall = await wallImage(box, signal);
    const region = fillRegion(wall, box.w, box.h, ...seedOf(box));
    if (!region.touches) hit = { box, wall, region };
  }

  const { box, wall, region } = hit;
  if (region.count * box.res * box.res < MIN_AREA_M2) {
    throw new TraceError('tiny', 'That spot is a label or symbol on the parcel map. Press on an open part of the parcel.');
  }
  const tol = { min: Math.max(1.2, SIMPLIFY.min / box.res), rel: SIMPLIFY.rel, max: SIMPLIFY.max / box.res };
  const ring = outlineOf(region.mask, wall, box.w, box.h, tol);
  if (ring.length < 3) throw new TraceError('shape', 'Could not trace this outline.');
  const points = ring.map(([x, y]) => {
    const [la, ln] = fromUTM(box.minE + (x + 0.5) * box.res, box.maxN - (y + 0.5) * box.res);
    return { lat: la, lng: ln };
  });
  return { points, resolution: box.res };
}

// ---------------------------------------------------------------------
// Image processing on a w×h grid (exported for the tests)
// ---------------------------------------------------------------------

/**
 * Flood-fills (4-connected) the non-wall area around pixel (sx, sy). If the
 * seed is on a line, starts from the nearest free pixel within 4 px.
 * Returns { mask, count, touches (reaches the image edge), minX, minY, maxX, maxY }.
 */
export function fillRegion(wall, w, h, sx, sy) {
  const seed = nearestFree(wall, w, h, sx, sy, 4);
  const mask = new Uint8Array(w * h);
  const out = { mask, count: 0, touches: false, minX: w, minY: h, maxX: -1, maxY: -1 };
  if (seed < 0) return out;
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = seed;
  mask[seed] = 1;
  while (top) {
    const i = stack[--top];
    const x = i % w, y = (i - x) / w;
    out.count++;
    if (x < out.minX) out.minX = x;
    if (x > out.maxX) out.maxX = x;
    if (y < out.minY) out.minY = y;
    if (y > out.maxY) out.maxY = y;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) out.touches = true;
    if (x > 0 && !mask[i - 1] && !wall[i - 1]) { mask[i - 1] = 1; stack[top++] = i - 1; }
    if (x < w - 1 && !mask[i + 1] && !wall[i + 1]) { mask[i + 1] = 1; stack[top++] = i + 1; }
    if (y > 0 && !mask[i - w] && !wall[i - w]) { mask[i - w] = 1; stack[top++] = i - w; }
    if (y < h - 1 && !mask[i + w] && !wall[i + w]) { mask[i + w] = 1; stack[top++] = i + w; }
  }
  return out;
}

function nearestFree(wall, w, h, sx, sy, maxR) {
  for (let r = 0; r <= maxR; r++) {
    let best = -1, bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = sx + dx, y = sy + dy;
        if (x < 0 || y < 0 || x >= w || y >= h || wall[y * w + x]) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = y * w + x; }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/**
 * Turns a filled region into a simplified outline ring of pixel coordinates.
 * The region grows by one pixel into the drawn lines (so the outline runs
 * along the line centres and short line stubs inside the parcel vanish),
 * enclosed labels and buildings are filled in, and the border is traced.
 */
export function outlineOf(regionMask, wall, w, h, tol) {
  const mask = regionMask.slice();
  for (let i = 0; i < mask.length; i++) {
    if (!wall[i] || regionMask[i]) continue;
    const x = i % w, y = (i - x) / w;
    // 8 neighbours, so the line pixel at a corner is taken too
    grow: for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && regionMask[ny * w + nx]) { mask[i] = 1; break grow; }
      }
    }
  }
  fillHoles(mask, w, h);
  return simplifyRing(traceBorder(mask, w, h), tol);
}

/** Sets every pixel that is not connected to the image edge outside the mask. */
function fillHoles(mask, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let top = 0;
  const push = (i) => { if (!mask[i] && !outside[i]) { outside[i] = 1; stack[top++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (top) {
    const i = stack[--top];
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  for (let i = 0; i < mask.length; i++) if (!outside[i]) mask[i] = 1;
}

// 8 neighbours, clockwise on screen (y down), starting west
const DX = [-1, -1, 0, 1, 1, 1, 0, -1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];
const DIR = new Map(DX.map((dx, k) => [`${dx},${DY[k]}`, k]));

/** Moore-neighbour tracing of the outer border of the (single, hole-free) mask. */
export function traceBorder(mask, w, h) {
  const start = mask.indexOf(1);
  if (start < 0) return [];
  const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  const sx = start % w, sy = (start - sx) / w;
  // The first pixel in scan order has no set neighbour to its west. Walk the
  // border keeping it on the left, and stop when we are about to leave the
  // start pixel the same way as the first time (also right for one-pixel necks).
  let x = sx, y = sy, back = 0, firstMove = -1;
  const ring = [];
  for (let steps = 0; steps < 4 * w * h; steps++) {
    let k = -1;
    for (let t = 1; t <= 8; t++) {
      const d = (back + t) % 8;
      if (on(x + DX[d], y + DY[d])) { k = d; break; }
    }
    if (k < 0) return [[x, y]]; // single pixel
    if (x === sx && y === sy) {
      if (k === firstMove) break;
      if (firstMove < 0) firstMove = k;
    }
    ring.push([x, y]);
    const prev = (k + 7) % 8; // last empty neighbour checked, re-expressed from the new pixel
    const nx = x + DX[k], ny = y + DY[k];
    back = DIR.get(`${x + DX[prev] - nx},${y + DY[prev] - ny}`);
    x = nx; y = ny;
  }
  return ring;
}

/**
 * Douglas-Peucker for a closed ring; returns the kept vertices (no repeated
 * first point). `tol` is a distance in pixels, or { min, rel, max }: a share
 * of the chord length, clamped to [min, max] pixels.
 */
export function simplifyRing(ring, tol) {
  if (ring.length < 4) return ring;
  if (typeof tol === 'number') tol = { min: tol, rel: 0, max: tol };
  // split at the two points farthest apart (approximately) so both halves are open lines
  let a = 0, b = 0, best = -1;
  for (let i = 0; i < ring.length; i++) {
    const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2;
    if (d > best) { best = d; b = i; }
  }
  best = -1;
  for (let i = 0; i < ring.length; i++) {
    const d = (ring[i][0] - ring[b][0]) ** 2 + (ring[i][1] - ring[b][1]) ** 2;
    if (d > best) { best = d; a = i; }
  }
  const rot = ring.slice(a).concat(ring.slice(0, a)); // starts at a
  const bi = (b - a + ring.length) % ring.length;
  const first = douglasPeucker(rot.slice(0, bi + 1), tol);
  const second = douglasPeucker(rot.slice(bi).concat([rot[0]]), tol);
  const out = first.concat(second.slice(1, -1));
  return dropStraight(out, tol);
}

function douglasPeucker(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let idx = -1, max = tolFor(pts[i], pts[j], tol);
    for (let k = i + 1; k < j; k++) {
      const d = segDist(pts[k], pts[i], pts[j]);
      if (d > max) { max = d; idx = k; }
    }
    if (idx >= 0) { keep[idx] = 1; stack.push([i, idx], [idx, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Removes vertices that lie on the line between their neighbours (the split points). */
function dropStraight(ring, tol) {
  let out = ring;
  for (let changed = true; changed && out.length > 3;) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const p = out[(i - 1 + out.length) % out.length], q = out[(i + 1) % out.length];
      if (segDist(out[i], p, q) <= tolFor(p, q, tol)) { out = out.filter((_, k) => k !== i); changed = true; break; }
    }
  }
  return out;
}

function tolFor(a, b, { min, rel, max }) {
  return Math.min(max, Math.max(min, rel * Math.hypot(b[0] - a[0], b[1] - a[1])));
}

function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
