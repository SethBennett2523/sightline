// Test helper: run the same analysis as the web app on raw tiles saved by fetch_tiles.py.
// Usage: node tools/check-path.mjs TILEDIR ZOOM LAT1 LON1 H1 LAT2 LON2 H2 [FREQ]
import { readFileSync } from 'node:fs';
import { distance, bearing, samplePath } from '../web/js/geo.js';
import { analysePath } from '../web/js/rf.js';
import { makeSampler, pixelSizeM } from '../web/js/elevation.js';
const [dir, z, lat1, lon1, h1, lat2, lon2, h2, freq = '869.525'] = process.argv.slice(2);
const zoom = Number(z);
const a = { lat: Number(lat1), lon: Number(lon1) }, b = { lat: Number(lat2), lon: Number(lon2) };
const s = makeSampler(async (zz, x, y) => new Uint8ClampedArray(readFileSync(`${dir}/${zz}-${x}-${y}.rgba`)), zoom);
const D = distance(a, b);
const n = Math.min(4000, Math.ceil(D / (pixelSizeM(a.lat, zoom) / 2)) + 1);
const pts = samplePath(a, b, n);
const dist = pts.map((_, i) => (D * i) / (n - 1));
const ground = await s.heights(pts);
const r = analysePath({ dist, ground, hA: Number(h1), hB: Number(h2), freqMHz: Number(freq) });
console.log(JSON.stringify({
  km: +(D / 1000).toFixed(3), samples: n, groundA: +ground[0].toFixed(1), groundB: +ground[n - 1].toFixed(1),
  bearingAB: +bearing(a, b).toFixed(2), bearingBA: +bearing(b, a).toFixed(2),
  lineOfSight: r.lineOfSight, minFresnelPct: Math.round(r.minFresnelRatio * 100), worstKm: +(r.worst.d / 1000).toFixed(2),
  worstClearM: +r.worst.clearance.toFixed(1), f1M: +r.worst.f1.toFixed(1),
  fspl: +r.fsplDb.toFixed(1), diffraction: +r.diffractionDb.toFixed(1),
  elevA: +r.elevationAtA.toFixed(3), elevB: +r.elevationAtB.toFixed(3),
  edges: r.edges.map((e) => ({ km: +(e.d / 1000).toFixed(2), h: +e.h.toFixed(1), v: +e.v.toFixed(2), dB: +e.loss.toFixed(1) })),
}, null, 1));
