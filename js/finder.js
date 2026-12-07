// Sensors: GPS position, compass heading, screen wake lock, position averaging.

import { averageFixes } from './geo.js';

// ---------- GPS ----------

const gpsListeners = new Set();
let watchId = null;
export let lastFix = null;

export function onFix(fn) {
  gpsListeners.add(fn);
  if (lastFix) fn(lastFix);
  return () => gpsListeners.delete(fn);
}

export function startGPS(onError) {
  if (watchId !== null) return;
  if (!('geolocation' in navigator)) {
    onError?.(new Error('This browser has no GPS access'));
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const c = pos.coords;
      lastFix = {
        lat: c.latitude,
        lng: c.longitude,
        acc: c.accuracy,
        heading: c.heading,       // direction of travel, only while moving
        speed: c.speed,
        time: pos.timestamp,
      };
      gpsListeners.forEach((fn) => fn(lastFix));
    },
    (err) => onError?.(err),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
  );
}

export function stopGPS() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

// ---------- Compass ----------
// iOS: webkitCompassHeading (magnetic north, already corrected for screen tilt).
// Android/Chrome: deviceorientationabsolute alpha (counter-clockwise).

const headingListeners = new Set();
let compassOn = false;
let smoothed = null;
export let compassState = 'off'; // off | waiting | ok | denied | unavailable
let declination = 0;

export function setDeclination(d) {
  declination = Number(d) || 0;
}

export function onHeading(fn) {
  headingListeners.add(fn);
  return () => headingListeners.delete(fn);
}

/** Must be called from a user gesture (tap) on iOS. */
export async function startCompass() {
  if (compassOn) return compassState;
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) {
    compassState = 'unavailable';
    return compassState;
  }
  if (typeof DOE.requestPermission === 'function') {
    try {
      const r = await DOE.requestPermission();
      if (r !== 'granted') {
        compassState = 'denied';
        return compassState;
      }
    } catch {
      compassState = 'denied';
      return compassState;
    }
  }
  compassOn = true;
  compassState = 'waiting';
  const evName = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
  window.addEventListener(evName, handleOrientation, true);
  setTimeout(() => {
    if (compassState === 'waiting') compassState = 'unavailable';
  }, 3000);
  return compassState;
}

function screenAngle() {
  return (screen.orientation && screen.orientation.angle) || window.orientation || 0;
}

function handleOrientation(e) {
  let magnetic;
  if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
    magnetic = e.webkitCompassHeading; // already accounts for screen orientation on iOS
  } else if (e.absolute && typeof e.alpha === 'number') {
    magnetic = (360 - e.alpha + screenAngle()) % 360;
  } else {
    return;
  }
  compassState = 'ok';
  const trueHeading = (magnetic + declination + 360) % 360;
  // circular low-pass filter to calm the needle
  if (smoothed === null) smoothed = trueHeading;
  else {
    const diff = ((trueHeading - smoothed + 540) % 360) - 180;
    smoothed = (smoothed + diff * 0.25 + 360) % 360;
  }
  headingListeners.forEach((fn) => fn(smoothed, e.webkitCompassAccuracy));
}

// ---------- Wake lock (keep screen on while navigating) ----------

let wakeLock = null;

export async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not supported or not allowed: fine */ }
}

document.addEventListener('visibilitychange', () => {
  // wake locks are dropped when the page is hidden; re-acquire when navigating
  if (document.visibilityState === 'visible' && keepAwakeWanted) keepAwake(true);
});
let keepAwakeWanted = false;
export function setKeepAwake(on) {
  keepAwakeWanted = on;
  keepAwake(on);
}

// ---------- Averaging ----------

/**
 * Collect GPS fixes for `seconds`, then resolve with the weighted mean.
 * onTick({n, remaining, current}) reports progress. Returns {promise, cancel}.
 */
export function averagePosition(seconds, onTick) {
  const fixes = [];
  let off, timer, resolveFn, rejectFn;
  const end = Date.now() + seconds * 1000;
  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
    off = onFix((f) => {
      if (Date.now() - f.time < 5000) fixes.push(f);
    });
    timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      onTick?.({ n: fixes.length, remaining, current: averageFixes(fixes) });
      if (remaining <= 0) finish();
    }, 500);
  });
  function finish() {
    clearInterval(timer);
    off();
    const r = averageFixes(fixes);
    if (r) resolveFn({ ...r, acc: Math.min(...fixes.map((f) => f.acc)), date: new Date().toISOString() });
    else rejectFn(new Error('No GPS fixes received'));
  }
  return {
    promise,
    stop: finish, // finish early with what we have
    cancel: () => { clearInterval(timer); off(); rejectFn(new Error('cancelled')); },
  };
}
