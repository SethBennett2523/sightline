// Radio path maths: effective-earth bulge, Fresnel zones, free-space loss, knife-edge diffraction
// (ITU-R P.526 knife edge and Bullington equivalent edge) and antenna elevation angles.

import { EARTH_RADIUS_M } from './geo.js';

export const C = 299792458;

export function wavelength(freqMHz) { return C / (freqMHz * 1e6); }

/** Free-space path loss in dB for distance in metres and frequency in MHz. */
export function fspl(distM, freqMHz) {
  return 20 * Math.log10(distM / 1000) + 20 * Math.log10(freqMHz) + 32.4478;
}

/** Height of the effective earth above the straight chord between the ends, at distances d1 and d2 from them. */
export function earthBulge(d1, d2, k = 4 / 3) {
  return (d1 * d2) / (2 * k * EARTH_RADIUS_M);
}

/** Radius of the n-th Fresnel zone in metres at a point d1 / d2 from the ends. */
export function fresnelRadius(d1, d2, freqMHz, n = 1) {
  const D = d1 + d2;
  if (D <= 0 || d1 <= 0 || d2 <= 0) return 0;
  return Math.sqrt((n * wavelength(freqMHz) * d1 * d2) / D);
}

/** Fresnel-Kirchhoff diffraction parameter v for an edge h metres above (positive) the direct ray. */
export function fresnelV(h, d1, d2, freqMHz) {
  return h * Math.sqrt((2 / wavelength(freqMHz)) * (1 / d1 + 1 / d2));
}

/** Knife-edge loss J(v) in dB, ITU-R P.526 equation 31 (valid for v > -0.78, zero below). */
export function knifeEdgeLoss(v) {
  if (v <= -0.78) return 0;
  return 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
}

/** Free-space horizon distance (m) from a height h (m) above a smooth effective earth. */
export function radioHorizon(h, k = 4 / 3) {
  return Math.sqrt(2 * k * EARTH_RADIUS_M * Math.max(0, h));
}

/**
 * LoRa receiver sensitivity estimate (dBm): thermal noise + noise figure + required demodulator SNR.
 * Matches the Semtech SX126x datasheet to about 1 dB at 125 kHz.
 */
export const LORA_SNR_LIMIT = { 5: -2.5, 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };
export function loraSensitivity(sf, bwHz = 125000, noiseFigureDb = 6) {
  return -174 + 10 * Math.log10(bwHz) + noiseFigureDb + LORA_SNR_LIMIT[sf];
}

/**
 * Analyse a sampled path.
 * @param {object} p
 * @param {number[]} p.dist distance from A of each sample (m), first 0, last = total length
 * @param {number[]} p.ground terrain height above sea level at each sample (m)
 * @param {number[]} [p.clutter] extra obstruction height above ground at each sample (buildings, trees) (m)
 * @param {number} p.hA antenna height above ground at A (m)
 * @param {number} p.hB antenna height above ground at B (m)
 * @param {number} p.freqMHz
 * @param {number} [p.k] effective earth radius factor (4/3 standard atmosphere)
 */
export function analysePath(p) {
  const k = p.k ?? 4 / 3;
  const n = p.dist.length;
  const D = p.dist[n - 1];
  const clutter = p.clutter ?? new Array(n).fill(0);
  const zA = p.ground[0] + p.hA;
  const zB = p.ground[n - 1] + p.hB;
  const pts = [];
  let worst = null;
  let firstBlock = null;
  for (let i = 0; i < n; i++) {
    const d1 = p.dist[i], d2 = D - d1;
    const bulge = earthBulge(d1, d2, k);
    const terrainTop = p.ground[i] + bulge;
    const top = terrainTop + clutter[i];
    const line = zA + ((zB - zA) * d1) / D;
    const f1 = fresnelRadius(d1, d2, p.freqMHz);
    const clearance = line - top;
    const ratio = f1 > 0 ? clearance / f1 : Infinity;
    const pt = { d: d1, ground: p.ground[i], clutter: clutter[i], bulge, terrainTop, top, line, f1, clearance, ratio };
    pts.push(pt);
    if (i > 0 && i < n - 1) {
      if (!worst || ratio < worst.ratio) worst = { ...pt, index: i };
      if (clearance < 0 && !firstBlock) firstBlock = { ...pt, index: i };
    }
  }
  const tops = pts.map((q) => q.top);
  const diffraction = bullington(p.dist, tops, zA, zB, p.freqMHz);
  const slope = (zB - zA) / D;
  const curve = D / (2 * k * EARTH_RADIUS_M);
  return {
    D, k, zA, zB, points: pts,
    worst,
    lineOfSight: !firstBlock,
    firstBlock,
    fresnel60: worst ? worst.ratio >= 0.6 : true,
    minFresnelRatio: worst ? worst.ratio : Infinity,
    fsplDb: fspl(D, p.freqMHz),
    diffractionDb: diffraction.loss,
    edges: diffraction.edges,
    equivalentEdge: diffraction.equivalentEdge ?? null,
    // Angle of the ray above the local horizontal at each end, in degrees, for the given k.
    elevationAtA: (Math.atan(slope - curve) * 180) / Math.PI,
    elevationAtB: (Math.atan(-slope - curve) * 180) / Math.PI,
  };
}

/**
 * Bullington diffraction loss, ITU-R P.526 section 4.5.1 (the equivalent single knife edge).
 * Heights are in the effective-earth frame (terrain + bulge + clutter), so rays are straight lines.
 * Returns the loss, the equivalent edge, and the profile points that set the horizon from each end.
 */
export function bullington(dist, tops, zA, zB, freqMHz) {
  const n = dist.length;
  const D = dist[n - 1];
  const lambda = wavelength(freqMHz);
  const vAt = (h, d1) => h * Math.sqrt((2 * D) / (lambda * d1 * (D - d1)));
  const Str = (zB - zA) / D;
  let Stim = -Infinity, iT = -1;
  for (let i = 1; i < n - 1; i++) {
    const s = (tops[i] - zA) / dist[i];
    if (s > Stim) { Stim = s; iT = i; }
  }
  if (iT < 0) return { loss: 0, v: -Infinity, edges: [] };
  if (Stim < Str) {
    // Line of sight: the point that intrudes most into the Fresnel zone sets the loss.
    let vmax = -Infinity, iv = -1;
    for (let i = 1; i < n - 1; i++) {
      const d1 = dist[i];
      const v = vAt(tops[i] - (zA * (D - d1) + zB * d1) / D, d1);
      if (v > vmax) { vmax = v; iv = i; }
    }
    const h = tops[iv] - (zA * (D - dist[iv]) + zB * dist[iv]) / D;
    return { loss: knifeEdgeLoss(vmax), v: vmax, edges: [{ index: iv, d: dist[iv], v: vmax, h, loss: knifeEdgeLoss(vmax) }] };
  }
  let Srim = -Infinity, iR = -1;
  for (let i = 1; i < n - 1; i++) {
    const s = (tops[i] - zB) / (D - dist[i]);
    if (s > Srim) { Srim = s; iR = i; }
  }
  const db = (zB - zA + Srim * D) / (Stim + Srim);
  const hb = zA + Stim * db - (zA * (D - db) + zB * db) / D;
  const v = vAt(hb, db);
  const loss = knifeEdgeLoss(v);
  const edges = [{ index: iT, d: dist[iT], v, h: tops[iT] - (zA * (D - dist[iT]) + zB * dist[iT]) / D, loss, role: 'horizon from A' }];
  if (iR !== iT) edges.push({ index: iR, d: dist[iR], v, h: tops[iR] - (zA * (D - dist[iR]) + zB * dist[iR]) / D, loss: 0, role: 'horizon from B' });
  return { loss, v, edges, equivalentEdge: { d: db, h: hb } };
}

/** Link budget. All values in dB / dBm. */
export function linkBudget({ txDbm, txGainDbi, rxGainDbi, txLossDb = 0, rxLossDb = 0, pathLossDb, sensitivityDbm }) {
  const eirp = txDbm + txGainDbi - txLossDb;
  const rx = eirp + rxGainDbi - rxLossDb - pathLossDb;
  return { eirpDbm: eirp, erpDbm: eirp - 2.15, rxDbm: rx, marginDb: rx - sensitivityDbm };
}
