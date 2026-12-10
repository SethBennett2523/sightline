import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeTerrarium, lonLatToPixel, makeSampler } from '../web/js/elevation.js';
import { featureHeight, clutterForSamples, overpassQuery } from '../web/js/osm.js';

test('terrarium decoding', () => {
  assert.equal(decodeTerrarium(128, 0, 0), 0);
  assert.equal(decodeTerrarium(128, 100, 128), 100.5);
  assert.equal(decodeTerrarium(127, 255, 0), -1);
});

test('web mercator pixels', () => {
  const p = lonLatToPixel(0, 0, 0);
  assert.equal(p.x, 128); assert.ok(Math.abs(p.y - 128) < 1e-9);
});

test('sampler interpolates between pixels and caches tiles', async () => {
  let loads = 0;
  // Height = column index in metres.
  const loader = async () => {
    loads++;
    const d = new Uint8ClampedArray(256 * 256 * 4);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const o = (y * 256 + x) * 4; d[o] = 128; d[o + 1] = x; d[o + 2] = 0; d[o + 3] = 255; }
    return d;
  };
  const s = makeSampler(loader, 1);
  // At zoom 1, lon -180 + small offset is near x = 0 of tile 0.
  const lonAt = (px) => (px / 512) * 360 - 180;
  const h = await s.height(10, lonAt(100.5)); // centre of pixel 100
  assert.ok(Math.abs(h - 100) < 1e-6, `got ${h}`);
  const h2 = await s.height(10, lonAt(101));
  assert.ok(Math.abs(h2 - 100.5) < 1e-6, `got ${h2}`);
  await s.heights([{ lat: 10, lon: lonAt(50) }, { lat: 11, lon: lonAt(60) }]);
  assert.equal(loads, 1);
});

test('OSM heights from tags', () => {
  assert.deepEqual(featureHeight({ building: 'yes', height: '12 m' }), { kind: 'building', height: 12, source: 'height tag' });
  assert.equal(featureHeight({ building: 'yes', 'building:levels': '4' }).height, 12);
  assert.equal(featureHeight({ building: 'yes' }).source, 'default');
  assert.equal(featureHeight({ natural: 'wood' }).height, 15);
  assert.ok(Math.abs(featureHeight({ landuse: 'forest', height: "60'" }).height - 18.288) < 1e-9);
  assert.equal(featureHeight({ highway: 'primary' }), null);
});

test('samples inside a building get its height', () => {
  const sq = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.001 }, { lat: 0.001, lon: 0.001 }, { lat: 0.001, lon: 0 }, { lat: 0, lon: 0 }];
  const els = [{ type: 'way', id: 1, tags: { building: 'yes', height: '20' }, geometry: sq },
    { type: 'way', id: 2, tags: { natural: 'wood' }, geometry: sq }];
  const out = clutterForSamples([{ lat: 0.0005, lon: 0.0005 }, { lat: 0.002, lon: 0.002 }], els);
  assert.equal(out[0].height, 20); assert.equal(out[0].kind, 'building');
  assert.equal(out[1].height, 0);
  // Within the snap distance of an outline counts as a hit.
  const snap = clutterForSamples([{ lat: 0.00105, lon: 0.0005 }], els, undefined, 10);
  assert.equal(snap[0].height, 20);
});

test('overpass query names the corridor', () => {
  const q = overpassQuery([{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }], 15);
  assert.match(q, /around:15,1\.000000,2\.000000,3\.000000,4\.000000/);
  assert.match(q, /out tags geom/);
});
