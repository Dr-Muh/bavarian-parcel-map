// Map layers from the Bayerische Vermessungsverwaltung open data services
// (CC BY 4.0). Tile URLs are built here so the offline downloader requests
// exactly the same URLs the map does (the service worker caches by URL).

export const ATTRIBUTION = 'Geodaten © <a href="https://geodaten.bayern.de/opengeodata/" target="_blank" rel="noopener">Bayerische Vermessungsverwaltung</a>, CC BY 4.0';

export const MAX_NATIVE_ZOOM = 19; // WMTS ends at 19; we overzoom beyond
export const MAX_ZOOM = 21;

const SUBDOMAINS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export const BASEMAPS = {
  dop: { name: 'Aerial', layer: 'by_dop', parcelStyle: 'by_alkis_parzellarkarte_umr_gelb' },
  webkarte: { name: 'Map', layer: 'by_webkarte', parcelStyle: 'by_alkis_parzellarkarte_umr_schwarz' },
};

export function wmtsUrl(layer, z, x, y) {
  const s = SUBDOMAINS[(x + y) % SUBDOMAINS.length];
  return `https://wmtsod${s}.bayernwolke.de/wmts/${layer}/smerc/${z}/${x}/${y}`;
}

const WMS = 'https://geoservices.bayern.de/od/wms/alkis/v1/parzellarkarte';
const HALF = 20037508.342789244; // half circumference in EPSG:3857 metres

/** Parcel map as a 512px WMS image per 256px tile (sharp on retina screens). */
export function parcelUrl(style, z, x, y) {
  const size = (2 * HALF) / 2 ** z;
  const minx = -HALF + x * size;
  const maxy = HALF - y * size;
  const bbox = [minx, maxy - size, minx + size, maxy].map((v) => v.toFixed(2)).join(',');
  return `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${style}&STYLES=&CRS=EPSG:3857&BBOX=${bbox}&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=true`;
}

/** Leaflet tile layer whose URL comes from a function of (z, x, y). */
function fnLayer(urlFn, options) {
  const Layer = L.TileLayer.extend({
    getTileUrl(coords) {
      return urlFn(this._getZoomForUrl(), coords.x, coords.y);
    },
  });
  return new Layer('', {
    maxNativeZoom: MAX_NATIVE_ZOOM,
    maxZoom: MAX_ZOOM,
    attribution: ATTRIBUTION,
    crossOrigin: true,
    ...options,
  });
}

export function basemapLayer(key) {
  const b = BASEMAPS[key];
  return fnLayer((z, x, y) => wmtsUrl(b.layer, z, x, y), {});
}

export function parcelLayer(basemapKey) {
  const style = BASEMAPS[basemapKey].parcelStyle;
  return fnLayer((z, x, y) => parcelUrl(style, z, x, y), { opacity: 0.95, zIndex: 5 });
}

// --- tile math for offline download ---

export function lngToTileX(lng, z) {
  return Math.floor(((lng + 180) / 360) * 2 ** z);
}

export function latToTileY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

/** All tile URLs covering bounds [[s,w],[n,e]] for zooms zMin..zMax for the given basemaps. */
export function tileUrlsFor(bounds, zMin, zMax, basemapKeys, withParcels) {
  const urls = [];
  const [[s, w], [n, e]] = bounds;
  for (let z = zMin; z <= zMax; z++) {
    const x0 = lngToTileX(w, z), x1 = lngToTileX(e, z);
    const y0 = latToTileY(n, z), y1 = latToTileY(s, z);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (const k of basemapKeys) {
          urls.push(wmtsUrl(BASEMAPS[k].layer, z, x, y));
          if (withParcels) urls.push(parcelUrl(BASEMAPS[k].parcelStyle, z, x, y));
        }
      }
    }
  }
  return urls;
}
