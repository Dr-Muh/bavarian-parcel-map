// Geometry helpers: UTM32 (ETRS89, EPSG:25832) <-> geographic, distances,
// bearings, areas. ETRS89 and WGS84 differ by well under a metre, far below
// phone GPS accuracy, so they are treated as the same here.

const DEG = Math.PI / 180;
const R_EARTH = 6371008.8; // mean earth radius (m)

// --- UTM (GRS80), Krüger series to n^3: sub-millimetre inside a zone ---
const a = 6378137.0;
const f = 1 / 298.257222101;
const k0 = 0.9996;
const E0 = 500000;
const n = f / (2 - f);
const A = (a / (1 + n)) * (1 + (n * n) / 4 + (n ** 4) / 64);
const alpha = [n / 2 - (2 / 3) * n * n + (5 / 16) * n ** 3, (13 / 48) * n * n - (3 / 5) * n ** 3, (61 / 240) * n ** 3];
const beta = [n / 2 - (2 / 3) * n * n + (37 / 96) * n ** 3, (1 / 48) * n * n + (1 / 15) * n ** 3, (17 / 480) * n ** 3];
const delta = [2 * n - (2 / 3) * n * n - 2 * n ** 3, (7 / 3) * n * n - (8 / 5) * n ** 3, (56 / 15) * n ** 3];
const c = (2 * Math.sqrt(n)) / (1 + n);

/** [lat, lng] in degrees -> {e, n} in metres, UTM zone 32 by default */
export function toUTM(lat, lng, zone = 32) {
  const phi = lat * DEG;
  const dl = (lng - (zone * 6 - 183)) * DEG;
  const s = Math.sin(phi);
  const t = Math.sinh(Math.atanh(s) - c * Math.atanh(c * s));
  const xi1 = Math.atan2(t, Math.cos(dl));
  const eta1 = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let xi = xi1, eta = eta1;
  for (let j = 1; j <= 3; j++) {
    xi += alpha[j - 1] * Math.sin(2 * j * xi1) * Math.cosh(2 * j * eta1);
    eta += alpha[j - 1] * Math.cos(2 * j * xi1) * Math.sinh(2 * j * eta1);
  }
  return { e: E0 + k0 * A * eta, n: k0 * A * xi };
}

/** UTM easting/northing (m) -> [lat, lng] in degrees */
export function fromUTM(e, nn, zone = 32) {
  const xi = nn / (k0 * A);
  const eta = (e - E0) / (k0 * A);
  let xi1 = xi, eta1 = eta;
  for (let j = 1; j <= 3; j++) {
    xi1 -= beta[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta1 -= beta[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += delta[j - 1] * Math.sin(2 * j * chi);
  const lng = (zone * 6 - 183) + Math.atan2(Math.sinh(eta1), Math.cos(xi1)) / DEG;
  return [phi / DEG, lng];
}

/** Accepts eastings with a leading zone number (e.g. 32 691234.5) and strips it. */
export function normalizeEasting(e) {
  if (e > 32000000 && e < 33000000) return e - 32000000;
  return e;
}

/** Heuristic: do these numbers look like UTM32 metres rather than degrees? */
export function looksLikeUTM(x, y) {
  return Math.abs(x) > 1000 && Math.abs(y) > 1000;
}

// --- distances & bearings ---
// For the short ranges this app deals with, a local tangent plane using the
// GRS80 meridian (M) and prime-vertical (N) radii at the mid-latitude is
// accurate to millimetres per 100 m; beyond 50 km we fall back to the sphere.

const e2 = f * (2 - f);

function radii(latDeg) {
  const s = Math.sin(latDeg * DEG);
  const w = Math.sqrt(1 - e2 * s * s);
  return { M: (a * (1 - e2)) / (w * w * w), N: a / w };
}

/** Local planar metres [east, north] of q relative to origin o */
function local(o, q) {
  const { M, N } = radii((o[0] + q[0]) / 2);
  return [
    (q[1] - o[1]) * DEG * N * Math.cos(((o[0] + q[0]) / 2) * DEG),
    (q[0] - o[0]) * DEG * M,
  ];
}

function haversine(p, q) {
  const dLat = (q[0] - p[0]) * DEG;
  const dLng = (q[1] - p[1]) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p[0] * DEG) * Math.cos(q[0] * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance in metres between [lat,lng] points */
export function distance(p, q) {
  const [x, y] = local(p, q);
  const d = Math.hypot(x, y);
  return d < 50000 ? d : haversine(p, q);
}

/** True bearing from p to q, degrees clockwise from north, 0..360 */
export function bearing(p, q) {
  const [x, y] = local(p, q);
  return (Math.atan2(x, y) / DEG + 360) % 360;
}

/**
 * Distance from point p to the closed polygon outline `ring` ([lat,lng] list).
 * Returns {dist, segment (index of start vertex), t (0..1 along segment), point [lat,lng]}.
 */
export function nearestOnRing(p, ring) {
  let best = { dist: Infinity, segment: -1, t: 0, point: null };
  for (let i = 0; i < ring.length; i++) {
    const a1 = local(p, ring[i]);
    const b1 = local(p, ring[(i + 1) % ring.length]);
    const dx = b1[0] - a1[0], dy = b1[1] - a1[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : -(a1[0] * dx + a1[1] * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const x = a1[0] + t * dx, y = a1[1] + t * dy;
    const d = Math.hypot(x, y);
    if (d < best.dist) {
      const pa = ring[i], pb = ring[(i + 1) % ring.length];
      best = { dist: d, segment: i, t, point: [pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1])] };
    }
  }
  return best;
}

/** Point-in-polygon (ray casting) on [lat,lng] ring */
export function insideRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0], xi = ring[i][1], yj = ring[j][0], xj = ring[j][1];
    if ((yi > p[0]) !== (yj > p[0]) && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Area in m² of a [lat,lng] ring, computed in UTM32 and corrected for grid scale */
export function area(ring) {
  if (ring.length < 3) return 0;
  const pts = ring.map(([la, ln]) => toUTM(la, ln));
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    s += p.e * q.n - q.e * p.n;
  }
  // grid scale factor at the centroid: k = k0 * (1 + x²/(2R²)) to first order
  const ce = pts.reduce((acc, p) => acc + p.e, 0) / pts.length - E0;
  const k = k0 * (1 + (ce * ce) / (2 * R_EARTH * R_EARTH));
  return Math.abs(s) / 2 / (k * k);
}

/**
 * A point well inside a [lat,lng] ring, for a label: of a grid over the
 * bounding box, the inside point farthest from the outline, refined once.
 * Unlike the centroid it stays inside L-shapes and bent strips.
 */
export function labelPoint(ring) {
  const pts = ring.map(([la, ln]) => toUTM(la, ln));
  const es = pts.map((p) => p.e), ns = pts.map((p) => p.n);
  const inside = (e, nn) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const pi = pts[i], pj = pts[j];
      if ((pi.n > nn) !== (pj.n > nn) && e < ((pj.e - pi.e) * (nn - pi.n)) / (pj.n - pi.n) + pi.e) c = !c;
    }
    return c;
  };
  const clearance = (e, nn) => {
    let d = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a1 = pts[i], b1 = pts[(i + 1) % pts.length];
      const dx = b1.e - a1.e, dy = b1.n - a1.n, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((e - a1.e) * dx + (nn - a1.n) * dy) / len2)) : 0;
      d = Math.min(d, Math.hypot(e - a1.e - t * dx, nn - a1.n - t * dy));
    }
    return d;
  };
  let best = null, bestD = -1;
  const search = (minE, minN, w, h, steps) => {
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const e = minE + ((i + 0.5) / steps) * w, nn = minN + ((j + 0.5) / steps) * h;
        if (!inside(e, nn)) continue;
        const d = clearance(e, nn);
        if (d > bestD) { bestD = d; best = [e, nn]; }
      }
    }
  };
  const minE = Math.min(...es), minN = Math.min(...ns);
  const w = Math.max(...es) - minE, h = Math.max(...ns) - minN;
  search(minE, minN, w, h, 24);
  if (!best) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  search(best[0] - w / 24, best[1] - h / 24, w / 12, h / 12, 8);
  return fromUTM(best[0], best[1]);
}

/** Perimeter in metres of a closed [lat,lng] ring */
export function perimeter(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i++) s += distance(ring[i], ring[(i + 1) % ring.length]);
  return ring.length > 1 ? s : 0;
}

/** Bounding box [[south, west], [north, east]] of [lat,lng] points, grown by `pad` metres */
export function bounds(points, pad = 0) {
  let s = 90, w = 180, nth = -90, e = -180;
  for (const [la, ln] of points) {
    s = Math.min(s, la); nth = Math.max(nth, la);
    w = Math.min(w, ln); e = Math.max(e, ln);
  }
  const dLat = pad / (R_EARTH * DEG);
  const dLng = pad / (R_EARTH * DEG * Math.cos(((s + nth) / 2) * DEG));
  return [[s - dLat, w - dLng], [nth + dLat, e + dLng]];
}

/** Average a list of {lat,lng,acc} fixes, weighting by 1/acc² */
export function averageFixes(fixes) {
  let sw = 0, la = 0, ln = 0;
  for (const f of fixes) {
    const w = 1 / Math.max(1, f.acc) ** 2;
    sw += w; la += f.lat * w; ln += f.lng * w;
  }
  if (!sw) return null;
  const mean = [la / sw, ln / sw];
  // spread: RMS distance of fixes from the mean
  const rms = Math.sqrt(fixes.reduce((acc, f) => acc + distance(mean, [f.lat, f.lng]) ** 2, 0) / fixes.length);
  return { lat: mean[0], lng: mean[1], spread: rms, n: fixes.length };
}

/** "N", "NE", ... for a bearing */
export function compassPoint(deg) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

export function fmtDist(m) {
  if (m == null || !isFinite(m)) return '–';
  if (m < 10) return m.toFixed(1) + ' m';
  if (m < 1000) return Math.round(m) + ' m';
  return (m / 1000).toFixed(2) + ' km';
}

export function fmtArea(m2) {
  if (m2 >= 10000) return (m2 / 10000).toFixed(m2 >= 100000 ? 2 : 3) + ' ha';
  return Math.round(m2).toLocaleString('de-DE') + ' m²';
}
