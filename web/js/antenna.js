// Antenna models: estimate beamwidth from type and gain, model the pattern, and advise on aiming.
//
// The patterns are textbook approximations, not measured data. Use a manufacturer's pattern when you have one.
// Beamwidth sources:
//   Omni (collinear): McDonald, D = 101 / (HPBW - 0.0027 HPBW^2), HPBW in degrees (vertical plane).
//   Directional: Kraus-style G ~ 32400 / (theta_E * theta_H), degrees, which allows for typical efficiency.
//   Half-wave dipole: exact pattern cos(pi/2 cos t) / sin t.

const D2R = Math.PI / 180;

export const ANTENNA_TYPES = {
  dipole: { label: 'Half-wave dipole (vertical)', omni: true, defaultGain: 2.15, fixedGain: true },
  whip: { label: 'Quarter-wave whip on ground plane', omni: true, defaultGain: 2.15, fixedGain: true },
  collinear: { label: 'Omni collinear / fibreglass', omni: true, defaultGain: 6 },
  yagi: { label: 'Yagi', omni: false, defaultGain: 11, eOverH: 0.8 },
  patch: { label: 'Patch / panel', omni: false, defaultGain: 8, eOverH: 1 },
  helix: { label: 'Axial-mode helix', omni: false, defaultGain: 12, eOverH: 1 },
};

function dbToLin(db) { return 10 ** (db / 10); }

/** Vertical half-power beamwidth (degrees) of an omni with the given gain in dBi. */
export function omniVerticalBeamwidth(gainDbi) {
  const D = dbToLin(gainDbi);
  // Solve 101 / (t - 0.0027 t^2) = D for t in (0, 185) by bisection; the left side falls as t rises there.
  let lo = 0.5, hi = 185;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const val = 101 / (mid - 0.0027 * mid * mid);
    if (val > D) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Beamwidths {e, h} in degrees of a directional antenna (E plane = vertical for vertical polarisation). */
export function directionalBeamwidths(gainDbi, eOverH = 1) {
  const G = dbToLin(gainDbi);
  const h = Math.sqrt(32400 / (G * eOverH));
  return { e: Math.min(180, h * eOverH), h: Math.min(360, h) };
}

/** Exponent n so that cos^n(hpbw / 2) = 0.5. */
function cosExponent(hpbwDeg) {
  return Math.log(0.5) / Math.log(Math.cos((hpbwDeg / 2) * D2R));
}

/** Relative gain (dB, 0 at peak, negative off peak) of a half-wave dipole at an elevation angle e above its broadside. */
export function dipoleRelative(eDeg) {
  const t = (90 - eDeg) * D2R; // angle from the dipole axis
  const s = Math.sin(t);
  if (Math.abs(s) < 1e-6) return -40;
  const f = Math.cos((Math.PI / 2) * Math.cos(t)) / s;
  return Math.max(-40, 20 * Math.log10(Math.abs(f)));
}

/**
 * Model of one antenna.
 * @param {object} a {type, gainDbi, tiltDeg}; tiltDeg = electrical or mechanical downtilt (+ = beam points down)
 */
export function makeAntenna(a) {
  const t = ANTENNA_TYPES[a.type] ?? ANTENNA_TYPES.dipole;
  const gain = t.fixedGain ? t.defaultGain : a.gainDbi ?? t.defaultGain;
  const model = { type: a.type, label: t.label, omni: t.omni, gainDbi: gain, tiltDeg: a.tiltDeg ?? 0 };
  if (t.omni) {
    model.vBeamwidth = a.type === 'collinear' ? omniVerticalBeamwidth(gain) : 78;
    model.hBeamwidth = 360;
    const n = cosExponent(model.vBeamwidth);
    model.sidelobeFloorDb = -15;
    // Relative gain at an angle `off` degrees from the main beam, in the vertical plane.
    model.verticalRelative = (off) => {
      if (a.type !== 'collinear') return dipoleRelative(off);
      const c = Math.cos(Math.min(89.9, Math.abs(off)) * D2R);
      return Math.max(model.sidelobeFloorDb, 10 * Math.log10(c ** n));
    };
    model.horizontalRelative = () => 0;
  } else {
    const bw = directionalBeamwidths(gain, t.eOverH);
    model.vBeamwidth = bw.e;
    model.hBeamwidth = bw.h;
    const nE = cosExponent(bw.e), nH = cosExponent(bw.h);
    model.sidelobeFloorDb = -20;
    const rel = (off, n) => {
      const x = Math.abs(off);
      if (x >= 90) return model.sidelobeFloorDb;
      return Math.max(model.sidelobeFloorDb, 10 * Math.log10(Math.cos(x * D2R) ** n));
    };
    model.verticalRelative = (off) => rel(off, nE);
    model.horizontalRelative = (off) => rel(off, nH);
  }
  return model;
}

/** Pointing error (degrees) at which the gain falls by lossDb, in a plane with the given half-power beamwidth. */
export function toleranceFor(hpbwDeg, lossDb) {
  const n = cosExponent(hpbwDeg);
  return Math.acos(10 ** (-lossDb / (10 * n))) / D2R;
}

/**
 * Aiming advice for one end of the link.
 * @param {object} ant model from makeAntenna
 * @param {number} elevationDeg angle of the path above local horizontal at this end (negative = target below)
 * @param {number} trueBearing bearing to the other end, degrees true
 * @param {number} declination magnetic declination at this end, degrees (east positive)
 */
export function aimingAdvice(ant, elevationDeg, trueBearing, declination) {
  const magBearing = ((trueBearing - declination) % 360 + 360) % 360;
  const out = {
    trueBearing, magBearing, elevationDeg,
    vBeamwidth: ant.vBeamwidth, hBeamwidth: ant.hBeamwidth,
    notes: [],
  };
  // Beam direction in the vertical plane is -tilt (down tilt points the beam below horizontal).
  const offAsSet = elevationDeg - -ant.tiltDeg;
  out.lossAsSetDb = -ant.verticalRelative(offAsSet);
  out.effectiveGainDbi = ant.gainDbi - out.lossAsSetDb;
  if (ant.omni) {
    out.idealDowntiltDeg = -elevationDeg;
    out.levelLossDb = -ant.verticalRelative(elevationDeg);
    if (out.lossAsSetDb > 1) {
      out.notes.push(`The other end is ${Math.abs(elevationDeg).toFixed(1)}° ${elevationDeg < 0 ? 'below' : 'above'} the horizon but this antenna's vertical beam is only about ${ant.vBeamwidth.toFixed(0)}° wide, so it loses about ${out.lossAsSetDb.toFixed(1)} dB. Consider a lower-gain omni, one with ${Math.abs(elevationDeg).toFixed(0)}° electrical ${elevationDeg < 0 ? 'down' : 'up'}tilt, or a directional antenna.`);
    } else {
      out.notes.push(`Mount it vertical (plumb). The path is ${Math.abs(elevationDeg).toFixed(1)}° ${elevationDeg < 0 ? 'below' : 'above'} horizontal, inside the ${ant.vBeamwidth.toFixed(0)}° vertical beam (loss ${out.lossAsSetDb.toFixed(1)} dB).`);
    }
    if (ant.type === 'collinear' && Math.abs(elevationDeg) > ant.vBeamwidth / 2) {
      out.notes.push('Tilting an omni mechanically tilts its beam up on one side and down on the other: fine for a single link, bad for coverage.');
    }
    out.bestOmni = bestOmniGain(elevationDeg);
  } else {
    out.aimTiltDeg = elevationDeg; // + = point up
    out.tol1dB = { v: toleranceFor(ant.vBeamwidth, 1), h: toleranceFor(ant.hBeamwidth, 1) };
    out.tol3dB = { v: ant.vBeamwidth / 2, h: ant.hBeamwidth / 2 };
    out.levelLossDb = -ant.verticalRelative(elevationDeg);
    out.notes.push(`Aim at ${trueBearing.toFixed(1)}° true (${magBearing.toFixed(1)}° magnetic) and ${elevationDeg >= 0 ? 'up' : 'down'} ${Math.abs(elevationDeg).toFixed(1)}°. Stay within ±${out.tol1dB.h.toFixed(0)}° sideways and ±${out.tol1dB.v.toFixed(0)}° up/down to lose less than 1 dB.`);
    if (out.levelLossDb < 0.5) out.notes.push(`Mounting it level would cost only ${out.levelLossDb.toFixed(1)} dB.`);
  }
  return out;
}

/** Which common omni gain gives the most gain towards a target at the given elevation angle. */
export function bestOmniGain(elevationDeg) {
  const options = [2.15, 3, 5, 6, 8, 10, 12];
  return options
    .map((g) => {
      const m = makeAntenna({ type: g === 2.15 ? 'dipole' : 'collinear', gainDbi: g });
      return { gainDbi: g, towardsTargetDbi: g + m.verticalRelative(elevationDeg), vBeamwidth: m.vBeamwidth };
    })
    .sort((x, y) => y.towardsTargetDbi - x.towardsTargetDbi)[0];
}
