// Obstructions from OpenStreetMap via the Overpass API: buildings (with height where tagged) and woodland.
// Heights are estimates: OSM rarely tags tree height and often has no building height.

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

export const CLUTTER_DEFAULTS = {
  buildingHeightM: 8, // used when a building has neither height nor building:levels
  levelHeightM: 3,
  woodHeightM: 15,
  corridorM: 15, // how close to the path line a feature must come
};

/** Overpass QL for features near a polyline of {lat, lon}. */
export function overpassQuery(line, corridorM = CLUTTER_DEFAULTS.corridorM) {
  const coords = line.map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`).join(',');
  const a = `(around:${corridorM},${coords})`;
  return `[out:json][timeout:90];
(
  way["building"]${a};
  relation["building"]${a};
  way["natural"="wood"]${a};
  relation["natural"="wood"]${a};
  way["landuse"="forest"]${a};
  relation["landuse"="forest"]${a};
  way["man_made"~"^(tower|mast|chimney)$"]${a};
);
out tags geom;`;
}

function parseHeight(v) {
  if (v == null) return null;
  const m = String(v).trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?/);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === 'ft' || m[2] === "'" ? n * 0.3048 : n;
}

/** Height (m) and kind for one OSM element, or null if it is not an obstruction we model. */
export function featureHeight(tags, opts = CLUTTER_DEFAULTS) {
  if (!tags) return null;
  const h = parseHeight(tags.height);
  if (tags.building) {
    if (h != null) return { kind: 'building', height: h, source: 'height tag' };
    const lv = parseHeight(tags['building:levels']);
    if (lv != null) return { kind: 'building', height: lv * opts.levelHeightM + (parseHeight(tags['roof:levels']) ?? 0) * opts.levelHeightM, source: 'levels' };
    return { kind: 'building', height: opts.buildingHeightM, source: 'default' };
  }
  if (tags.natural === 'wood' || tags.landuse === 'forest') {
    return { kind: 'wood', height: h ?? opts.woodHeightM, source: h != null ? 'height tag' : 'default' };
  }
  if (tags.man_made && h != null) return { kind: tags.man_made, height: h, source: 'height tag' };
  return null;
}

/** Closed rings of an Overpass element with geometry. */
export function rings(el) {
  if (el.type === 'way' && el.geometry) return [el.geometry];
  if (el.type === 'relation' && el.members) {
    return el.members.filter((m) => m.geometry && m.role !== 'inner').map((m) => m.geometry);
  }
  return [];
}

function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}

/** Distance in metres from point p to segment ab (local flat approximation, fine at feature scale). */
function distToSegment(p, a, b) {
  const k = 111320, c = Math.cos((p.lat * Math.PI) / 180);
  const ax = (a.lon - p.lon) * k * c, ay = (a.lat - p.lat) * k;
  const bx = (b.lon - p.lon) * k * c, by = (b.lat - p.lat) * k;
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * Per-sample obstruction height above ground.
 * A sample takes the tallest feature it is inside, or whose outline passes within `snapM` of it
 * (so narrow buildings between samples are not missed).
 */
export function clutterForSamples(samples, elements, opts = CLUTTER_DEFAULTS, snapM = 0) {
  const feats = [];
  for (const el of elements) {
    const fh = featureHeight(el.tags, opts);
    if (!fh) continue;
    for (const r of rings(el)) {
      if (r.length < 2) continue;
      let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
      for (const q of r) { minLat = Math.min(minLat, q.lat); maxLat = Math.max(maxLat, q.lat); minLon = Math.min(minLon, q.lon); maxLon = Math.max(maxLon, q.lon); }
      feats.push({ ...fh, ring: r, minLat, maxLat, minLon, maxLon, name: el.tags.name, id: `${el.type}/${el.id}` });
    }
  }
  const pad = snapM / 111320;
  return samples.map((p) => {
    let best = null;
    for (const f of feats) {
      const padLon = pad / Math.max(0.1, Math.cos((p.lat * Math.PI) / 180));
      if (p.lat < f.minLat - pad || p.lat > f.maxLat + pad || p.lon < f.minLon - padLon || p.lon > f.maxLon + padLon) continue;
      let hit = f.ring.length > 2 && inRing(p, f.ring);
      if (!hit && snapM > 0) {
        for (let i = 1; i < f.ring.length && !hit; i++) hit = distToSegment(p, f.ring[i - 1], f.ring[i]) <= snapM;
      }
      if (hit && (!best || f.height > best.height)) best = f;
    }
    return best ? { height: best.height, kind: best.kind, source: best.source, id: best.id, name: best.name } : { height: 0 };
  });
}

/** Fetch features from Overpass (browser or Node 18+). */
export async function fetchObstructions(line, corridorM, url = OVERPASS_URL) {
  const body = new URLSearchParams({ data: overpassQuery(line, corridorM) });
  const res = await fetch(url, { method: 'POST', body });
  if (!res.ok) throw new Error(`Overpass: HTTP ${res.status}`);
  const json = await res.json();
  return json.elements ?? [];
}
