// Sightline UI: map, form, analysis and results.
/* global L */
import { distance, bearing, samplePath, compassPoint, parseLatLon } from './geo.js';
import { analysePath, loraSensitivity, linkBudget, radioHorizon } from './rf.js';
import { ANTENNA_TYPES, makeAntenna, aimingAdvice, toleranceFor } from './antenna.js';
import { makeSampler, browserTileLoader, pixelSizeM } from './elevation.js';
import { fetchObstructions, clutterForSamples, CLUTTER_DEFAULTS } from './osm.js';
import { drawProfile } from './profile.js';
import { magvar } from '../vendor/magvar/magvar.bundle.js';

const form = document.getElementById('form');
const statusEl = document.getElementById('status');
const resultsEl = document.getElementById('results');
const canvas = document.getElementById('profile');
const hoverEl = document.getElementById('hover');

// ---------- form helpers ----------
function updateTypeUi(s) {
  const t = ANTENNA_TYPES[form.elements[`type${s}`].value] ?? ANTENNA_TYPES.dipole;
  form.elements[`gain${s}`].disabled = !!t.fixedGain;
  form.elements[`tilt${s}`].closest('label').firstChild.textContent = t.omni ? 'Electrical downtilt (°, + = down) ' : 'Tilt as mounted (°, + = down) ';
}
for (const s of ['A', 'B']) {
  const sel = form.elements[`type${s}`];
  for (const [key, t] of Object.entries(ANTENNA_TYPES)) sel.add(new Option(t.label, key));
  sel.addEventListener('change', () => {
    form.elements[`gain${s}`].value = ANTENNA_TYPES[sel.value].defaultGain;
    updateTypeUi(s);
  });
  updateTypeUi(s);
}
const num = (name) => Number(form.elements[name].value);

function readForm() {
  const v = {};
  for (const el of form.elements) if (el.name) v[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  return v;
}
function writeForm(v) {
  for (const [k, val] of Object.entries(v)) {
    const el = form.elements[k];
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = val === true || val === 'true' || val === '1';
    else el.value = val;
    if (k === 'typeA' || k === 'typeB') updateTypeUi(k.slice(4));
  }
}

// ---------- map ----------
const map = L.map('map', { zoomControl: true }).setView([51.57, -2.5], 9);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
L.control.scale({ imperial: false }).addTo(map);

const markers = { A: null, B: null };
let pathLine = null;
const overlay = L.layerGroup().addTo(map);
let hoverMarker = null;

function setSite(site, latlng, { fromForm = false } = {}) {
  if (!markers[site]) {
    markers[site] = L.marker(latlng, { draggable: true, title: site, icon: L.divIcon({ className: '', html: `<div style="background:${site === 'A' ? '#1f6feb' : '#bf3989'};color:#fff;border-radius:50%;width:24px;height:24px;line-height:24px;text-align:center;font-weight:700;border:2px solid #fff;box-shadow:0 0 3px #0008">${site}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) }).addTo(map);
    markers[site].on('drag', () => { syncPos(site); drawPathLine(); });
    markers[site].on('dragend', () => scheduleAnalyse());
  } else markers[site].setLatLng(latlng);
  if (!fromForm) syncPos(site);
  drawPathLine();
}
function syncPos(site) {
  const ll = markers[site].getLatLng();
  form.elements[`pos${site}`].value = `${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}`;
}
function drawPathLine(color = '#1f6feb') {
  if (pathLine) { map.removeLayer(pathLine); pathLine = null; }
  if (markers.A && markers.B) pathLine = L.polyline([markers.A.getLatLng(), markers.B.getLatLng()], { color, weight: 3 }).addTo(map);
}
map.on('click', (e) => {
  if (!markers.A) setSite('A', e.latlng);
  else if (!markers.B) { setSite('B', e.latlng); scheduleAnalyse(); }
});
for (const s of ['A', 'B']) {
  form.elements[`pos${s}`].addEventListener('change', () => {
    const p = parseLatLon(form.elements[`pos${s}`].value);
    if (p) { setSite(s, [p.lat, p.lon], { fromForm: true }); scheduleAnalyse(); }
  });
}

// ---------- analysis ----------
let timer = null;
function scheduleAnalyse() { clearTimeout(timer); timer = setTimeout(() => analyse().catch(showError), 400); }
form.addEventListener('submit', (e) => { e.preventDefault(); analyse().catch(showError); });
form.addEventListener('change', (e) => { if (!e.target.name?.startsWith('pos')) scheduleAnalyse(); });

const samplers = new Map();
function sampler(zoom) {
  if (!samplers.has(zoom)) samplers.set(zoom, makeSampler(browserTileLoader(), zoom));
  return samplers.get(zoom);
}
const osmCache = new Map();
let last = null;
let runId = 0;

function setStatus(text, cls = '') { statusEl.textContent = text; statusEl.className = cls; }
function showError(err) { console.error(err); setStatus(`Error: ${err.message ?? err}`, 'error'); }

async function analyse() {
  const a = parseLatLon(form.elements.posA.value), b = parseLatLon(form.elements.posB.value);
  if (!a || !b) { setStatus('Place both sites (click the map or type "lat, lon").'); return; }
  if (!markers.A) setSite('A', [a.lat, a.lon], { fromForm: true });
  if (!markers.B) setSite('B', [b.lat, b.lon], { fromForm: true });
  const id = ++runId;
  const D = distance(a, b);
  if (D < 10) { setStatus('The sites are less than 10 m apart.'); return; }
  const zoom = Math.max(10, Math.min(15, Math.round(num('zoom'))));
  const px = pixelSizeM((a.lat + b.lat) / 2, zoom);
  const n = Math.max(50, Math.min(num('samples') || 1200, Math.ceil(D / (px / 2)) + 1));
  const pts = samplePath(a, b, n);
  const dist = pts.map((_, i) => (D * i) / (n - 1));
  setStatus(`Loading terrain (${n} samples, ${px.toFixed(0)} m tiles)…`);
  const ground = await sampler(zoom).heights(pts);
  if (id !== runId) return;

  let clutter = new Array(n).fill(0), kinds = new Array(n).fill(null), clutterInfo = null;
  if (form.elements.osm.checked) {
    const key = `${a.lat},${a.lon},${b.lat},${b.lon}`;
    setStatus('Loading OpenStreetMap obstructions…');
    if (!osmCache.has(key)) {
      const line = samplePath(a, b, Math.min(200, Math.ceil(D / 500) + 2));
      osmCache.set(key, fetchObstructions(line, CLUTTER_DEFAULTS.corridorM).catch((e) => { osmCache.delete(key); throw e; }));
    }
    const elements = await osmCache.get(key);
    if (id !== runId) return;
    const opts = { ...CLUTTER_DEFAULTS, woodHeightM: num('woodH'), buildingHeightM: num('buildH') };
    const per = clutterForSamples(pts, elements, opts, Math.min(10, D / n));
    const ends = num('clearEnds');
    per.forEach((c, i) => {
      if (dist[i] < ends || D - dist[i] < ends) return;
      clutter[i] = c.height; kinds[i] = c.kind ?? null;
    });
    clutterInfo = { features: elements.length, samplesHit: clutter.filter((h) => h > 0).length };
  }

  const freq = num('freq');
  const k = num('k') || 4 / 3;
  const r = analysePath({ dist, ground, clutter, hA: num('hA'), hB: num('hB'), freqMHz: freq, k });
  r.kinds = kinds;

  const brAB = bearing(a, b), brBA = bearing(b, a);
  const decA = magvar(a.lat, a.lon, (ground[0] + num('hA')) / 1000);
  const decB = magvar(b.lat, b.lon, (ground[n - 1] + num('hB')) / 1000);
  const antA = makeAntenna({ type: form.elements.typeA.value, gainDbi: num('gainA'), tiltDeg: num('tiltA') });
  const antB = makeAntenna({ type: form.elements.typeB.value, gainDbi: num('gainB'), tiltDeg: num('tiltB') });
  const advA = aimingAdvice(antA, r.elevationAtA, brAB, decA);
  const advB = aimingAdvice(antB, r.elevationAtB, brBA, decB);

  const sf = Number(form.elements.sf.value);
  const bwHz = num('bw') * 1000;
  const sens = form.elements.sensOverride.value !== '' ? num('sensOverride') : loraSensitivity(sf, bwHz, num('nf'));
  const pathLoss = r.fsplDb + r.diffractionDb;
  const budgetAB = linkBudget({ txDbm: num('txDbm'), txGainDbi: advA.effectiveGainDbi, rxGainDbi: advB.effectiveGainDbi, txLossDb: num('lossA'), rxLossDb: num('lossB'), pathLossDb: pathLoss, sensitivityDbm: sens });
  const budgetBA = linkBudget({ txDbm: num('txDbm'), txGainDbi: advB.effectiveGainDbi, rxGainDbi: advA.effectiveGainDbi, txLossDb: num('lossB'), rxLossDb: num('lossA'), pathLossDb: pathLoss, sensitivityDbm: sens });
  const sfTable = [7, 8, 9, 10, 11, 12].map((s) => ({ sf: s, sens: loraSensitivity(s, bwHz, num('nf')), margin: budgetAB.rxDbm - loraSensitivity(s, bwHz, num('nf')) }));

  last = { a, b, r, pts, dist, ground, clutter, kinds, zoom, n, px, brAB, brBA, decA, decB, antA, antB, advA, advB, sens, sf, budgetAB, budgetBA, sfTable, pathLoss, clutterInfo, freq, k };
  render();
  location.hash = encodeState();
  setStatus(`Done. ${n} samples every ${(D / (n - 1)).toFixed(0)} m, terrain zoom ${zoom}${clutterInfo ? `, ${clutterInfo.features} OSM features near the path` : ''}.`);
}

// ---------- rendering ----------
const f1 = (x) => x.toFixed(1);
const name = (s) => form.elements[`name${s}`].value || s;
function row(k, v) { return `<tr><td>${k}</td><td>${v}</td></tr>`; }

function render() {
  const s = last, r = s.r;
  drawPathLine(r.lineOfSight ? (r.fresnel60 ? '#1a7f37' : '#bf8700') : '#d1242f');
  overlay.clearLayers();
  for (const e of r.edges) {
    const p = s.pts[e.index];
    L.circleMarker([p.lat, p.lon], { radius: 6, color: '#d1242f', fillOpacity: 0.8 }).bindTooltip(`${e.role ? `Obstruction (${e.role})` : 'Main obstacle'}: ${f1(Math.abs(e.h))} m ${e.h > 0 ? 'above' : 'below'} the ray`).addTo(overlay);
  }
  if (r.worst) {
    const p = s.pts[r.worst.index];
    L.circleMarker([p.lat, p.lon], { radius: 5, color: '#bf8700', fillOpacity: 0.6 }).bindTooltip(`Least clearance: ${Math.round(r.worst.ratio * 100)} % of the first Fresnel zone`).addTo(overlay);
  }

  let verdict;
  if (!r.lineOfSight) verdict = ['bad', `Blocked: the direct ray is obstructed ${f1(r.firstBlock.d / 1000)} km from ${name('A')}.`];
  else if (!r.fresnel60) verdict = ['warn', `Line of sight, but only ${Math.round(r.minFresnelRatio * 100)} % of the first Fresnel zone is clear (60 % wanted).`];
  else verdict = ['ok', `Clear: at least ${Math.round(Math.min(r.minFresnelRatio, 9.99) * 100)} % of the first Fresnel zone is clear everywhere.`];
  const margin = Math.min(s.budgetAB.marginDb, s.budgetBA.marginDb);
  const linkCls = margin >= 10 ? 'ok' : margin >= 0 ? 'warn' : 'bad';

  const best = s.sfTable.find((t) => t.margin >= 10);
  resultsEl.innerHTML = `
    <div class="verdict ${verdict[0]}">${verdict[1]}</div>
    <div class="verdict ${linkCls}">Link margin at SF${s.sf}: ${f1(margin)} dB (${margin >= 10 ? 'comfortable' : margin >= 0 ? 'thin: expect fades' : 'below sensitivity'}).</div>

    <h2>Path</h2>
    <table>
      ${row('Distance', `${(r.D / 1000).toFixed(2)} km`)}
      ${row(`Ground / antenna at ${name('A')}`, `${Math.round(s.ground[0])} m / ${Math.round(r.zA)} m above sea level`)}
      ${row(`Ground / antenna at ${name('B')}`, `${Math.round(s.ground[s.n - 1])} m / ${Math.round(r.zB)} m above sea level`)}
      ${row('Least Fresnel clearance', r.worst ? `${Math.round(r.worst.ratio * 100)} % at ${f1(r.worst.d / 1000)} km (${f1(r.worst.clearance)} m clear, zone radius ${f1(r.worst.f1)} m)` : 'n/a')}
      ${row('Radio horizons (smooth earth)', `${f1(radioHorizon(s.r.zA - s.ground[0], s.k) / 1000 + radioHorizon(s.r.zB - s.ground[s.n - 1], s.k) / 1000)} km from antenna heights alone`)}
      ${s.clutterInfo ? row('OSM obstructions', `${s.clutterInfo.samplesHit} samples inside buildings or woods`) : ''}
    </table>

    <h2>Bearings and antenna angles</h2>
    <table>
      ${row(`${name('A')} → ${name('B')}`, `${f1(s.brAB)}° true (${compassPoint(s.brAB)}), ${f1(s.advA.magBearing)}° magnetic`)}
      ${row(`${name('B')} → ${name('A')}`, `${f1(s.brBA)}° true (${compassPoint(s.brBA)}), ${f1(s.advB.magBearing)}° magnetic`)}
      ${row('Magnetic declination', `${name('A')} ${f1(s.decA)}°, ${name('B')} ${f1(s.decB)}° (${s.decA >= 0 ? 'east' : 'west'}; WMM 2025)`)}
      ${row(`Elevation from ${name('A')}`, `${s.r.elevationAtA >= 0 ? '+' : ''}${s.r.elevationAtA.toFixed(2)}° (${s.r.elevationAtA >= 0 ? 'up' : 'down'})`)}
      ${row(`Elevation from ${name('B')}`, `${s.r.elevationAtB >= 0 ? '+' : ''}${s.r.elevationAtB.toFixed(2)}° (${s.r.elevationAtB >= 0 ? 'up' : 'down'})`)}
    </table>
    ${siteAdvice('A', s.antA, s.advA)}
    ${siteAdvice('B', s.antB, s.advB)}

    <h2>Link budget</h2>
    <table>
      ${row('Free-space loss', `${f1(r.fsplDb)} dB`)}
      ${row('Diffraction (Bullington, ITU-R P.526)', `${f1(r.diffractionDb)} dB${r.equivalentEdge ? ` (equivalent edge ${f1(r.equivalentEdge.h)} m above the ray at ${f1(r.equivalentEdge.d / 1000)} km)` : ''}`)}
      ${row(`EIRP from ${name('A')} / ${name('B')}`, `${f1(s.budgetAB.eirpDbm)} / ${f1(s.budgetBA.eirpDbm)} dBm (ERP ${f1(s.budgetAB.erpDbm)} / ${f1(s.budgetBA.erpDbm)} dBm)`)}
      ${row(`Received at ${name('B')} / ${name('A')}`, `${f1(s.budgetAB.rxDbm)} / ${f1(s.budgetBA.rxDbm)} dBm`)}
      ${row('Sensitivity used', `${f1(s.sens)} dBm`)}
      ${row('Margin by SF (A→B)', s.sfTable.map((t) => `SF${t.sf} ${t.margin >= 0 ? '+' : ''}${t.margin.toFixed(0)}`).join(', '))}
      ${row('Fastest SF with 10 dB margin', best ? `SF${best.sf}` : 'none')}
    </table>
    <p class="note">Not modelled: ground reflection, rain and foliage loss beyond OSM woods, local reflections near the antennas, and measured antenna patterns. Diffraction over rounded hills is usually a few dB worse than the knife-edge figure.</p>
  `;
  redrawProfile();
}

function siteAdvice(site, ant, adv) {
  const bwText = ant.omni ? `vertical beam about ${adv.vBeamwidth.toFixed(0)}° (half power)` : `beam about ${adv.hBeamwidth.toFixed(0)}° wide × ${adv.vBeamwidth.toFixed(0)}° tall (half power)`;
  let extra = '';
  if (ant.omni && adv.bestOmni && adv.bestOmni.towardsTargetDbi > adv.effectiveGainDbi + 0.5) {
    const b = adv.bestOmni;
    extra = `<div class="note">A ${b.gainDbi} dBi omni would give ${f1(b.towardsTargetDbi)} dBi towards ${name(site === 'A' ? 'B' : 'A')} (${f1(b.towardsTargetDbi - adv.effectiveGainDbi)} dB more). Its vertical beam is only about ${b.vBeamwidth.toFixed(0)}° tall, so mount it plumb and stiff: a lean of ${toleranceFor(b.vBeamwidth, 1).toFixed(1)}° costs 1 dB.</div>`;
  }
  return `<h2>${name(site)}: ${ant.label}, ${f1(ant.gainDbi)} dBi</h2>
    <table>
      ${row('Beam', bwText)}
      ${ant.omni ? row('Aim', Math.abs(adv.idealDowntiltDeg) < ant.vBeamwidth / 8 ? 'vertical, no tilt needed' : `vertical; best electrical ${adv.idealDowntiltDeg >= 0 ? 'downtilt' : 'uptilt'} ${f1(Math.abs(adv.idealDowntiltDeg))}°`) : row('Aim', `azimuth ${f1(adv.trueBearing)}° true / ${f1(adv.magBearing)}° magnetic, tilt ${adv.aimTiltDeg >= 0 ? 'up' : 'down'} ${Math.abs(adv.aimTiltDeg).toFixed(1)}°`)}
      ${!ant.omni ? row('Pointing tolerance (1 dB / 3 dB)', `±${adv.tol1dB.h.toFixed(0)}° / ±${adv.tol3dB.h.toFixed(0)}° sideways, ±${adv.tol1dB.v.toFixed(0)}° / ±${adv.tol3dB.v.toFixed(0)}° up-down`) : ''}
      ${row('Gain towards the other end, as set', `${f1(adv.effectiveGainDbi)} dBi (${f1(adv.lossAsSetDb)} dB off peak)`)}
    </table>
    ${adv.notes.map((t) => `<div class="note">${t}</div>`).join('')}${extra}`;
}

let hoverIndex = null;
let geom = null;
function redrawProfile() {
  if (!last) return;
  geom = drawProfile(canvas, last.r, { clutterKinds: last.kinds, hoverIndex });
}
window.addEventListener('resize', redrawProfile);
canvas.addEventListener('mousemove', (e) => {
  if (!last || !geom) return;
  const rect = canvas.getBoundingClientRect();
  hoverIndex = geom.indexAt(e.clientX - rect.left);
  const p = last.r.points[hoverIndex], q = last.pts[hoverIndex];
  hoverEl.style.display = 'block';
  hoverEl.textContent = `${(p.d / 1000).toFixed(2)} km from ${name('A')}\nground ${Math.round(p.ground)} m${p.clutter ? ` + ${Math.round(p.clutter)} m ${last.kinds[hoverIndex] ?? ''}` : ''}\nearth bulge ${f1(p.bulge)} m\nray ${Math.round(p.line)} m, clearance ${f1(p.clearance)} m\nFresnel radius ${f1(p.f1)} m (${Number.isFinite(p.ratio) ? Math.round(p.ratio * 100) : '–'} % clear)`;
  if (!hoverMarker) hoverMarker = L.circleMarker([q.lat, q.lon], { radius: 5, color: '#24292f' }).addTo(map);
  else hoverMarker.setLatLng([q.lat, q.lon]);
  redrawProfile();
});
canvas.addEventListener('mouseleave', () => {
  hoverIndex = null; hoverEl.style.display = 'none';
  if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
  redrawProfile();
});

// ---------- buttons, sharing, export ----------
document.getElementById('swap').addEventListener('click', () => {
  const v = readForm();
  const w = { ...v };
  for (const f of ['name', 'pos', 'h', 'type', 'gain', 'tilt', 'loss']) { w[`${f}A`] = v[`${f}B`]; w[`${f}B`] = v[`${f}A`]; }
  writeForm(w);
  for (const s of ['A', 'B']) { const p = parseLatLon(w[`pos${s}`]); if (p) setSite(s, [p.lat, p.lon], { fromForm: true }); }
  scheduleAnalyse();
});
document.getElementById('share').addEventListener('click', async () => {
  location.hash = encodeState();
  try { await navigator.clipboard.writeText(location.href); setStatus('Link copied.'); } catch { setStatus('Copy the address bar to share this plan.'); }
});
document.getElementById('csv').addEventListener('click', () => {
  if (!last) return;
  const head = 'distance_m,lat,lon,ground_m,clutter_m,clutter_kind,earth_bulge_m,ray_m,fresnel1_radius_m,clearance_m,fresnel_clear_fraction';
  const lines = last.r.points.map((p, i) => [p.d.toFixed(1), last.pts[i].lat.toFixed(6), last.pts[i].lon.toFixed(6), p.ground.toFixed(1), p.clutter.toFixed(1), last.kinds[i] ?? '', p.bulge.toFixed(2), p.line.toFixed(1), p.f1.toFixed(2), p.clearance.toFixed(2), Number.isFinite(p.ratio) ? p.ratio.toFixed(3) : ''].join(','));
  const blob = new Blob([[head, ...lines].join('\n') + '\n'], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `profile-${name('A')}-${name('B')}.csv`.replace(/[^\w.-]+/g, '_');
  a.click();
  URL.revokeObjectURL(a.href);
});

function encodeState() {
  return '#' + new URLSearchParams(Object.entries(readForm()).map(([k, v]) => [k, String(v)])).toString();
}
function loadState() {
  if (location.hash.length < 2) return false;
  const v = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  writeForm(v);
  let ok = true;
  for (const s of ['A', 'B']) { const p = parseLatLon(v[`pos${s}`] ?? ''); if (p) setSite(s, [p.lat, p.lon], { fromForm: true }); else ok = false; }
  if (markers.A && markers.B) { map.invalidateSize(); map.fitBounds(L.latLngBounds([markers.A.getLatLng(), markers.B.getLatLng()]).pad(0.2), { animate: false }); }
  return ok;
}
if (loadState()) analyse().catch(showError);
else setStatus('Click the map to place site A.');
