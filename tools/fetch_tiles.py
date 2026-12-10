"""Test helper: download Terrarium tiles covering a path and save raw RGBA (256*256*4 bytes) for tools/check-path.mjs.
Usage: python3 tools/fetch_tiles.py OUTDIR ZOOM LAT1 LON1 LAT2 LON2"""
import io, math, os, sys, urllib.request
from PIL import Image
out, z = sys.argv[1], int(sys.argv[2])
lat1, lon1, lat2, lon2 = map(float, sys.argv[3:7])
def tile(lat, lon):
    s = math.sin(math.radians(lat)); n = 2 ** z
    return int((lon + 180) / 360 * n), int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n)
need = set()
for i in range(2001):
    f = i / 2000
    x, y = tile(lat1 + (lat2 - lat1) * f, lon1 + (lon2 - lon1) * f)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            need.add((x + dx, y + dy))
for x, y in sorted(need):
    p = os.path.join(out, f"{z}-{x}-{y}.rgba")
    if os.path.exists(p): continue
    url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
    data = urllib.request.urlopen(url, timeout=30).read()
    open(p, "wb").write(Image.open(io.BytesIO(data)).convert("RGBA").tobytes())
print(len(need), "tiles")
