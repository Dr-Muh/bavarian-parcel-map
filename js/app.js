import * as store from './store.js';
import * as geo from './geo.js';
import * as io from './io.js';
import * as offline from './offline.js';
import * as sensors from './finder.js';
import * as trace from './trace.js';
import * as flurstueckCheck from './flurstueck-check.js';
import { BASEMAPS, MAX_ZOOM, basemapLayer, parcelLayer } from './layers.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ll = (p) => [p.lat, p.lng];

let settings = store.getSettings();
sensors.setDeclination(settings.declination);

// =====================================================================
// Map
// =====================================================================

const VIEW_KEY = 'grundstueck-atlas.view.v1';
const savedView = JSON.parse(localStorage.getItem(VIEW_KEY) || 'null');

const map = L.map('map', {
  zoomControl: false,
  maxZoom: MAX_ZOOM,
  center: savedView?.center || [48.95, 11.4],
  zoom: savedView?.zoom || 8,
  tap: false,
});
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');

map.on('moveend', () => {
  const c = map.getCenter();
  localStorage.setItem(VIEW_KEY, JSON.stringify({ center: [c.lat, c.lng], zoom: map.getZoom() }));
});

let baseLayer = null;
let overlayLayer = null;

function applyLayers() {
  if (baseLayer) map.removeLayer(baseLayer);
  if (overlayLayer) map.removeLayer(overlayLayer);
  baseLayer = basemapLayer(settings.basemap).addTo(map);
  overlayLayer = settings.parcels ? parcelLayer(settings.basemap).addTo(map) : null;
  $('btn-basemap').textContent = settings.basemap === 'dop' ? '🗺' : '🛰';
  $('btn-basemap').title = settings.basemap === 'dop' ? 'Switch to map' : 'Switch to aerial';
  $('btn-overlay').classList.toggle('on', settings.parcels);
}

$('btn-basemap').onclick = () => {
  settings = store.setSettings({ basemap: settings.basemap === 'dop' ? 'webkarte' : 'dop' }) || store.getSettings();
  applyLayers();
};
$('btn-overlay').onclick = () => {
  settings = store.setSettings({ parcels: !settings.parcels }) || store.getSettings();
  applyLayers();
};
applyLayers();

// =====================================================================
// Toast
// =====================================================================

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// =====================================================================
// GPS position on the map
// =====================================================================

let meMarker = null;
let meCircle = null;
let follow = false;

function gpsError(err) {
  if (err.code === 1) toast('Location access denied. On iPhone: Settings › Privacy › Location Services › Safari Websites.', 6000);
  else toast('GPS: ' + (err.message || 'no position'), 4000);
}

function ensureGPS() {
  sensors.startGPS(gpsError);
}

sensors.onFix((f) => {
  const pos = [f.lat, f.lng];
  if (!meMarker) {
    meCircle = L.circle(pos, { radius: f.acc, color: '#007aff', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
    meMarker = L.marker(pos, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [0, 0] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  } else {
    meMarker.setLatLng(pos);
    meCircle.setLatLng(pos).setRadius(f.acc);
  }
  if (follow) map.panTo(pos, { animate: true });
});

function setFollow(on) {
  follow = on;
  $('btn-locate').classList.toggle('follow', on);
}

$('btn-locate').onclick = () => {
  ensureGPS();
  if (follow) { setFollow(false); return; }
  setFollow(true);
  const f = sensors.lastFix;
  if (f) map.setView([f.lat, f.lng], Math.max(map.getZoom(), 17));
  else toast('Waiting for GPS…');
};
map.on('dragstart', () => setFollow(false));

// start GPS right away if permission was given before
navigator.permissions?.query({ name: 'geolocation' }).then((r) => { if (r.state === 'granted') ensureGPS(); }).catch(() => {});

// =====================================================================
// Parcels on the map
// =====================================================================

const parcelGroup = L.layerGroup().addTo(map);
let mode = 'normal'; // normal | draw | edit | find
let focusId = null;  // parcel shown in detail / finder: always labelled
let draw = null;     // new parcel being drawn: { points: [{lat,lng}] }
let edit = null;     // shape being edited: { id, points: [...], sel: index|null }
const finder = { id: null, idx: 0, mode: 'corner', heading: null, averaging: null };

function renderParcels() {
  parcelGroup.clearLayers();
  const z = map.getZoom();
  for (const p of store.all()) {
    if (mode === 'edit' && p.id === edit?.id) continue; // the editor draws it
    if (p.points.length < 2) continue;
    const latlngs = p.points.map(ll);
    const poly = L.polygon(latlngs, {
      color: p.color || '#ff3b30',
      weight: p.id === focusId ? 4 : 3,
      fillOpacity: p.id === focusId ? 0.12 : 0.06,
      interactive: mode === 'normal',
    }).addTo(parcelGroup);
    if (mode === 'normal') poly.on('click', () => openParcel(p.id));

    if (p.flurstueck && z >= 15 && p.points.length > 2) {
      L.marker(labelPointOf(p), {
        icon: L.divIcon({ className: '', html: `<span class="flst-lbl" style="--c:${esc(p.color || '#ff3b30')}">${esc(p.flurstueck)}</span>`, iconSize: [0, 0] }),
        interactive: false,
      }).addTo(parcelGroup);
    }

    if (z >= 16 || p.id === focusId) {
      for (const t of p.trees || []) {
        if (t.lat == null) continue;
        L.circleMarker([t.lat, t.lng], { radius: 4, color: '#fff', weight: 1.5, fillColor: '#ff9500', fillOpacity: 1, interactive: false }).addTo(parcelGroup);
      }
    }

    const labelled = z >= 17 || (p.id === focusId && z >= 15);
    p.points.forEach((pt, i) => {
      if (pt.measured) {
        L.circleMarker([pt.measured.lat, pt.measured.lng], { radius: 5, color: '#fff', weight: 2, fillColor: '#2e9e4f', fillOpacity: 1, interactive: false }).addTo(parcelGroup);
      }
      if (labelled) {
        const isTarget = mode === 'find' && finder.id === p.id && finder.idx === i && finder.mode === 'corner';
        const cls = isTarget ? 'target' : pt.found ? 'found' : '';
        L.marker(ll(pt), {
          icon: L.divIcon({ className: '', html: `<span class="corner-lbl ${cls}">${esc(cornerLabel(pt, i))}</span>`, iconSize: [0, 0] }),
          interactive: false,
        }).addTo(parcelGroup);
      }
    });
  }
}

// label positions, recomputed only when a parcel changes
const labelCache = new Map();
function labelPointOf(p) {
  const key = p.points.map((q) => `${q.lat},${q.lng}`).join(';');
  const hit = labelCache.get(p.id);
  if (hit?.key === key) return hit.pt;
  const pt = geo.labelPoint(p.points.map(ll));
  labelCache.set(p.id, { key, pt });
  return pt;
}

function cornerLabel(pt, i) {
  return pt.label || String(i + 1);
}

store.onChange(renderParcels);
map.on('zoomend', renderParcels);
renderParcels();

function parcelStats(p) {
  const ring = p.points.map(ll);
  return {
    area: geo.area(ring),
    perimeter: geo.perimeter(ring),
    found: p.points.filter((q) => q.found).length,
    total: p.points.length,
  };
}

// top/bottom: screen space covered by panels (finder on top, sheet at the bottom)
function fitParcel(p, { top = 30, bottom = Math.min(window.innerHeight * 0.55, 420) } = {}) {
  if (!p.points.length) return;
  map.fitBounds(L.latLngBounds(p.points.map(ll)), {
    paddingTopLeft: [30, top],
    paddingBottomRight: [30, bottom],
    maxZoom: 19,
    animate: false,
  });
}

const FINDER_PAD = 270; // height of the finder panel

// =====================================================================
// Bottom sheet
// =====================================================================

function openSheet(title, html, { tall = false, keepProbe = false } = {}) {
  if (!keepProbe) clearProbe();
  $('sheet-title').textContent = title;
  $('sheet-body').innerHTML = html;
  $('sheet-body').scrollTop = 0;
  $('sheet').classList.toggle('tall', tall);
  $('sheet').classList.remove('mini');
  $('sheet').hidden = false;
  return $('sheet-body');
}

function closeSheet() {
  $('sheet').hidden = true;
  clearProbe();
  if (mode === 'normal' && focusId) {
    focusId = null;
    renderParcels();
  }
}

$('sheet-close').onclick = closeSheet;
// mini: only the title and the main buttons, so the map above stays visible
function setSheetMini(on) {
  $('sheet').classList.toggle('mini', on);
  if (on) { $('sheet').classList.remove('tall'); $('sheet-body').scrollTop = 0; }
}
// Sheet sizes, smallest first. Dragging the grip or the title moves between them.
const SHEET_SIZES = ['closed', 'mini', 'normal', 'tall'];
function sheetSize() {
  const c = $('sheet').classList;
  return $('sheet').hidden ? 'closed' : c.contains('mini') ? 'mini' : c.contains('tall') ? 'tall' : 'normal';
}
function setSheetSize(size) {
  if (size === 'closed') return closeSheet();
  setSheetMini(size === 'mini');
  $('sheet').classList.toggle('tall', size === 'tall');
}

let sheetJustDragged = false;
$('sheet-grip').onclick = () => {
  if (sheetJustDragged) return;
  setSheetSize(sheetSize() === 'normal' ? 'tall' : 'normal');
};
$('sheet-title').onclick = () => { if (!sheetJustDragged && sheetSize() === 'mini') setSheetSize('normal'); };

{
  const sheet = $('sheet');
  let drag = null; // { y, h, id, moved }
  const handles = [$('sheet-grip'), sheet.querySelector('.sheet-head')];
  const onDown = (e) => {
    if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, id: e.pointerId, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dy) < 6) return;
    drag.moved = true;
    const max = document.body.clientHeight - $('bottombar').offsetHeight - 20;
    const h = Math.max(40, Math.min(max, drag.h - dy));
    sheet.style.maxHeight = sheet.style.height = `${h}px`;
  };
  const onUp = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, y } = drag;
    drag = null;
    if (!moved) return; // a tap: the click handlers decide
    const dy = e.clientY - y;
    sheet.style.maxHeight = sheet.style.height = '';
    // one size per ~150 px dragged, at least one
    const steps = Math.sign(-dy) * Math.max(1, Math.round(Math.abs(dy) / 150));
    const i = SHEET_SIZES.indexOf(sheetSize());
    setSheetSize(SHEET_SIZES[Math.max(0, Math.min(SHEET_SIZES.length - 1, i + steps))]);
    sheetJustDragged = true;
    setTimeout(() => { sheetJustDragged = false; }, 50);
  };
  for (const h of handles) {
    h.addEventListener('pointerdown', onDown);
    h.addEventListener('pointermove', onMove);
    h.addEventListener('pointerup', onUp);
    h.addEventListener('pointercancel', onUp);
  }
}

// =====================================================================
// Parcel list
// =====================================================================

$('nav-parcels').onclick = () => { if (mode === 'normal') showList(); };

function showList() {
  const parcels = store.all();
  const html = parcels.length
    ? `<ul class="list">${parcels.map((p) => {
      const s = parcelStats(p);
      return `<li data-id="${p.id}">
          <span class="swatch" style="background:${esc(p.color)}"></span>
          <div class="grow">
            <div class="title">${esc(store.displayName(p))}</div>
            <div class="meta">${geo.fmtArea(s.area)}${p.gemarkung ? ' · ' + esc(p.gemarkung) : ''}${p.trees?.length ? ` · 🌲 ${p.trees.length}` : ''}</div>
          </div>
          <span class="badge ${s.found === s.total && s.total ? 'ok' : ''}">${s.found}/${s.total} found</span>
          <span class="chev">›</span>
        </li>`;
    }).join('')}</ul>`
    : `<div class="empty">No parcels yet.<br><b>Long-press</b> a parcel on the map to add its outline,
       tap <b>＋ New</b> to search a Flurstück number or trace the corners yourself, or import coordinates under <b>⋯ More</b>.</div>`;
  const body = openSheet(`Parcels (${parcels.length})`, html);
  body.querySelectorAll('li[data-id]').forEach((li) => { li.onclick = () => openParcel(li.dataset.id, true); });
  if (parcels.length) {
    const all = parcels.flatMap((p) => p.points.map(ll));
    if (all.length) map.fitBounds(L.latLngBounds(all), { paddingBottomRight: [30, window.innerHeight * 0.5], paddingTopLeft: [30, 30], maxZoom: 18, animate: false });
  }
}

// =====================================================================
// Parcel detail
// =====================================================================

function openParcel(id, fit = false) {
  const p = store.get(id);
  if (!p) return;
  focusId = id;
  renderParcels();
  if (fit) fitParcel(p);
  const s = parcelStats(p);
  const corners = p.points.map((pt, i) => {
    const u = geo.toUTM(pt.lat, pt.lng);
    const off = pt.measured ? geo.distance(ll(pt), [pt.measured.lat, pt.measured.lng]) : null;
    return `<li data-i="${i}">
        <span class="badge ${pt.found ? 'ok' : ''}">${esc(cornerLabel(pt, i))}</span>
        <div class="grow">
          <div class="meta">E ${u.e.toFixed(1)} · N ${u.n.toFixed(1)}</div>
          ${pt.found ? `<div class="meta">✓ found${off != null ? ` · measured ${geo.fmtDist(off)} from map point (±${geo.fmtDist(pt.measured.spread)})` : ''}</div>` : ''}
          ${pt.note ? `<div class="meta">${esc(pt.note)}</div>` : ''}
        </div>
        <span class="chev">➤</span>
      </li>`;
  }).join('');

  const body = openSheet(store.displayName(p), `
    <div class="stats">
      <div class="stat"><b>${geo.fmtArea(s.area)}</b><small>area (approx.)</small></div>
      <div class="stat"><b>${geo.fmtDist(s.perimeter)}</b><small>perimeter</small></div>
      <div class="stat"><b>${s.found}/${s.total}</b><small>corners found</small></div>
    </div>
    <div class="btn-row">
      <button class="btn primary" id="d-find">➤ Find corners</button>
      <button class="btn" id="d-walk">Walk boundary</button>
    </div>
    <div class="row2">
      <label class="field">Name<input id="d-name" value="${esc(p.name)}" placeholder="e.g. Hinterer Wald"></label>
      <label class="field">Colour<input id="d-color" type="color" value="${esc(p.color || '#ff3b30')}"></label>
    </div>
    <div class="row2">
      <label class="field">Gemarkung<input id="d-gem" value="${esc(p.gemarkung)}"></label>
      <label class="field">Flurstück-Nr.<input id="d-flst" value="${esc(p.flurstueck)}" inputmode="text"></label>
    </div>
    <div class="btn-row"><a class="btn" id="d-atlas" target="_blank" rel="noopener">Check in BayernAtlas ↗</a></div>
    <p class="small" id="d-atlas-hint"></p>
    <label class="field">Notes<textarea id="d-notes">${esc(p.notes)}</textarea></label>
    <h3>Trees marked for cutting</h3>
    <p class="small">${esc(treeSummary(p))}</p>
    <div class="btn-row"><button class="btn" id="d-trees">🌲 Count trees</button></div>
    <h3>Corners</h3>
    <p class="small">Tap a corner to navigate to it. Coordinates are UTM32 (ETRS89), the system used by the Bavarian cadastre.</p>
    <ul class="list" id="d-corners">${corners}</ul>
    <div class="btn-row">
      <button class="btn" id="d-edit">Edit shape</button>
      <button class="btn" id="d-offline">Save map offline</button>
      <button class="btn" id="d-export">Export</button>
      <button class="btn danger" id="d-delete">Delete</button>
    </div>
  `);

  const save = () => store.update(id, {
    name: $('d-name').value.trim(),
    gemarkung: $('d-gem').value.trim(),
    flurstueck: $('d-flst').value.trim(),
    notes: $('d-notes').value,
    color: $('d-color').value,
  });
  ['d-name', 'd-gem', 'd-flst', 'd-notes', 'd-color'].forEach((k) => {
    body.querySelector('#' + k).onchange = async () => {
      if (k === 'd-gem' || k === 'd-flst') {
        const current = store.get(id);
        const gemarkung = $('d-gem').value.trim();
        const flurstueck = $('d-flst').value.trim();
        if (flurstueck && (gemarkung !== current.gemarkung || flurstueck !== current.flurstueck)) {
          const result = await checkFlurstueck({
            gemarkung,
            flurstueck,
            points: current.points.map(ll),
          });
          if ($('d-gem').value.trim() !== gemarkung || $('d-flst').value.trim() !== flurstueck) {
            toast('The parcel details changed during the lookup. Leave the field to check again.');
            return;
          }
          if (!result.ok) {
            $('d-gem').value = current.gemarkung;
            $('d-flst').value = current.flurstueck;
            save();
            toast('Flurstück change cancelled; the previous number was kept');
            return;
          }
          if (result.verified) toast('BayernAtlas location matches this parcel outline');
          else toast('Flurstück number saved without verification');
        }
      }
      save();
      $('sheet-title').textContent = store.displayName(store.get(id));
      updateAtlasLink();
    };
  });
  // BayernAtlas opens with a marker in this parcel and searches for "Gemarkung number":
  // if the Flurstück it finds is the one with the marker, the number is right.
  const updateAtlasLink = () => {
    const q = store.get(id);
    const at = q.points.length > 2 ? labelPointOf(q) : null;
    $('d-atlas').href = bayernAtlasUrl({ at, query: q.flurstueck ? `${q.gemarkung} ${q.flurstueck}`.trim() : '' });
    $('d-atlas-hint').textContent = q.flurstueck
      ? 'Opens BayernAtlas with a marker in this parcel and searches for the Gemarkung and Flurstück number. If the Flurstück it finds is the one with the marker, the number is right.'
      : 'Opens BayernAtlas with a marker in this parcel. Click the parcel there to see its Flurstück number.';
  };
  updateAtlasLink();

  $('d-find').onclick = () => startFinder(id, firstUnfound(p), 'corner');
  $('d-walk').onclick = () => startFinder(id, 0, 'line');
  body.querySelectorAll('#d-corners li').forEach((li) => { li.onclick = () => startFinder(id, Number(li.dataset.i), 'corner'); });
  $('d-trees').onclick = () => showTrees(id);
  $('d-edit').onclick = () => startEdit(id);
  $('d-offline').onclick = () => saveOffline([store.get(id)]);
  $('d-export').onclick = () => io.download(`${slug(store.displayName(p))}.geojson`, JSON.stringify(io.toGeoJSON([store.get(id)]), null, 1));
  $('d-delete').onclick = () => {
    if (confirm(`Delete “${store.displayName(p)}”? This cannot be undone (unless you exported a backup).`)) {
      store.remove(id);
      closeSheet();
      toast('Parcel deleted');
    }
  };
}

function firstUnfound(p) {
  const i = p.points.findIndex((q) => !q.found);
  return i < 0 ? 0 : i;
}

function slug(s) {
  return s.normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'parcel';
}

// =====================================================================
// Trees marked for cutting: a tally per species, with the GPS position of each tree
// parcel.trees: [{ id, species, time, lat?, lng?, acc? }]
// =====================================================================

const DEFAULT_SPECIES = ['Fichte', 'Kiefer', 'Tanne', 'Lärche', 'Buche', 'Eiche', 'Sonstige'];
const treeSpecies = () => (settings.treeSpecies?.length ? settings.treeSpecies : DEFAULT_SPECIES);
const treeGPS = () => settings.treeGPS !== false;

function treeCounts(trees = []) {
  const counts = {};
  for (const t of trees) counts[t.species] = (counts[t.species] || 0) + 1;
  return counts;
}

function treeSummary(p) {
  const trees = p.trees || [];
  if (!trees.length) return 'None counted yet.';
  const parts = Object.entries(treeCounts(trees)).map(([sp, n]) => `${sp} ${n}`);
  return `${trees.length} tree${trees.length === 1 ? '' : 's'}: ${parts.join(' · ')}`;
}

function showTrees(id) {
  const p = store.get(id);
  if (!p) return;
  focusId = id;
  renderParcels();
  if (treeGPS()) ensureGPS();
  const body = openSheet(`Trees · ${store.displayName(p)}`, `
    <div class="stats">
      <div class="stat"><b id="t-total">0</b><small>trees marked</small></div>
      <div class="stat"><b id="t-pos">0</b><small>with position</small></div>
    </div>
    <ul class="list" id="t-list"></ul>
    <label class="check"><input type="checkbox" id="t-gps"${treeGPS() ? ' checked' : ''}> Save the GPS position with each tree</label>
    <p class="small" id="t-gps-state"></p>
    <div class="btn-row">
      <button class="btn primary" id="t-done">Done</button>
      <button class="btn" id="t-undo">Undo last</button>
      <button class="btn" id="t-species">Edit species…</button>
      <button class="btn" id="t-csv">Export CSV</button>
      <button class="btn danger" id="t-clear">Clear all</button>
    </div>
    <p class="small">Tap ＋ each time you mark a tree; − removes the last tree of that species. Trees with a position show as orange dots on the map. The count is saved with the parcel and included in exports.</p>
  `);
  const list = body.querySelector('#t-list');
  const trees = () => store.get(id)?.trees || [];
  const setTrees = (next) => { store.update(id, { trees: next }); render(); };

  const render = () => {
    const all = trees();
    const counts = treeCounts(all);
    const species = [...new Set([...treeSpecies(), ...Object.keys(counts)])];
    list.innerHTML = species.map((sp) => `<li>
        <div class="grow title">${esc(sp)}</div>
        <button class="tally-btn" data-minus="${esc(sp)}" aria-label="One ${esc(sp)} less"${counts[sp] ? '' : ' disabled'}>−</button>
        <b class="tally-n">${counts[sp] || 0}</b>
        <button class="tally-btn plus" data-plus="${esc(sp)}" aria-label="One ${esc(sp)} more">＋</button>
      </li>`).join('');
    body.querySelector('#t-total').textContent = all.length;
    body.querySelector('#t-pos').textContent = all.filter((t) => t.lat != null).length;
    body.querySelector('#t-undo').disabled = !all.length;
  };

  const gpsState = () => {
    const el = body.querySelector('#t-gps-state');
    if (!el) return false;
    const f = sensors.lastFix;
    el.textContent = !treeGPS() ? 'Trees are counted without a position.'
      : f && Date.now() - f.time < 15000 ? `GPS ±${Math.round(f.acc)} m` : 'Waiting for GPS… trees are saved without a position until it arrives.';
    return true;
  };
  const offTreeFix = sensors.onFix(() => { if (!gpsState()) offTreeFix(); });
  gpsState();

  list.onclick = (e) => {
    const plus = e.target.closest('[data-plus]');
    const minus = e.target.closest('[data-minus]');
    if (plus) {
      const f = sensors.lastFix;
      const fresh = treeGPS() && f && Date.now() - f.time < 15000;
      const tree = { id: store.uid(), species: plus.dataset.plus, time: new Date().toISOString() };
      if (fresh) Object.assign(tree, { lat: f.lat, lng: f.lng, acc: Math.round(f.acc) });
      setTrees([...trees(), tree]);
      navigator.vibrate?.(25);
      if (treeGPS() && !fresh) toast('Counted without position (no GPS yet)', 1500);
    } else if (minus) {
      const all = trees();
      let i = all.length - 1;
      while (i >= 0 && all[i].species !== minus.dataset.minus) i--;
      if (i >= 0) setTrees(all.filter((_, j) => j !== i));
    }
  };
  body.querySelector('#t-gps').onchange = (e) => {
    store.setSettings({ treeGPS: e.target.checked });
    settings = store.getSettings();
    if (treeGPS()) ensureGPS();
    gpsState();
  };
  body.querySelector('#t-undo').onclick = () => {
    const all = trees();
    if (all.length) { setTrees(all.slice(0, -1)); toast(`Removed: ${all[all.length - 1].species}`); }
  };
  body.querySelector('#t-species').onclick = () => {
    const text = prompt('Tree species, separated by commas:', treeSpecies().join(', '));
    if (text == null) return;
    const names = [...new Set(text.split(',').map((x) => x.trim()).filter(Boolean))];
    store.setSettings({ treeSpecies: names.length ? names : null });
    settings = store.getSettings();
    render();
  };
  body.querySelector('#t-csv').onclick = () => {
    const all = trees();
    if (!all.length) return toast('No trees counted yet');
    const rows = [['species', 'time', 'lat', 'lng', 'gps_accuracy_m', 'utm32_e', 'utm32_n']];
    for (const t of all) {
      const u = t.lat != null ? geo.toUTM(t.lat, t.lng) : null;
      rows.push([t.species, t.time, t.lat ?? '', t.lng ?? '', t.acc ?? '', u ? u.e.toFixed(1) : '', u ? u.n.toFixed(1) : '']);
    }
    const csv = '\ufeff' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    io.download(`${slug(store.displayName(store.get(id)))}-trees.csv`, csv, 'text/csv');
  };
  body.querySelector('#t-clear').onclick = () => {
    if (!trees().length) return;
    if (confirm(`Delete all ${trees().length} counted trees of this parcel? Export the CSV first if you need it.`)) setTrees([]);
  };
  body.querySelector('#t-done').onclick = () => openParcel(id);
  render();
}

// =====================================================================
// Drawing a new parcel / editing the shape
// =====================================================================

const editGroup = L.layerGroup().addTo(map);

$('nav-new').onclick = () => { if (mode === 'normal') showAddParcel(); };

function setMode(m) {
  mode = m;
  const busy = m !== 'normal';
  $('bottombar').style.pointerEvents = busy ? 'none' : '';
  $('bottombar').style.opacity = busy ? '0.5' : '';
  $('crosshair').hidden = !(m === 'draw' || m === 'edit');
  renderParcels();
}

function toolbar(hint, buttons) {
  $('draw-hint').innerHTML = hint;
  const box = $('draw-actions');
  box.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
    el.textContent = b.label;
    el.disabled = !!b.disabled;
    el.onclick = b.onClick;
    box.appendChild(el);
  }
  $('drawbar').hidden = false;
}

function crosshairLatLng() {
  const r = $('crosshair').getBoundingClientRect();
  const m = $('map').getBoundingClientRect();
  return map.containerPointToLatLng([r.left + r.width / 2 - m.left, r.top + r.height / 2 - m.top]);
}

function vertexIcon(sel) {
  return L.divIcon({ className: '', html: `<div class="vtx${sel ? ' sel' : ''}"></div>`, iconSize: [0, 0] });
}

// ---- new parcel ----

// meta: fields for the new parcel known in advance (gemarkung, flurstueck)
function startDraw(meta = {}) {
  closeSheet();
  draw = { points: [], meta };
  setMode('draw');
  if (map.getZoom() < 16) toast('Zoom in to your parcel first — the parcel lines appear from about zoom 15.', 4500);
  renderDraw();
}

function renderDraw() {
  editGroup.clearLayers();
  const pts = draw.points.map(ll);
  if (pts.length > 1) L.polygon(pts, { color: '#ff2d55', weight: 3, dashArray: '6 6', fillOpacity: 0.08, interactive: false }).addTo(editGroup);
  pts.forEach((p) => L.marker(p, { icon: vertexIcon(false), interactive: false }).addTo(editGroup));
  toolbar(
    `<b>${draw.points.length} corner${draw.points.length === 1 ? '' : 's'}.</b> Move the map so the red cross sits on a corner, then tap “＋ Corner” (or tap the map). Go around the parcel in order.`,
    [
      { label: '＋ Corner', primary: true, onClick: () => addDrawPoint(crosshairLatLng()) },
      { label: '＋ GPS', onClick: addDrawGPS },
      { label: 'Undo', disabled: !draw.points.length, onClick: () => { draw.points.pop(); renderDraw(); } },
      { label: 'Done', disabled: draw.points.length < 3, onClick: finishDraw },
      { label: 'Cancel', danger: true, onClick: cancelDraw },
    ],
  );
}

function addDrawPoint(latlng) {
  draw.points.push({ lat: latlng.lat, lng: latlng.lng });
  renderDraw();
}

function addDrawGPS() {
  ensureGPS();
  const f = sensors.lastFix;
  if (!f) return toast('No GPS position yet');
  if (Date.now() - f.time > 10000) return toast('GPS position is stale, wait a moment');
  addDrawPoint({ lat: f.lat, lng: f.lng });
  toast(`Corner added from GPS (±${Math.round(f.acc)} m)`);
}

function finishDraw() {
  const p = store.create({ ...draw.meta, points: draw.points });
  cancelDraw();
  openParcel(p.id);
  toast(p.flurstueck ? 'Parcel saved' : 'Parcel saved — add a name and the Flurstück number');
}

function cancelDraw() {
  draw = null;
  editGroup.clearLayers();
  $('drawbar').hidden = true;
  setMode('normal');
}

map.on('click', (e) => {
  if (mode === 'draw') addDrawPoint(e.latlng);
});

// ---- edit existing shape ----

function startEdit(id) {
  const p = store.get(id);
  closeSheet();
  focusId = id;
  edit = { id, points: p.points.map((q) => ({ ...q })), sel: null };
  setMode('edit');
  fitParcel(p, { bottom: 170 });
  renderEdit();
}

function renderEdit() {
  editGroup.clearLayers();
  const pts = edit.points.map(ll);
  L.polygon(pts, { color: '#ff2d55', weight: 3, fillOpacity: 0.08, interactive: false }).addTo(editGroup);
  // midpoints: tap to insert a corner
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const mid = L.marker([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], { icon: L.divIcon({ className: '', html: '<div class="mid"></div>', iconSize: [0, 0] }) }).addTo(editGroup);
    mid.on('click', () => {
      edit.points.splice(i + 1, 0, { lat: (p[0] + q[0]) / 2, lng: (p[1] + q[1]) / 2 });
      edit.sel = i + 1;
      renderEdit();
    });
  });
  pts.forEach((p, i) => {
    const m = L.marker(p, { icon: vertexIcon(edit.sel === i), draggable: true, zIndexOffset: 500 }).addTo(editGroup);
    m.on('click', () => { edit.sel = edit.sel === i ? null : i; renderEdit(); });
    m.on('dragend', () => {
      const pos = m.getLatLng();
      Object.assign(edit.points[i], { lat: pos.lat, lng: pos.lng });
      edit.sel = i;
      renderEdit();
    });
  });
  const sel = edit.sel;
  toolbar(
    sel == null
      ? 'Drag a corner to move it, tap a dashed dot to add a corner between two others, or tap a corner to select it.'
      : `Corner <b>${esc(cornerLabel(edit.points[sel], sel))}</b> selected. Drag it, move it to the red cross, or delete it.`,
    [
      { label: 'Move to ✛', disabled: sel == null, onClick: () => { const c = crosshairLatLng(); Object.assign(edit.points[sel], { lat: c.lat, lng: c.lng }); renderEdit(); } },
      { label: 'Delete', danger: true, disabled: sel == null || edit.points.length <= 3, onClick: () => { edit.points.splice(sel, 1); edit.sel = null; renderEdit(); } },
      { label: 'Save', primary: true, onClick: finishEdit },
      { label: 'Cancel', onClick: cancelEdit },
    ],
  );
}

function finishEdit() {
  const id = edit.id;
  store.update(id, { points: edit.points });
  cancelEdit(); // re-opens the parcel
}

function cancelEdit() {
  const id = edit?.id;
  edit = null;
  editGroup.clearLayers();
  $('drawbar').hidden = true;
  setMode('normal');
  if (id) openParcel(id);
}

// =====================================================================
// Finder: navigate to corners / along the boundary
// =====================================================================

const guideLine = L.polyline([], { color: '#ffcc00', weight: 3, dashArray: '8 8', interactive: false });
let offFix = null, offHeading = null;

function startFinder(id, idx, fmode) {
  // compass permission must be requested inside the tap handler (iOS)
  sensors.startCompass().then(() => updateFinder());
  ensureGPS();
  sensors.setKeepAwake(true);
  closeSheet();
  Object.assign(finder, { id, idx, mode: fmode, heading: null });
  focusId = id;
  setMode('find');
  $('finder').hidden = false;
  $('fabs').style.top = 'calc(var(--top) + 240px)';
  guideLine.addTo(map);
  offFix = sensors.onFix(() => updateFinder());
  offHeading = sensors.onHeading((h) => { finder.heading = h; updateArrow(); });
  const p = store.get(id);
  const f = sensors.lastFix;
  setFollow(false); // show the overview first; ◎ starts following
  if (f && fmode === 'corner') {
    const target = p.points[idx];
    map.fitBounds(L.latLngBounds([[f.lat, f.lng], ll(target)]), { paddingTopLeft: [40, FINDER_PAD], paddingBottomRight: [40, 40], maxZoom: 19, animate: false });
  } else {
    fitParcel(p, { top: FINDER_PAD, bottom: 30 });
  }
  renderParcels();
  updateFinder();
}

function stopFinder() {
  finder.averaging?.cancel();
  finder.averaging = null;
  offFix?.(); offHeading?.();
  sensors.setKeepAwake(false);
  map.removeLayer(guideLine);
  $('finder').hidden = true;
  $('fabs').style.top = '';
  const id = finder.id;
  finder.id = null;
  setMode('normal');
  openParcel(id);
}

$('f-close').onclick = stopFinder;
$('f-prev').onclick = () => stepCorner(-1);
$('f-next').onclick = () => stepCorner(1);
$('f-mode').onclick = () => {
  finder.mode = finder.mode === 'corner' ? 'line' : 'corner';
  renderParcels();
  updateFinder();
};
$('f-found').onclick = markFound;

function stepCorner(d) {
  const p = store.get(finder.id);
  if (finder.averaging) return;
  if (finder.mode === 'line') { finder.mode = 'corner'; }
  finder.idx = (finder.idx + d + p.points.length) % p.points.length;
  renderParcels();
  updateFinder();
}

let lastBearing = null;

function updateFinder() {
  const p = store.get(finder.id);
  if (!p || mode !== 'find') return;
  const f = sensors.lastFix;
  const pt = p.points[finder.idx];
  const isCorner = finder.mode === 'corner';

  $('f-title').textContent = isCorner
    ? `${store.displayName(p)} · corner ${cornerLabel(pt, finder.idx)} (${finder.idx + 1}/${p.points.length})${pt.found ? ' ✓' : ''}`
    : `${store.displayName(p)} · boundary`;
  $('f-prev').disabled = $('f-next').disabled = !!finder.averaging;
  $('f-found').hidden = !isCorner;
  if (!finder.averaging) $('f-found').textContent = pt.found ? 'Found ✓ · measure again' : 'Mark found here';

  if (!f) {
    $('f-dist').textContent = '–';
    $('f-sub').textContent = 'waiting for GPS…';
    $('f-acc').textContent = '';
    guideLine.setLatLngs([]);
    lastBearing = null;
    updateArrow();
    return;
  }

  const me = [f.lat, f.lng];
  let target, dist, sub;
  if (isCorner) {
    target = ll(pt);
    dist = geo.distance(me, target);
    sub = null;
  } else {
    const ring = p.points.map(ll);
    const near = geo.nearestOnRing(me, ring);
    target = near.point;
    dist = near.dist;
    const inside = geo.insideRing(me, ring);
    const a = cornerLabel(p.points[near.segment], near.segment);
    const bi = (near.segment + 1) % p.points.length;
    const b = cornerLabel(p.points[bi], bi);
    sub = `${inside ? 'inside' : 'outside'} the parcel · line ${a}–${b}`;
  }
  const brg = geo.bearing(me, target);
  lastBearing = brg;
  const near = dist <= Math.max(3, f.acc);
  $('f-dist').textContent = geo.fmtDist(dist);
  $('f-sub').textContent = sub ?? (near ? 'within GPS accuracy — search here' : `${geo.compassPoint(brg)} · ${Math.round(brg)}°`);
  const acc = $('f-acc');
  acc.textContent = `GPS ±${Math.round(f.acc)} m` + (sensors.compassState === 'ok' ? '' : ' · no compass, arrow is relative to north');
  acc.classList.toggle('bad', f.acc > 10);
  $('f-arrow').classList.toggle('near', near);
  guideLine.setLatLngs([me, target]);

  $('f-hint').textContent = f.acc > 15
    ? 'Weak GPS under the trees. Stand still for a few seconds, or step into a clearing.'
    : near && isCorner && !pt.found
      ? 'Look for the stone (often buried, sometimes with an iron marker below). Then tap “Mark found” while standing on it.'
      : '';
  if (follow) map.panTo(me);
  updateArrow();
}

function updateArrow() {
  const arrow = $('f-arrow');
  const north = $('f-north');
  if (lastBearing == null) {
    arrow.style.opacity = 0.3;
    return;
  }
  arrow.style.opacity = 1;
  // device heading from compass, else direction of travel while walking, else "north up"
  let heading = finder.heading;
  const f = sensors.lastFix;
  if (heading == null && f && f.speed > 0.7 && f.heading != null && !isNaN(f.heading)) heading = f.heading;
  const h = heading ?? 0;
  arrow.style.transform = `rotate(${lastBearing - h}deg)`;
  north.style.transform = `rotate(${-h}deg) translateY(-50px) rotate(${h}deg)`;
}

async function markFound() {
  const p = store.get(finder.id);
  const idx = finder.idx;
  const btn = $('f-found');
  if (finder.averaging) { finder.averaging.stop(); return; }
  const f = sensors.lastFix;
  if (!f) return toast('No GPS position yet');
  const away = geo.distance([f.lat, f.lng], ll(p.points[idx]));
  if (away > Math.max(25, 2 * f.acc) &&
      !confirm(`You are ${geo.fmtDist(away)} from this corner on the map. Save your current position as the found stone anyway?`)) return;
  const secs = settings.averagingSeconds;
  finder.averaging = sensors.averagePosition(secs, ({ n, remaining, current }) => {
    btn.textContent = `Averaging… ${remaining}s · ${n} fixes${current ? ` · ±${geo.fmtDist(current.spread)}` : ''} (tap to stop)`;
  });
  updateFinder();
  btn.textContent = `Averaging… ${secs}s (stand still)`;
  try {
    const m = await finder.averaging.promise;
    const points = p.points.map((q, i) => (i === idx ? { ...q, found: true, measured: m } : q));
    store.update(p.id, { points });
    const off = geo.distance(ll(p.points[idx]), [m.lat, m.lng]);
    toast(`Corner ${cornerLabel(p.points[idx], idx)} saved — ${geo.fmtDist(off)} from the map position`, 4000);
  } catch (e) {
    if (e.message !== 'cancelled') toast(e.message);
  } finally {
    finder.averaging = null;
    updateFinder();
  }
}

// =====================================================================
// ＋ New: search a Flurstück number, or trace the corners by hand
// =====================================================================

function showAddParcel() {
  const configured = Boolean(settings.parcelCheckWorkerUrl && settings.parcelCheckPassphrase);
  const body = openSheet('Add parcel', `
    <h3>Search by Flurstück number</h3>
    <form id="a-form">
      <div class="row2">
        <label class="field">Gemarkung<input id="a-gem" autocomplete="off" placeholder="e.g. Warngau" value="${esc(settings.lastGemarkung || '')}"></label>
        <label class="field">Flurstück-Nr.<input id="a-flst" autocomplete="off" inputmode="text" placeholder="e.g. 1234/5" enterkeyhint="search"></label>
      </div>
      <div class="btn-row">
        <button class="btn primary" id="a-search" type="submit"${configured ? '' : ' disabled'}>Search</button>
        <a class="btn" id="a-atlas" target="_blank" rel="noopener" href="https://atlas.bayern.de/">BayernAtlas ↗</a>
      </div>
    </form>
    <div id="a-results">${configured
    ? '<p class="small">Jumps to the parcel and detects its outline, ready to add.</p>'
    : '<p class="small">The direct search needs your Worker: set it up under ⋯ More → Settings. Until then, “BayernAtlas ↗” opens the search there; long-press the parcel here afterwards.</p>'}</div>
    <h3>Other ways</h3>
    <div class="btn-row">
      <button class="btn" id="a-draw">Trace corners by hand</button>
      <button class="btn" id="a-import">Import file…</button>
    </div>
    <p class="small">Or zoom in and <b>long-press a parcel</b> on the map to detect its outline.</p>
  `);

  const query = () => ({ gemarkung: $('a-gem').value.trim(), flurstueck: $('a-flst').value.trim() });
  $('a-atlas').onclick = (ev) => {
    const { gemarkung, flurstueck } = query();
    ev.currentTarget.href = bayernAtlasUrl({ query: `${gemarkung} ${flurstueck}`.trim() });
  };
  $('a-draw').onclick = () => startDraw();
  $('a-import').onclick = () => $('file-input').click();
  body.querySelector('#a-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const { gemarkung, flurstueck } = query();
    if (!gemarkung || !flurstueck) return toast('Enter a Gemarkung and a Flurstück number');
    store.setSettings({ lastGemarkung: gemarkung });
    settings = store.getSettings();
    const out = $('a-results');
    const button = $('a-search');
    button.disabled = true;
    out.innerHTML = '<p class="small">Searching…</p>';
    try {
      const candidates = await flurstueckCheck.search({
        workerUrl: settings.parcelCheckWorkerUrl,
        passphrase: settings.parcelCheckPassphrase,
        gemarkung,
        flurstueck,
      });
      if (!out.isConnected) return; // sheet closed meanwhile
      const results = flurstueckCheck.parcelResults(candidates, { gemarkung, flurstueck });
      const exact = results.filter((r) => r.exact);
      if (exact.length === 1) return goToFlurstueck(exact[0]);
      out.innerHTML = results.length
        ? `<p class="small">${exact.length ? 'Several parcels match. Pick one:' : 'No exact match. Similar results:'}</p>
           <ul class="list">${results.map((r, i) => `<li data-i="${i}">
              <div class="grow">
                <div class="title">${esc(r.flurstueck)} · ${esc(r.gemarkung)}</div>
                <div class="meta">Gemarkung ${esc(r.gemarkungCode.replace(/^09/, ''))} · Gde ${esc(r.gemeinde)}</div>
              </div>
              <span class="chev">›</span>
            </li>`).join('')}</ul>`
        : '<p class="small">No parcel found. Check the spelling of the Gemarkung and the number (e.g. 1234/5).</p>';
      out.querySelectorAll('li[data-i]').forEach((li) => { li.onclick = () => goToFlurstueck(results[Number(li.dataset.i)]); });
    } catch (err) {
      if (out.isConnected) out.innerHTML = `<p class="small">Search failed: ${esc(err?.message || 'unknown error')}</p>`;
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
}

/** Centre the search result above the bottom sheet, then detect the parcel there. */
function goToFlurstueck(result) {
  const z = Math.max(map.getZoom(), 18);
  const sheetHalf = Math.min(window.innerHeight * 0.55, 420) / 2;
  const center = map.unproject(map.project(result.latlng, z).add([0, sheetHalf]), z);
  map.setView(center, z, { animate: false });
  probeAt(L.latLng(result.latlng), { result });
}

// =====================================================================
// Long press on the map: what's here? (parcel outline, Gemarkung, Gemeinde)
// Leaflet turns a long press (iOS: tapHold, Android: native) and a right
// click into 'contextmenu'.
// =====================================================================

const probeGroup = L.layerGroup().addTo(map);
let probe = null; // { ctrl: AbortController }

map.on('contextmenu', (e) => {
  if (mode === 'normal') probeAt(e.latlng);
});

function clearProbe() {
  probe?.ctrl.abort();
  probe = null;
  probeGroup.clearLayers();
}

// result: a Flurstück search result (flurstueck-check.parcelResults) that led here
async function probeAt(latlng, { result = null } = {}) {
  clearProbe();
  if (focusId) { focusId = null; renderParcels(); }
  const ctrl = new AbortController();
  probe = { ctrl };
  const at = [latlng.lat, latlng.lng];
  L.circleMarker(at, { radius: 7, color: '#fff', weight: 2, fillColor: '#ff2d55', fillOpacity: 1, interactive: false }).addTo(probeGroup);

  const u = geo.toUTM(at[0], at[1]);
  const mine = store.all().filter((p) => p.points.length > 2 && geo.insideRing(at, p.points.map(ll)));
  const body = openSheet(result ? `Flurstück ${result.flurstueck}` : 'Parcel here', `
    ${mine.map((p) => `<p class="small">Inside your parcel <a href="#" data-open="${p.id}"><b>${esc(store.displayName(p))}</b></a>.</p>`).join('')}
    <div id="q-result"><p class="small">Looking up the parcel…</p></div>
    <p class="small">E ${u.e.toFixed(1)} · N ${u.n.toFixed(1)} (UTM32)</p>
  `, { keepProbe: true });
  body.querySelectorAll('[data-open]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); openParcel(a.dataset.open); }; });

  const tooFar = map.getZoom() < 15;
  const [admin, outline] = await Promise.allSettled([
    trace.adminAt(at[0], at[1], { signal: ctrl.signal }),
    tooFar
      ? Promise.reject(new trace.TraceError('zoom', 'Zoom in to the parcel (until the parcel lines show) and long-press again to get its outline.'))
      : trace.outlineAt(at[0], at[1], { signal: ctrl.signal }),
  ]);
  if (probe?.ctrl !== ctrl) return; // closed or replaced meanwhile

  const a = admin.status === 'fulfilled' ? { ...admin.value } : {};
  if (result) {
    a.gemarkung ??= { name: result.gemarkung, code: result.gemarkungCode };
    a.gemeinde ??= { name: result.gemeinde };
  }
  const gemNo = a.gemarkung?.code?.replace(/^09/, ''); // '099507' -> Gemarkung 9507
  const adminHtml = a.gemarkung || a.gemeinde
    ? `<div class="row2">
        <div class="field">Gemarkung<b>${esc(a.gemarkung?.name ?? '–')}${gemNo ? ` <small>(${esc(gemNo)})</small>` : ''}</b></div>
        <div class="field">Gemeinde<b>${esc(a.gemeinde?.name ?? '–')}</b></div>
      </div>`
    : `<p class="small">Gemarkung unknown${admin.status === 'rejected' ? ' (no connection to the boundaries service)' : ' (outside Bavaria?)'}.</p>`;

  let outlineHtml;
  let points = null;
  if (outline.status === 'fulfilled') {
    points = outline.value.points;
    const ring = points.map(ll);
    L.polygon(ring, { color: '#ff2d55', weight: 3, dashArray: '6 6', fillOpacity: 0.12, interactive: false }).addTo(probeGroup);
    outlineHtml = `
      <div class="stats">
        <div class="stat"><b>${geo.fmtArea(geo.area(ring))}</b><small>area (approx.)</small></div>
        <div class="stat"><b>${geo.fmtDist(geo.perimeter(ring))}</b><small>perimeter</small></div>
        <div class="stat"><b>${points.length}</b><small>corners</small></div>
      </div>
      <label class="field">Flurstück-Nr.<input id="q-flst" inputmode="text" autocomplete="off" placeholder="e.g. 1234/5" value="${esc(result?.flurstueck ?? '')}"></label>
      <div class="btn-row keep-mini">
        <button class="btn primary" id="q-add">＋ Add to my parcels</button>
        <button class="btn hide-mini" id="q-show">Show outline</button>
        <button class="btn only-mini" id="q-details">Details ▴</button>
      </div>
      <p class="small">The outline is detected from the parcel map picture. Check it against the parcel lines and fix corners with “Edit shape” if needed.</p>
      ${result
    ? '<p class="small">Found with the BayernAtlas search. The red dot is the point BayernAtlas gives for this Flurstück; the outline is the parcel around it.</p>'
    : '<p class="small">Bavaria does not publish Flurstück numbers as open data, so the app cannot fill it in. You find it on your Grundsteuerbescheid or Grundbuchauszug, by tapping the parcel in <a href="https://geoportal.bayern.de/bayernatlas/" target="_blank" rel="noopener">BayernAtlas</a>, or search the number directly with “＋ New”. It is then shown inside the parcel on the map.</p>'}`;
    const b = L.latLngBounds(ring);
    if (result) showProbeOutline(b, { mini: true });
    else if (!map.getBounds().contains(b)) showProbeOutline(b);
  } else {
    const err = outline.reason;
    const msg = err?.name === 'AbortError' ? '' : err instanceof trace.TraceError ? err.message
      : `Could not load the parcel map (${err?.message || 'no connection'}).`;
    outlineHtml = `<p class="small">${esc(msg)}</p>
      <div class="btn-row"><button class="btn" id="q-draw">Trace corners by hand</button></div>`;
  }

  const box = body.querySelector('#q-result');
  if (!box) return;
  box.innerHTML = adminHtml + outlineHtml;
  box.querySelector('#q-draw')?.addEventListener('click', () => startDraw(result
    ? { gemarkung: result.gemarkung, flurstueck: result.flurstueck }
    : {}));
  box.querySelector('#q-show')?.addEventListener('click', () => showProbeOutline(L.latLngBounds(points.map(ll)), { mini: true }));
  box.querySelector('#q-details')?.addEventListener('click', () => setSheetMini(false));
  box.querySelector('#q-add')?.addEventListener('click', async (event) => {
    const flurstueck = box.querySelector('#q-flst').value.trim();
    const button = event.currentTarget;
    button.disabled = true;
    let verified = false;
    try {
      if (result && flurstueck === result.flurstueck && geo.insideRing(result.latlng, points.map(ll))) {
        verified = true; // the search result that led here lies in this outline
      } else if (flurstueck) {
        const check = await checkFlurstueck({
          gemarkung: a.gemarkung?.name || '',
          gemarkungCode: a.gemarkung?.code || '',
          flurstueck,
          points: points.map(ll),
        });
        if (!check.ok) return;
        verified = check.verified;
      }

      if (box.querySelector('#q-flst').value.trim() !== flurstueck) {
        toast('The Flurstück number changed. Tap Add again to save it.');
        return;
      }
      const p = store.create({ points, gemarkung: a.gemarkung?.name || '', flurstueck });
      openParcel(p.id);
      toast(verified
        ? 'Parcel added — BayernAtlas location matches this outline'
        : flurstueck
          ? 'Parcel added — Flurstück number was not verified'
          : 'Parcel added — give it a name and the Flurstück number');
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  });
}

async function checkFlurstueck({ gemarkung, gemarkungCode = '', flurstueck, points }) {
  const { parcelCheckWorkerUrl, parcelCheckPassphrase } = store.getSettings();
  if (!parcelCheckWorkerUrl || !parcelCheckPassphrase) {
    return {
      ok: confirm('Automatic checking is not configured. Set up your Worker in More → Settings, or save this parcel without checking?'),
      verified: false,
    };
  }

  let candidates;
  try {
    candidates = await flurstueckCheck.search({
      workerUrl: parcelCheckWorkerUrl,
      passphrase: parcelCheckPassphrase,
      gemarkung,
      flurstueck,
    });
  } catch (err) {
    return {
      ok: confirm(`Could not check the Flurstück number: ${err?.message || 'unknown error'}. Save without verification?`),
      verified: false,
    };
  }

  const candidate = flurstueckCheck.matchingParcel(candidates, { gemarkung, gemarkungCode, flurstueck });
  if (!candidate) {
    return {
      ok: confirm('BayernAtlas did not return this exact Gemarkung and Flurstück number. Check the entry. Save it anyway without verification?'),
      verified: false,
    };
  }
  if (!flurstueckCheck.candidateIsInside(candidate, points)) {
    return {
      ok: confirm('BayernAtlas found this Flurstück, but its mapped point is outside the traced outline. The traced shape can be approximate. Check the parcel carefully. Save it anyway?'),
      verified: false,
    };
  }
  return { ok: true, verified: true };
}

// mini: shrink the sheet to its title and buttons so the outline gets the screen
function showProbeOutline(bounds, { mini = false } = {}) {
  if (mini) setSheetMini(true);
  const bottom = mini ? 190 : Math.min(window.innerHeight * 0.55, 420); // sheet + bottom bar
  map.fitBounds(bounds, { paddingTopLeft: [30, 30], paddingBottomRight: [30, bottom], maxZoom: 19, animate: false });
}

// =====================================================================
// Offline maps
// =====================================================================

async function saveOffline(parcels) {
  const list = parcels.filter((p) => p.points.length);
  if (!list.length) return toast('No parcels to save');
  if (!('caches' in window)) return toast('Offline storage is not available in this browser');
  const { urls } = offline.plan(list, { basemaps: ['dop', 'webkarte'] });
  const mb = offline.estimateMB(urls);
  if (!confirm(`Save aerial photo, map and parcel lines around ${list.length === 1 ? 'this parcel' : list.length + ' parcels'} for offline use?\n\n${urls.length.toLocaleString()} tiles, roughly ${mb.toFixed(0)} MB. Use Wi-Fi.`)) return;

  const body = openSheet('Saving map offline', `
    <div class="progress"><div id="o-bar"></div></div>
    <p class="small" id="o-text">Starting…</p>
    <button class="btn full" id="o-cancel">Cancel</button>`);
  store.requestPersistence();
  const job = offline.download(urls, ({ done, total, failed }) => {
    $('o-bar').style.width = `${(100 * done) / total}%`;
    $('o-text').textContent = `${done.toLocaleString()} / ${total.toLocaleString()} tiles${failed ? ` · ${failed} failed` : ''}`;
  });
  body.querySelector('#o-cancel').onclick = () => job.cancel();
  const r = await job.promise;
  $('o-text').textContent = r.cancelled
    ? `Cancelled after ${r.done.toLocaleString()} tiles. Tiles already saved stay saved.`
    : `Done: ${(r.total - r.failed).toLocaleString()} tiles saved${r.failed ? `, ${r.failed} failed (run again to retry)` : ''}. The map now works here without signal.`;
  body.querySelector('#o-cancel').textContent = 'Close';
  body.querySelector('#o-cancel').onclick = closeSheet;
}

// =====================================================================
// More menu: import, export, offline, settings, help
// =====================================================================

$('nav-menu').onclick = () => { if (mode === 'normal') showMenu(); };

async function showMenu() {
  const body = openSheet('More', `
    <h3>Add parcels</h3>
    <div class="btn-row">
      <button class="btn" id="m-search">Search Flurstück…</button>
      <button class="btn" id="m-import">Import file…</button>
      <button class="btn" id="m-paste">Paste coordinates…</button>
    </div>
    <p class="small">Quickest: zoom in and <b>long-press a parcel on the map</b> to see its Gemarkung and add its outline.</p>
    <p class="small">Files: GeoJSON, KML (e.g. a drawing exported from BayernAtlas), or a coordinate list (CSV/TXT, one point per line, UTM32 or lat/lng). Exact corner coordinates are available from your Amt für Digitalisierung, Breitband und Vermessung.</p>

    <h3>Backup</h3>
    <div class="btn-row"><button class="btn" id="m-export">Export all parcels</button></div>
    <p class="small">Parcels are stored only on this phone. iOS can delete website data that hasn't been used for a long time, so export a backup now and then (Files, iCloud Drive or email).</p>

    <h3>Offline maps</h3>
    <div class="btn-row">
      <button class="btn" id="m-offline">Save map for all parcels</button>
      <button class="btn danger" id="m-clear">Delete saved maps</button>
    </div>
    <p class="small" id="m-stats">…</p>

    <h3>Settings</h3>
    <div class="row2">
      <label class="field">Magnetic declination (° east)<input id="m-decl" type="number" step="0.1" value="${settings.declination}"></label>
      <label class="field">Averaging time (s)<input id="m-avg" type="number" min="3" max="120" step="1" value="${settings.averagingSeconds}"></label>
    </div>
    <p class="small">Declination corrects the phone compass from magnetic to true north (Bavaria 2026: about 4–5° east).</p>
    <h3>Automatic Flurstück check</h3>
    <label class="field">Your Cloudflare Worker URL<input id="m-check-url" type="url" autocomplete="url" value="${esc(settings.parcelCheckWorkerUrl || '')}" placeholder="https://your-worker.workers.dev"></label>
    <label class="field">Shared passphrase<input id="m-check-key" type="password" autocomplete="new-password" value="${esc(settings.parcelCheckPassphrase || '')}"></label>
    <p class="small">Use only your own Worker URL and its app-specific passphrase, not a Cloudflare account token. Saved in this browser's local settings, not in parcel exports. The passphrase is sent to your Worker over HTTPS. The parcel outline is compared on this device and is not sent to the Worker.</p>
    <div class="btn-row"><button class="btn" id="m-check-test">Test Worker connection</button></div>
    <p class="small" id="m-check-status" aria-live="polite">Not tested yet.</p>
    <div class="btn-row"><button class="btn" id="m-update">Check for updates</button></div>
    <p class="small" id="m-version">Loads the newest version of the app. Your parcels and saved maps are kept.</p>

    <h3>About accuracy</h3>
    <p class="small">The parcel lines come from the ALKIS Parzellarkarte, which is “only conditionally suitable for measurement”. In forests, boundaries were often digitised from old maps and can be off by several metres. Phone GPS under trees is typically ±5–15 m. Use the app to get close, then search for the stone. Only the Vermessungsamt can establish a boundary officially (Grenzfeststellung / Grenzanzeige).</p>
    <h3>Install on iPhone</h3>
    <p class="small">Open this page in Safari → Share → “Add to Home Screen”. It then runs full-screen and works offline.</p>
    <p class="small">Map data: Bayerische Vermessungsverwaltung – <a href="https://geodaten.bayern.de/opengeodata/" target="_blank" rel="noopener">geodaten.bayern.de</a>, licence CC BY 4.0. Map library: Leaflet (BSD-2).</p>
  `, { tall: true });

  $('m-import').onclick = () => $('file-input').click();
  $('m-paste').onclick = showPaste;
  $('m-search').onclick = showAddParcel;
  $('m-export').onclick = () => {
    const all = store.all();
    if (!all.length) return toast('Nothing to export yet');
    io.download(`grundstuecke-${new Date().toISOString().slice(0, 10)}.geojson`, JSON.stringify(io.toGeoJSON(all), null, 1));
  };
  $('m-offline').onclick = () => saveOffline(store.all());
  $('m-clear').onclick = async () => {
    if (!confirm('Delete all saved map tiles? Your parcels are kept.')) return;
    await offline.clear();
    toast('Saved maps deleted');
    showMenu();
  };
  $('m-decl').onchange = (e) => { store.setSettings({ declination: Number(e.target.value) || 0 }); settings = store.getSettings(); sensors.setDeclination(settings.declination); };
  const resetCheckStatus = () => { $('m-check-status').textContent = 'Settings changed. Test the connection again.'; };
  $('m-check-url').onchange = (e) => {
    store.setSettings({ parcelCheckWorkerUrl: e.target.value.trim() });
    settings = store.getSettings();
    resetCheckStatus();
  };
  $('m-check-key').onchange = (e) => {
    store.setSettings({ parcelCheckPassphrase: e.target.value });
    settings = store.getSettings();
    resetCheckStatus();
  };
  $('m-check-test').onclick = async (e) => {
    const button = e.currentTarget;
    const status = $('m-check-status');
    button.disabled = true;
    status.textContent = 'Checking Worker authentication and BayernAtlas search…';
    try {
      await flurstueckCheck.testConnection({
        workerUrl: $('m-check-url').value.trim(),
        passphrase: $('m-check-key').value,
      });
      status.textContent = 'Working: Worker authentication and BayernAtlas search both succeeded.';
    } catch (err) {
      status.textContent = `Fault: ${err?.message || 'Unknown connection error.'}`;
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
  $('m-update').onclick = (e) => updateApp(e.target);
  appVersion().then((v) => { const el = body.querySelector('#m-version'); if (v && el) el.textContent += ` Installed: ${v}.`; });
  $('m-avg').onchange = (e) => { store.setSettings({ averagingSeconds: Math.min(120, Math.max(3, Number(e.target.value) || 20)) }); settings = store.getSettings(); };

  const st = await offline.stats();
  const el = body.querySelector('#m-stats');
  if (el) el.textContent = `${st.offlineTiles.toLocaleString()} tiles saved` + (st.usageMB != null ? ` · ${st.usageMB.toFixed(0)} MB used of ${(st.quotaMB / 1024).toFixed(1)} GB available` : '');
}

$('file-input').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parcels = io.parseFile(file.name, await file.text());
    if (!parcels.length) throw new Error('No polygons or coordinates found in the file');
    importParcels(parcels);
  } catch (err) {
    toast('Import failed: ' + err.message, 5000);
  }
};

function importParcels(parcels) {
  const existing = new Set(store.all().map((p) => p.id));
  const replacing = parcels.filter((p) => existing.has(p.id)).length;
  if (replacing && !confirm(`${replacing} of these parcels already exist and will be replaced by the imported version. Continue?`)) return;
  store.upsertMany(parcels);
  toast(`${parcels.length} parcel${parcels.length === 1 ? '' : 's'} imported`);
  if (parcels.length === 1) openParcel(parcels[0].id, true);
  else showList();
}

function showPaste() {
  const body = openSheet('Paste coordinates', `
    <p class="small">One corner per line, in order around the parcel. Examples:</p>
    <pre class="small">1  691650.37  5334754.25
2;691702,10;5334781,90
48.13715, 11.57612</pre>
    <label class="field">Name<input id="p-name" placeholder="e.g. Hinterer Wald"></label>
    <label class="field">Coordinates<textarea id="p-text" rows="8" placeholder="point  east  north"></textarea></label>
    <button class="btn primary full" id="p-go">Create parcel</button>
  `, { tall: true });
  body.querySelector('#p-go').onclick = () => {
    try {
      const name = $('p-name').value.trim() || 'Pasted parcel';
      const parcels = io.fromCoordinateList($('p-text').value, name);
      parcels[0].name = name;
      parcels[0].notes = '';
      importParcels(parcels);
    } catch (err) {
      toast(err.message, 4000);
    }
  };
}

// =====================================================================
// Service worker (offline) & persistence
// =====================================================================

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
}
if (store.all().length) store.requestPersistence();

/**
 * Link into BayernAtlas (the free viewer of the Bavarian surveying office).
 * Its terms allow linking; the app does not query BayernAtlas itself.
 * at: [lat, lng] for the map centre with a marker; query: text for its search.
 */
function bayernAtlasUrl({ at = null, query = '' } = {}) {
  const u = new URL('https://atlas.bayern.de/');
  if (at) {
    const { e, n } = geo.toUTM(at[0], at[1]);
    u.searchParams.set('c', `${e.toFixed(1)},${n.toFixed(1)}`);
    u.searchParams.set('z', '17');
    u.searchParams.set('crh', 'true');
  }
  if (query) u.searchParams.set('q', query);
  return u.toString();
}

/** Version of the cached app ('v3'), from the service worker's cache name. */
async function appVersion() {
  try {
    return (await caches.keys()).find((k) => k.startsWith('app-'))?.slice(4) || null;
  } catch { return null; }
}

/** More › Settings › Check for updates: fetch a new service worker and fresh app files, then reload. */
async function updateApp(btn) {
  const sw = navigator.serviceWorker;
  const reg = await sw?.getRegistration().catch(() => null);
  if (!reg) { location.reload(); return; }
  btn.disabled = true;
  btn.textContent = 'Checking…';
  const before = await appVersion();
  try {
    await reg.update();
    // a new version installs and activates by itself (skipWaiting); give it time
    const next = reg.installing || reg.waiting;
    if (next) {
      await new Promise((done) => {
        const t = setTimeout(done, 15000);
        next.addEventListener('statechange', () => {
          if (next.state === 'activated' || next.state === 'redundant') { clearTimeout(t); done(); }
        });
      });
    }
    // re-download every app file into the active cache (also when sw.js did not change)
    const ok = await new Promise((done) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => done(false), 20000);
      ch.port1.onmessage = (e) => { clearTimeout(t); done(e.data === true); };
      (reg.active || sw.controller).postMessage('refresh-app', [ch.port2]);
    });
    if (!ok) throw new Error('offline');
    const after = await appVersion();
    toast(after && after !== before ? `Updated to ${after}, reloading…` : 'App files refreshed, reloading…');
    setTimeout(() => location.reload(), 700);
  } catch {
    toast('No connection: could not check for updates. The app keeps working offline.', 4500);
    btn.disabled = false;
    btn.textContent = 'Check for updates';
  }
}

// expose for debugging in the console
window.atlas = { map, store, geo };
