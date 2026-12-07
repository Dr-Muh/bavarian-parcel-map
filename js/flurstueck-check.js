import { insideRing } from './geo.js';

const WEB_MERCATOR_RADIUS = 6378137;

function workerBaseUrl(workerUrl) {
  let url;
  try {
    url = new URL(workerUrl);
  } catch {
    throw new Error('Enter the URL of your Cloudflare Worker in More → Settings.');
  }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('The Worker URL must be an HTTPS origin without a path, credentials, or query parameters.');
  }
  return url.toString().replace(/\/+$/, '');
}

async function requestWorker({ workerUrl, passphrase, path, method, body }) {
  if (!passphrase) throw new Error('Enter the shared passphrase in More → Settings.');

  let response;
  try {
    response = await fetch(`${workerBaseUrl(workerUrl)}${path}`, {
      method,
      headers: {
        'Authorization': `Bearer ${passphrase}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    if (err?.name === 'TypeError') {
      throw new Error('Could not reach the Worker. Check the URL, network, and allowed app origins.');
    }
    throw err;
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`The Worker returned invalid JSON (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error('The shared passphrase was rejected.');
    throw new Error(result?.error || `The Worker responded with HTTP ${response.status}.`);
  }
  return result;
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function normalizeNumber(value) {
  return String(value ?? '').replace(/\s+/g, '');
}

/**
 * Splits a BayernAtlas parcel label such as
 * 'Warngau (099507), 1/2 - Gde Warngau, Miesbach' into its parts; null for other results.
 */
export function parseLabel(label) {
  const match = /^(.+?)\s+\((\d+)\),\s*(.*?)\s+-\s*Gde\s+(.*)$/i.exec(String(label ?? '').trim());
  if (!match) return null;
  return {
    gemarkung: match[1].trim(),
    gemarkungCode: match[2],
    flurstueck: match[3].replace(/\s+/g, ''),
    gemeinde: match[4].trim(),
  };
}

export function matchingParcel(candidates, { gemarkung, gemarkungCode, flurstueck }) {
  const expectedName = normalizeText(gemarkung);
  const expectedNumber = normalizeNumber(flurstueck);
  return candidates.find((candidate) => {
    const parsed = parseLabel(candidate?.attrs?.label);
    if (!parsed || normalizeNumber(parsed.flurstueck) !== expectedNumber) return false;
    if (gemarkungCode) return parsed.gemarkungCode === gemarkungCode;
    return normalizeText(parsed.gemarkung) === expectedName;
  }) ?? null;
}

/**
 * Parcel results of a search, usable for jumping to them on the map: exact
 * matches of the entered Gemarkung and number first, then the other parcels.
 * Each: { gemarkung, gemarkungCode, flurstueck, gemeinde, label, latlng, exact }.
 */
export function parcelResults(candidates, { gemarkung, flurstueck }) {
  const expectedName = normalizeText(gemarkung);
  const expectedNumber = normalizeNumber(flurstueck);
  const results = [];
  for (const candidate of candidates) {
    const parsed = parseLabel(candidate?.attrs?.label);
    const latlng = coordinateToLatLng(candidate?.attrs?.coordinate);
    if (!parsed || !latlng) continue;
    const exact = normalizeNumber(parsed.flurstueck) === expectedNumber
      && normalizeText(parsed.gemarkung) === expectedName;
    results.push({ ...parsed, label: candidate.attrs.label, latlng, exact });
  }
  return results.sort((a, b) => Number(b.exact) - Number(a.exact));
}

export function coordinateToLatLng(coordinate) {
  if (!Array.isArray(coordinate) || coordinate.length < 2) return null;
  const [x, y] = coordinate.map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const lng = (x / WEB_MERCATOR_RADIUS) * (180 / Math.PI);
  const lat = Math.atan(Math.sinh(y / WEB_MERCATOR_RADIUS)) * (180 / Math.PI);
  return [lat, lng];
}

export function candidateIsInside(candidate, points) {
  const at = coordinateToLatLng(candidate?.attrs?.coordinate);
  return Boolean(at && points?.length > 2 && insideRing(at, points));
}

export async function search({ workerUrl, passphrase, gemarkung, flurstueck }) {
  const candidates = await requestWorker({
    workerUrl, passphrase, path: '/check', method: 'POST', body: { gemarkung, flurstueck },
  });
  if (!Array.isArray(candidates)) throw new Error('The Worker returned an invalid search response.');
  return candidates;
}

export async function testConnection({ workerUrl, passphrase }) {
  const result = await requestWorker({ workerUrl, passphrase, path: '/health', method: 'GET' });
  if (result?.worker !== 'ok' || result?.bayernAtlasSearch !== 'ok') {
    throw new Error('The Worker responded, but its health check did not confirm both services.');
  }
  return result;
}
