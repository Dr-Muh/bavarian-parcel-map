// Import / export of parcels.
//
// Export: GeoJSON FeatureCollection (WGS84) with all app metadata in properties,
//         so it doubles as a full backup.
// Import: - this app's own export
//         - any GeoJSON with Polygon / MultiPolygon features (WGS84 or UTM32 metres)
//         - KML (e.g. drawings exported from BayernAtlas, Google Earth)
//         - coordinate lists (CSV / text): "label east north", "east;north",
//           "lat,lng" ... one point per line, in boundary order. UTM32 eastings may
//           carry the zone prefix (32xxxxxx.xx). German decimal commas are accepted.

import { fromUTM, looksLikeUTM, normalizeEasting } from './geo.js';
import { uid } from './store.js';

export function toGeoJSON(parcels) {
  return {
    type: 'FeatureCollection',
    generator: 'grundstueck-atlas',
    exported: new Date().toISOString(),
    features: parcels.map((p) => {
      const ring = p.points.map((q) => [round(q.lng), round(q.lat)]);
      if (ring.length) ring.push(ring[0]);
      const { points, ...meta } = p;
      return {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: {
          ...meta,
          atlasPoints: points.map(({ lat, lng, ...rest }) => rest),
        },
      };
    }),
  };
}

function round(x) {
  return Math.round(x * 1e8) / 1e8;
}

export function download(filename, text, type = 'application/geo+json') {
  const blob = new Blob([text], { type });
  const file = new File([blob], filename, { type });
  // iOS: the share sheet is the friendliest way to save to Files / send by mail
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    return navigator.share({ files: [file], title: filename }).catch(() => {});
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** Parse file text into a list of parcel objects (not yet stored). */
export function parseFile(name, text) {
  const t = text.trim();
  if (t.startsWith('{')) return fromGeoJSON(JSON.parse(t), name);
  if (t.startsWith('<')) return fromKML(t, name);
  return fromCoordinateList(t, name);
}

// --- GeoJSON ---

function fromGeoJSON(gj, name) {
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ type: 'Feature', geometry: gj, properties: {} }];
  const out = [];
  for (const f of feats) {
    if (!f.geometry) continue;
    const props = f.properties || {};
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates]
      : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
    polys.forEach((poly, i) => {
      const points = ringToPoints(poly[0]);
      if (points.length < 3) return;
      if (Array.isArray(props.atlasPoints) && props.atlasPoints.length === points.length) {
        props.atlasPoints.forEach((meta, k) => Object.assign(points[k], meta));
      }
      out.push(makeParcel(props, points, polys.length > 1 ? `${guessName(props, name)} (${i + 1})` : null, name));
    });
  }
  return out;
}

function ringToPoints(ring) {
  const pts = ring.map(([x, y]) => toLatLng(x, y));
  // drop closing vertex
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.abs(a.lat - b.lat) < 1e-10 && Math.abs(a.lng - b.lng) < 1e-10) pts.pop();
  }
  return pts;
}

function toLatLng(x, y) {
  if (looksLikeUTM(x, y)) {
    const [lat, lng] = fromUTM(normalizeEasting(x), y);
    return { lat, lng };
  }
  return { lat: y, lng: x };
}

const NAME_KEYS = ['name', 'Name', 'NAME', 'bezeichnung'];
const FLST_KEYS = ['flurstueck', 'flstnrzae', 'flurstnr', 'flstnr', 'flurstuecksnummer', 'Flurstück', 'flstkennz', 'kennzeichen'];
const GEM_KEYS = ['gemarkung', 'Gemarkung', 'gemarkungsname', 'gmkname', 'gemarkung_name'];

function pick(props, keys) {
  for (const k of keys) if (props[k] != null && props[k] !== '') return String(props[k]);
  return '';
}

function guessName(props, fileName) {
  return pick(props, NAME_KEYS) || fileName.replace(/\.[^.]+$/, '');
}

function makeParcel(props, points, nameOverride, fileName) {
  const now = new Date().toISOString();
  const own = typeof props.id === 'string' && Array.isArray(props.atlasPoints);
  if (own) {
    const { atlasPoints, ...meta } = props;
    return { ...meta, points };
  }
  return {
    id: uid(),
    name: nameOverride || pick(props, NAME_KEYS),
    gemarkung: pick(props, GEM_KEYS),
    flurstueck: pick(props, FLST_KEYS),
    notes: `Imported from ${fileName}`,
    points,
    created: now,
    updated: now,
  };
}

// --- KML ---

function fromKML(text, name) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Could not read KML file');
  const out = [];
  doc.querySelectorAll('Placemark').forEach((pm) => {
    const pmName = pm.querySelector('name')?.textContent?.trim() || '';
    const desc = pm.querySelector('description')?.textContent?.trim() || '';
    // Polygons (outer ring) and closed LineStrings both count as parcels
    const rings = [...pm.querySelectorAll('Polygon outerBoundaryIs coordinates, LineString coordinates')];
    rings.forEach((c, i) => {
      const pts = c.textContent.trim().split(/\s+/).map((tuple) => {
        const [lng, lat] = tuple.split(',').map(Number);
        return { lat, lng };
      }).filter((p) => isFinite(p.lat) && isFinite(p.lng));
      if (pts.length > 1) {
        const a = pts[0], b = pts[pts.length - 1];
        if (a.lat === b.lat && a.lng === b.lng) pts.pop();
      }
      if (pts.length < 3) return;
      out.push(makeParcel({ name: (pmName || name.replace(/\.[^.]+$/, '')) + (rings.length > 1 ? ` (${i + 1})` : '') }, pts, null, name));
      if (desc) out[out.length - 1].notes = desc;
    });
  });
  return out;
}

// --- Coordinate lists ---

export function fromCoordinateList(text, name = 'coordinates') {
  const points = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let fields;
    if (line.includes(';')) fields = line.split(';');
    else if (line.includes('\t')) fields = line.split('\t');
    // comma as separator when decimals use dots, or ", " is used, or there is no whitespace;
    // otherwise commas are German decimal commas ("691650,37 5334754,25")
    else if (line.includes(',') && (/\.\d/.test(line) || /,\s/.test(line) || !/\s/.test(line))) fields = line.split(',');
    else fields = line.split(/\s+/);
    fields = fields.map((s) => s.trim()).filter(Boolean);
    const nums = [];
    let label = '';
    for (const fld of fields) {
      const v = Number(fld.replace(/\s/g, '').replace(',', '.'));
      if (fld !== '' && isFinite(v) && /^[-+\d.,\s]+$/.test(fld)) nums.push(v);
      else if (!label) label = fld;
    }
    // a pure-number first column followed by two coordinates is a point number
    if (nums.length >= 3 && !label) label = String(nums.shift());
    if (nums.length < 2) continue; // header line etc.
    const [x, y] = nums;
    let pt;
    if (looksLikeUTM(x, y)) {
      // accept both "east north" and "north east" (Rechtswert/Hochwert order varies)
      let e = normalizeEasting(x), nn = y;
      if (e > 1e6 && nn < 1e6) [e, nn] = [normalizeEasting(y), x];
      const [lat, lng] = fromUTM(e, nn);
      pt = { lat, lng };
    } else {
      // degrees: assume "lat lng" unless clearly swapped (Bavaria: lat 47-51, lng 8-14)
      pt = x > 40 && y < 20 ? { lat: x, lng: y } : { lat: y, lng: x };
    }
    if (label) pt.label = label;
    points.push(pt);
  }
  if (points.length < 3) throw new Error('Need at least 3 coordinates (one point per line)');
  const now = new Date().toISOString();
  return [{
    id: uid(),
    name: name.replace(/\.[^.]+$/, ''),
    gemarkung: '',
    flurstueck: '',
    notes: `Imported from ${name}`,
    points,
    created: now,
    updated: now,
  }];
}
