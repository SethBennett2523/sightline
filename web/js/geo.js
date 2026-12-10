// Spherical-earth geodesy helpers. Accurate to well under 0.5 % for paths up to a few hundred km,
// which is far below the error of the terrain data.

export const EARTH_RADIUS_M = 6371008.8;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export function toRad(d) { return d * D2R; }
export function toDeg(r) { return r * R2D; }

/** Great-circle distance in metres between {lat, lon} points (haversine). */
export function distance(a, b) {
  const p1 = a.lat * D2R, p2 = b.lat * D2R;
  const dp = p2 - p1, dl = (b.lon - a.lon) * D2R;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial true bearing from a to b, degrees 0..360 clockwise from true north. */
export function bearing(a, b) {
  const p1 = a.lat * D2R, p2 = b.lat * D2R, dl = (b.lon - a.lon) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

/** Point at fraction f (0..1) along the great circle from a to b. */
export function intermediate(a, b, f) {
  const d = distance(a, b) / EARTH_RADIUS_M;
  if (d === 0) return { lat: a.lat, lon: a.lon };
  const p1 = a.lat * D2R, l1 = a.lon * D2R, p2 = b.lat * D2R, l2 = b.lon * D2R;
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return { lat: Math.atan2(z, Math.hypot(x, y)) * R2D, lon: Math.atan2(y, x) * R2D };
}

/** Evenly spaced points along the path, including both ends. */
export function samplePath(a, b, n) {
  const pts = [];
  for (let i = 0; i < n; i++) pts.push(intermediate(a, b, n === 1 ? 0 : i / (n - 1)));
  return pts;
}

/** Sixteen-point compass name for a bearing in degrees. */
export function compassPoint(deg) {
  const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return names[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** Normalise an angle to 0..360. */
export function norm360(d) { return ((d % 360) + 360) % 360; }

/** Parse "lat, lon" in decimal degrees. Returns null if it does not look like a coordinate pair. */
export function parseLatLon(text) {
  const m = String(text).trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}
