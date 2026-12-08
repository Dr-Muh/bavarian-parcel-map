// Parcel storage in localStorage. Data stays on the device; use Export for backups.
//
// Parcel shape:
// {
//   id, name, gemarkung, flurstueck, notes, color,
//   points: [{ lat, lng, label?, found?, note?, measured?: {lat,lng,spread,n,date} }],
//   trees?: [{ id, species, time, lat?, lng?, acc? }]   (marked for cutting)
//   created, updated
// }

const KEY = 'grundstueck-atlas.parcels.v1';
const SETTINGS_KEY = 'grundstueck-atlas.settings.v1';

const listeners = new Set();
let parcels = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    const data = raw ? JSON.parse(raw) : [];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function persist() {
  localStorage.setItem(KEY, JSON.stringify(parcels));
  listeners.forEach((fn) => fn(parcels));
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function all() {
  return parcels;
}

export function get(id) {
  return parcels.find((p) => p.id === id);
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const COLORS = ['#ff3b30', '#ff9500', '#34c759', '#00c7be', '#007aff', '#af52de', '#ff2d55', '#a2845e'];

export function create(fields) {
  const now = new Date().toISOString();
  const p = {
    id: uid(),
    name: '',
    gemarkung: '',
    flurstueck: '',
    notes: '',
    color: COLORS[parcels.length % COLORS.length],
    points: [],
    created: now,
    updated: now,
    ...fields,
  };
  parcels.push(p);
  persist();
  return p;
}

export function update(id, changes) {
  const p = get(id);
  if (!p) return null;
  Object.assign(p, changes, { updated: new Date().toISOString() });
  persist();
  return p;
}

export function remove(id) {
  parcels = parcels.filter((p) => p.id !== id);
  persist();
}

/** Replace or add parcels (import). Parcels with an existing id are overwritten. */
export function upsertMany(list) {
  for (const p of list) {
    const i = parcels.findIndex((q) => q.id === p.id);
    if (i >= 0) parcels[i] = p;
    else parcels.push(p);
  }
  persist();
}

export function displayName(p) {
  if (p.name) return p.name;
  if (p.flurstueck) return `Flst. ${p.flurstueck}${p.gemarkung ? ' · ' + p.gemarkung : ''}`;
  return 'Unnamed parcel';
}

// --- settings ---

const DEFAULT_SETTINGS = {
  basemap: 'dop',          // 'dop' (aerial) | 'webkarte' (topographic)
  parcels: true,           // show the official parcel map overlay
  declination: 4.3,        // magnetic declination in degrees east (Bavaria ~2026)
  averagingSeconds: 20,
};

let settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')) };

export function getSettings() {
  return settings;
}

export function setSettings(changes) {
  settings = { ...settings, ...changes };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Ask the browser not to evict our storage (best effort). */
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* ignore */ }
  return false;
}
