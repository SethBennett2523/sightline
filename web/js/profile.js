// Draws the path profile on a canvas: terrain (with earth bulge), clutter, the direct ray and Fresnel zone.

const COLORS = {
  terrain: '#8d7a5b', terrainEdge: '#5e4f38', wood: '#4f8a4b', building: '#7d7d86', other: '#9a6fb0',
  ray: '#1f6feb', fresnel: '#1f6feb', f60: 'rgba(31,111,235,0.10)', block: '#d1242f', grid: '#d8dee4', text: '#24292f',
};

export function drawProfile(canvas, result, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth, cssH = canvas.clientHeight;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const pts = result.points;
  const m = { l: 52, r: 14, t: 12, b: 30 };
  const W = cssW - m.l - m.r, H = cssH - m.t - m.b;
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) {
    lo = Math.min(lo, p.terrainTop, p.line - p.f1);
    hi = Math.max(hi, p.top, p.line + p.f1);
  }
  const pad = (hi - lo) * 0.06 + 1;
  lo -= pad; hi += pad;
  const D = result.D;
  const X = (d) => m.l + (d / D) * W;
  const Y = (h) => m.t + H - ((h - lo) / (hi - lo)) * H;

  // Grid and axes.
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = COLORS.text;
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  const yStep = niceStep((hi - lo) / 6);
  for (let h = Math.ceil(lo / yStep) * yStep; h <= hi; h += yStep) {
    ctx.beginPath(); ctx.moveTo(m.l, Y(h)); ctx.lineTo(m.l + W, Y(h)); ctx.stroke();
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(`${Math.round(h)} m`, m.l - 4, Y(h));
  }
  const xStep = niceStep(D / 1000 / 8) * 1000;
  for (let d = 0; d <= D + 1; d += xStep) {
    ctx.beginPath(); ctx.moveTo(X(d), m.t); ctx.lineTo(X(d), m.t + H); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(`${(d / 1000).toFixed(xStep < 1000 ? 1 : 0)} km`, X(d), m.t + H + 6);
  }

  // 60 % first Fresnel zone band (the part that should be clear).
  ctx.fillStyle = COLORS.f60;
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(p.d), Y(p.line - 0.6 * p.f1)));
  for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(X(pts[i].d), Y(pts[i].line + 0.6 * pts[i].f1));
  ctx.closePath(); ctx.fill();

  // Terrain.
  ctx.fillStyle = COLORS.terrain;
  ctx.beginPath(); ctx.moveTo(X(0), m.t + H);
  for (const p of pts) ctx.lineTo(X(p.d), Y(p.terrainTop));
  ctx.lineTo(X(D), m.t + H); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = COLORS.terrainEdge; ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(p.d), Y(p.terrainTop)));
  ctx.stroke();

  // Clutter as bars.
  const bw = Math.max(1, W / pts.length);
  pts.forEach((p, i) => {
    if (!p.clutter) return;
    const kind = opts.clutterKinds?.[i] ?? 'other';
    ctx.fillStyle = COLORS[kind] ?? COLORS.other;
    ctx.fillRect(X(p.d) - bw / 2, Y(p.top), bw, Y(p.terrainTop) - Y(p.top));
  });

  // Fresnel zone outline and the ray.
  ctx.setLineDash([4, 4]); ctx.strokeStyle = COLORS.fresnel; ctx.lineWidth = 1;
  for (const s of [1, -1]) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(p.d), Y(p.line + s * p.f1)));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = result.lineOfSight ? COLORS.ray : COLORS.block; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(X(0), Y(result.zA)); ctx.lineTo(X(D), Y(result.zB)); ctx.stroke();

  // Antenna masts.
  ctx.strokeStyle = COLORS.text; ctx.lineWidth = 2;
  for (const [d, g, z] of [[0, pts[0].terrainTop, result.zA], [D, pts[pts.length - 1].terrainTop, result.zB]]) {
    ctx.beginPath(); ctx.moveTo(X(d), Y(g)); ctx.lineTo(X(d), Y(z)); ctx.stroke();
  }
  ctx.fillStyle = COLORS.text; ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left'; ctx.fillText('A', X(0) + 4, Y(result.zA) - 2);
  ctx.textAlign = 'right'; ctx.fillText('B', X(D) - 4, Y(result.zB) - 2);

  // Diffraction edges.
  for (const e of result.edges) {
    const p = pts[e.index];
    ctx.fillStyle = COLORS.block;
    ctx.beginPath(); ctx.arc(X(p.d), Y(p.top), 4, 0, 2 * Math.PI); ctx.fill();
  }

  // Hover cursor.
  if (opts.hoverIndex != null) {
    const p = pts[opts.hoverIndex];
    ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X(p.d), m.t); ctx.lineTo(X(p.d), m.t + H); ctx.stroke();
  }
  return { X, Y, m, W, H, indexAt: (cssX) => Math.max(0, Math.min(pts.length - 1, Math.round(((cssX - m.l) / W) * (pts.length - 1)))) };
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
