// Terrain heights from "Terrarium" encoded PNG tiles (Mapzen / Tilezen terrain tiles, AWS Open Data).
// height = R * 256 + G + B / 256 - 32768 metres. Tiles are Web Mercator, 256 px, zoom 0-15.

export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const TILE = 256;

export function decodeTerrarium(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

/** Global pixel coordinates of a point at zoom z. */
export function lonLatToPixel(lon, lat, z) {
  const scale = TILE * 2 ** z;
  const x = ((lon + 180) / 360) * scale;
  const s = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return { x, y };
}

/** Ground size of one pixel in metres at a latitude and zoom. */
export function pixelSizeM(lat, z) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/**
 * Elevation sampler.
 * @param {(z:number,x:number,y:number)=>Promise<Uint8ClampedArray>} loadTile returns RGBA pixels of one tile
 * @param {number} zoom
 */
export function makeSampler(loadTile, zoom = 12) {
  const cache = new Map();
  const n = 2 ** zoom;
  function tile(tx, ty) {
    tx = ((tx % n) + n) % n;
    const key = `${tx}/${ty}`;
    if (!cache.has(key)) cache.set(key, loadTile(zoom, tx, ty));
    return cache.get(key);
  }
  async function pixel(px, py) {
    const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
    const data = await tile(tx, ty);
    const ix = px - tx * TILE, iy = py - ty * TILE;
    const o = (iy * TILE + ix) * 4;
    return decodeTerrarium(data[o], data[o + 1], data[o + 2]);
  }
  /** Bilinear height at one point. */
  async function height(lat, lon) {
    const { x, y } = lonLatToPixel(lon, lat, zoom);
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5);
    const fx = x - 0.5 - x0, fy = y - 0.5 - y0;
    const [h00, h10, h01, h11] = await Promise.all([pixel(x0, y0), pixel(x0 + 1, y0), pixel(x0, y0 + 1), pixel(x0 + 1, y0 + 1)]);
    return h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy;
  }
  /** Heights for many points; tiles are fetched once each. */
  async function heights(points) {
    return Promise.all(points.map((p) => height(p.lat, p.lon)));
  }
  return { height, heights, zoom, tileCount: () => cache.size };
}

/** Browser tile loader: fetches a PNG and returns its RGBA pixels. */
export function browserTileLoader(urlTemplate = TERRARIUM_URL) {
  return async (z, x, y) => {
    const url = urlTemplate.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) throw new Error(`terrain tile ${z}/${x}/${y}: HTTP ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = new OffscreenCanvas(TILE, TILE);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    return ctx.getImageData(0, 0, TILE, TILE).data;
  };
}
