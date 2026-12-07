import { insideRing } from './geo.js';

const WEB_MERCATOR_RADIUS = 6378137;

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

export function matchingParcel(candidates, { gemarkung, gemarkungCode, flurstueck }) {
  const expectedName = normalizeText(gemarkung);
  const expectedNumber = normalizeNumber(flurstueck);
  return candidates.find((candidate) => {
    const label = candidate?.attrs?.label;
    const match = /^(.+?)\s+\((\d+)\),\s*(.*?)\s+-\s*Gde\b/i.exec(label || '');
    if (!match || normalizeNumber(match[3]) !== expectedNumber) return false;
    if (gemarkungCode) return match[2] === gemarkungCode;
    return normalizeText(match[1]) === expectedName;
  }) ?? null;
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
  let url;
  try {
    url = new URL(workerUrl);
  } catch {
    throw new Error('Enter the URL of your Cloudflare Worker in More → Settings.');
  }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('The Worker URL must be an HTTPS origin without a path, credentials, or query parameters.');
  }
  if (!passphrase) throw new Error('Enter the shared passphrase in More → Settings.');

  const endpoint = `${url.toString().replace(/\/+$/, '')}/check`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${passphrase}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ gemarkung, flurstueck }),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error('The shared passphrase was rejected.');
    throw new Error(`The parcel lookup failed (HTTP ${response.status}).`);
  }
  const candidates = await response.json();
  if (!Array.isArray(candidates)) throw new Error('The Worker returned an invalid search response.');
  return candidates;
}
