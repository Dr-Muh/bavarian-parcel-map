// "Save map for offline": prefetch tiles around parcels into the cache the
// service worker serves from. No signal in the forest is the normal case.

import { tileUrlsFor } from './layers.js';
import { bounds } from './geo.js';

const CACHE = 'tiles-offline';
export const Z_MIN = 12;
export const Z_MAX = 19;

/** Plan a download: returns {urls, bounds} for parcels' extent plus padding. */
export function plan(parcels, { padding = 250, basemaps = ['dop', 'webkarte'], withParcels = true } = {}) {
  const pts = parcels.flatMap((p) => p.points.map((q) => [q.lat, q.lng]));
  if (!pts.length) return { urls: [], bounds: null };
  const b = bounds(pts, padding);
  return { urls: tileUrlsFor(b, Z_MIN, Z_MAX, basemaps, withParcels), bounds: b };
}

/** Rough size estimate in MB (aerial ~25 kB, map ~15 kB, parcel overlay ~8 kB per tile). */
export function estimateMB(urls) {
  let kb = 0;
  for (const u of urls) kb += u.includes('by_dop') ? 25 : u.includes('parzellar') ? 8 : 15;
  return kb / 1024;
}

/**
 * Fetch and store all URLs. Skips tiles already cached.
 * onProgress({done, total, failed}) is called as tiles complete.
 * Returns a controller with .cancel() and .promise.
 */
export function download(urls, onProgress) {
  let cancelled = false;
  let done = 0, failed = 0;
  const total = urls.length;
  const queue = urls.slice();

  const promise = (async () => {
    const cache = await caches.open(CACHE);
    async function worker() {
      while (queue.length && !cancelled) {
        const url = queue.shift();
        try {
          if (!(await cache.match(url, { ignoreVary: true }))) {
            const res = await fetch(url, { mode: 'cors' });
            if (!res.ok) throw new Error(res.status);
            await cache.put(url, res);
          }
        } catch {
          failed++;
        }
        done++;
        onProgress?.({ done, total, failed });
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    return { done, total, failed, cancelled };
  })();

  return { promise, cancel: () => { cancelled = true; } };
}

export async function stats() {
  const out = { offlineTiles: 0, usageMB: null, quotaMB: null };
  try {
    out.offlineTiles = (await (await caches.open(CACHE)).keys()).length;
  } catch { /* caches unavailable */ }
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    out.usageMB = e.usage / 1048576;
    out.quotaMB = e.quota / 1048576;
  }
  return out;
}

export async function clear() {
  await caches.delete(CACHE);
  await caches.delete('tiles-runtime');
}
