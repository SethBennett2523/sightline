import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distance, bearing, intermediate, compassPoint, parseLatLon } from '../web/js/geo.js';
import { fspl, fresnelRadius, knifeEdgeLoss, loraSensitivity, earthBulge, analysePath, fresnelV, linkBudget } from '../web/js/rf.js';
import { omniVerticalBeamwidth, directionalBeamwidths, makeAntenna, aimingAdvice, dipoleRelative, toleranceFor, bestOmniGain } from '../web/js/antenna.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const A = { lat: 51.682959, lon: -2.372106 }, B = { lat: 51.457089, lon: -2.626918 };

test('distance and bearings of the field-test path', () => {
  // Reference: geographiclib on WGS84 gives 30718.9 m, 215.208 deg, 35.009 deg.
  near(distance(A, B), 30718.9, 60, 'distance');
  const ab = bearing(A, B), ba = bearing(B, A);
  near(ab, 215.208, 0.2, 'A->B');
  near(ba, 35.009, 0.2, 'B->A');
  near((ba - ab + 360) % 360, 180, 0.5, 'reverse bearing is about 180 off');
});

test('one degree of latitude is about 111.2 km and due north is 0 degrees', () => {
  near(distance({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 111195, 5);
  near(bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 0, 1e-9);
  near(bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }), 90, 1e-9);
});

test('intermediate point halves the distance', () => {
  const m = intermediate(A, B, 0.5);
  near(distance(A, m), distance(m, B), 0.01);
  near(distance(A, m) * 2, distance(A, B), 0.01);
});

test('compass points and coordinate parsing', () => {
  assert.equal(compassPoint(0), 'N');
  assert.equal(compassPoint(215.2), 'SW');
  assert.equal(compassPoint(359), 'N');
  assert.deepEqual(parseLatLon('51.5, -2.6'), { lat: 51.5, lon: -2.6 });
  assert.deepEqual(parseLatLon('51.5 -2.6'), { lat: 51.5, lon: -2.6 });
  assert.equal(parseLatLon('hello'), null);
  assert.equal(parseLatLon('91, 0'), null);
});

test('free-space loss, Fresnel radius, knife edge', () => {
  near(fspl(30700, 869.525), 121.0, 0.1, 'FSPL');
  near(fspl(1000, 1000), 92.45, 0.01, 'FSPL 1 km 1 GHz');
  near(fresnelRadius(15000, 15000, 869.525), 50.85, 0.1, 'F1 mid path');
  near(knifeEdgeLoss(0), 6.02, 0.05, 'J(0)');
  near(knifeEdgeLoss(-1), 0, 0, 'J below -0.78');
  near(knifeEdgeLoss(1), 13.9, 0.2, 'J(1)');
  // v = sqrt(2) * h / r1 at the same point.
  near(fresnelV(10, 15000, 15000, 869.525), Math.SQRT2 * 10 / fresnelRadius(15000, 15000, 869.525), 1e-9);
});

test('earth bulge mid path at k = 4/3 for 30 km is about 13 m', () => {
  near(earthBulge(15000, 15000, 4 / 3), 13.25, 0.05);
});

test('LoRa sensitivity matches project figures', () => {
  near(loraSensitivity(9), -129.5, 0.1);
  near(loraSensitivity(12), -137, 0.1);
  near(loraSensitivity(7), -124.5, 0.1);
});

test('link budget arithmetic', () => {
  const b = linkBudget({ txDbm: 22, txGainDbi: 2, rxGainDbi: 2, txLossDb: 1, rxLossDb: 1, pathLossDb: 121, sensitivityDbm: -129.5 });
  near(b.eirpDbm, 23, 1e-9); near(b.rxDbm, -97, 1e-9); near(b.marginDb, 32.5, 1e-9); near(b.erpDbm, 20.85, 1e-9);
});

function flat(n, D, h = 0) {
  return { dist: Array.from({ length: n }, (_, i) => (D * i) / (n - 1)), ground: new Array(n).fill(h) };
}

test('short path over flat ground is clear', () => {
  const p = flat(101, 2000);
  const r = analysePath({ ...p, hA: 10, hB: 10, freqMHz: 869.525 });
  assert.ok(r.lineOfSight);
  assert.ok(r.fresnel60);
  near(r.diffractionDb, 0, 0);
  near(r.elevationAtA, r.elevationAtB, 1e-9, 'symmetric angles');
  assert.ok(r.elevationAtA < 0, 'equal heights look slightly down because of curvature');
});

test('a ridge in the middle blocks and costs diffraction loss', () => {
  const p = flat(101, 10000);
  p.ground[50] = 60;
  const r = analysePath({ ...p, hA: 10, hB: 10, freqMHz: 869.525 });
  assert.equal(r.lineOfSight, false);
  near(r.firstBlock.d, 5000, 1);
  assert.equal(r.edges[0].index, 50);
  // Ridge top in the effective-earth frame is 60 + bulge(5 km, 5 km) above a 10 m ray.
  const h = 60 + earthBulge(5000, 5000) - 10;
  near(r.edges[0].h, h, 1e-6);
  near(r.diffractionDb, knifeEdgeLoss(fresnelV(h, 5000, 5000, 869.525)), 1e-6);
});

test('Bullington: two ridges act as one equivalent edge between them', () => {
  const p = flat(101, 10000);
  p.ground[30] = 50; p.ground[70] = 50;
  const r = analysePath({ ...p, hA: 10, hB: 10, freqMHz: 869.525, k: 1e9 });
  assert.equal(r.lineOfSight, false);
  near(r.equivalentEdge.d, 5000, 1, 'symmetric -> middle');
  // Rays from each end over the ridges meet at height 10 + 40 * 5000/3000 above the ends.
  near(r.equivalentEdge.h, 40 * 5000 / 3000, 1e-6);
  assert.deepEqual(r.edges.map((e) => e.index).sort((x, y) => x - y), [30, 70]);
});

test('dense samples on one hill do not add up extra loss', () => {
  const n = 2001, p = flat(n, 10000);
  for (let i = 0; i < n; i++) p.ground[i] = 40 * Math.exp(-(((i - 1000) / 60) ** 2));
  const r = analysePath({ ...p, hA: 10, hB: 10, freqMHz: 869.525, k: 1e9 });
  near(r.diffractionDb, knifeEdgeLoss(fresnelV(30, 5000, 5000, 869.525)), 0.01);
});

test('a high end looks down, a low end looks up', () => {
  const p = flat(101, 10000);
  const r = analysePath({ ...p, hA: 500, hB: 2, freqMHz: 869.525 });
  near(r.elevationAtA, -Math.atan(498 / 10000) * 180 / Math.PI - (10000 / (2 * 4 / 3 * 6371008.8)) * 180 / Math.PI, 0.01);
  assert.ok(r.elevationAtB > 2.5);
});

test('antenna beamwidths', () => {
  near(omniVerticalBeamwidth(2.15), 78, 1.5, 'dipole');
  const w6 = omniVerticalBeamwidth(6), w9 = omniVerticalBeamwidth(9);
  assert.ok(w6 > 25 && w6 < 40, `6 dBi omni ~30 deg, got ${w6}`);
  assert.ok(w9 < w6);
  near(directionalBeamwidths(12).h, Math.sqrt(32400 / 10 ** 1.2), 1e-9);
  near(dipoleRelative(0), 0, 1e-9);
  near(dipoleRelative(39), -3, 0.2, 'dipole half power near 39 deg');
  near(toleranceFor(40, 3), 20, 0.05);
  assert.ok(toleranceFor(40, 1) < 20);
});

test('omni advice: high-gain collinear looking steeply down loses gain', () => {
  const ant = makeAntenna({ type: 'collinear', gainDbi: 9 });
  const adv = aimingAdvice(ant, -12, 200, 1);
  assert.ok(adv.lossAsSetDb > 3, `loss ${adv.lossAsSetDb}`);
  near(adv.magBearing, 199, 1e-9);
  const best = bestOmniGain(-12);
  assert.ok(best.gainDbi < 9);
  const tilted = aimingAdvice(makeAntenna({ type: 'collinear', gainDbi: 9, tiltDeg: 12 }), -12, 200, 0);
  near(tilted.lossAsSetDb, 0, 1e-9);
});

test('directional advice: aim along the path, tolerances shrink with gain', () => {
  const lo = aimingAdvice(makeAntenna({ type: 'yagi', gainDbi: 8 }), 1.2, 35.5, -1);
  const hi = aimingAdvice(makeAntenna({ type: 'yagi', gainDbi: 15 }), 1.2, 35.5, -1);
  near(lo.aimTiltDeg, 1.2, 1e-9);
  near(lo.magBearing, 36.5, 1e-9);
  assert.ok(hi.tol1dB.h < lo.tol1dB.h);
  assert.ok(hi.vBeamwidth < hi.hBeamwidth, 'yagi E plane narrower');
});
