"""Builds the Ducat icon everywhere it is used, from one definition.

The symbol is the Ducat "d": a round bowl with a stem that leans back and ends in a flat bar,
off-white on near-black. It is drawn here exactly as in the brand's ducat-symbol.svg.

    python3 brand/build-icon.py

Writes the brand SVGs, the web favicon and the mobile app icons, and prints the path that
web/src/ui/Icon.tsx and mobile/src/components/Mark.tsx repeat. The PNGs are drawn directly
(the path is flattened to polygons), so nothing needs installing.
"""
import os, re, struct, zlib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
INK, PAPER = (0x1E, 0x1E, 0x1B), (0xFD, 0xFD, 0xFD)

# The symbol as supplied, on its own 228 x 231 artboard: the outline, then the hole in the bowl.
SOURCE = (
    "M151.956 182.976L142.914 157.409C136.154 170.824 124.255 180.028 109.6 182.334"
    "C88.3358 185.683 67.3436 173.561 59.7795 153.539C52.2155 133.516 60.5339 110.426 79.3334 99.4874"
    "C92.661 91.8775 108.242 91.2257 122.344 97.9935L105.023 47H170.293L170.313 61.4278L130.31 61.4679"
    "C129.465 61.4679 127.967 62.1697 127.494 62.6911C126.931 63.3027 126.78 64.8567 126.88 66.1301"
    "L167.245 182.745L151.966 182.966L151.956 182.976Z"
    "M134.183 138.088C134.183 121.034 120.312 107.198 103.192 107.198"
    "C86.0727 107.198 72.2019 121.024 72.2019 138.088C72.2019 155.153 86.0727 168.979 103.192 168.979"
    "C120.312 168.979 134.183 155.153 134.183 138.088Z"
)
ARTBOARD = 231  # the symbol's height on its artboard sets how big it sits on a tile

def parse(d):
    """An SVG path of absolute M, L, H, V, C and Z commands, as a list of (command, points)."""
    out, pen = [], (0.0, 0.0)
    for cmd, args in re.findall(r"([MLHVCZ])([^MLHVCZ]*)", d):
        n = [float(v) for v in re.findall(r"-?\d*\.?\d+", args)]
        if cmd == "Z":
            out.append(("Z", []))
            continue
        step = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6}[cmd]
        for i in range(0, len(n), step):
            v = n[i:i + step]
            if cmd == "H": pts, kind = [(v[0], pen[1])], "L"
            elif cmd == "V": pts, kind = [(pen[0], v[0])], "L"
            else: pts, kind = list(zip(v[::2], v[1::2])), cmd
            out.append((kind, pts))
            pen = pts[-1]
    return out

def contours(path, steps=24):
    """The path as closed polygons, each curve cut into straight pieces."""
    polys, pen = [], None
    for cmd, pts in path:
        if cmd == "M":
            polys.append([pts[0]])
        elif cmd == "L":
            polys[-1].append(pts[0])
        elif cmd == "C":
            (x0, y0), (x1, y1), (x2, y2), (x3, y3) = pen, *pts
            for i in range(1, steps + 1):
                t = i / steps
                a, b, c, e = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
                polys[-1].append((a * x0 + b * x1 + c * x2 + e * x3, a * y0 + b * y1 + c * y2 + e * y3))
        if pts: pen = pts[-1]
    return polys

def fitted():
    """The symbol on a 240 grid, centred on (120, 120), the size it has on its own artboard."""
    path = parse(SOURCE)
    flat = [p for poly in contours(path) for p in poly]
    xs, ys = [x for x, _ in flat], [y for _, y in flat]
    cx, cy, k = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, 240 / ARTBOARD
    return [(cmd, [(120 + (x - cx) * k, 120 + (y - cy) * k) for x, y in pts]) for cmd, pts in path]

SYMBOL = fitted()
SHAPE = contours(SYMBOL)

def path_d(path):
    return "".join(cmd + " ".join(f"{x:.2f} {y:.2f}" for x, y in pts) for cmd, pts in path)

D = path_d(SYMBOL)

def hexcolor(c): return "#%02X%02X%02X" % c

def svg(tile, fg=PAPER, bg=INK):
    """tile: 'rounded', 'square' or None (the bare symbol, in currentColor)."""
    back = {"rounded": f'<rect width="240" height="240" rx="36" fill="{hexcolor(bg)}"/>',
            "square": f'<rect width="240" height="240" fill="{hexcolor(bg)}"/>', None: ""}[tile]
    fill = hexcolor(fg) if tile else "currentColor"
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">{back}<path fill="{fill}" fill-rule="evenodd" d="{D}"/></svg>\n'

def coverage(polys, size, sub=4):
    """How much of each pixel a shape covers, 0 to 1, as rows of floats. The polygons (in pixel units)
    are the contours of one shape, filled even-odd, so a contour inside another is a hole. Each pixel
    row is cut into `sub` slices and the exact left and right edges are found in each, so slanted and
    curved edges come out smooth."""
    rows = []
    for row in range(size):
        cover = [0.0] * size
        for j in range(sub):
            y = row + (j + 0.5) / sub
            hits = []
            for poly in polys:
                for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]):
                    if (y0 <= y < y1) or (y1 <= y < y0):
                        hits.append(x0 + (y - y0) * (x1 - x0) / (y1 - y0))
            hits.sort()
            for a, b in zip(hits[::2], hits[1::2]):
                a, b = max(0.0, a), min(float(size), b)
                for x in range(int(a), min(size, int(b) + 1)):
                    cover[x] += max(0.0, min(b, x + 1) - max(a, x)) / sub
        rows.append(cover)
    return rows

def png(path, size, scale=1.0, fg=PAPER, bg=INK):
    """A square PNG with the symbol centred. bg None leaves the background transparent.
    scale 1 gives the symbol the size it has on the tile; smaller leaves more room around it,
    and 0 leaves the symbol out."""
    alpha = bg is None
    under = bg or fg
    raw = bytearray()
    blank = bytes(under) + (b"\x00" if alpha else b"")
    k = size / 240 * scale
    polys = [[(size / 2 + (x - 120) * k, size / 2 + (y - 120) * k) for x, y in poly] for poly in SHAPE] if scale else None
    for cover in (coverage(polys, size) if polys else [None] * size):
        raw.append(0)
        if cover is None:
            raw += blank * size
            continue
        for c in cover:
            c = min(1.0, c)
            if c <= 0:
                raw += blank
            elif alpha:
                raw += bytes(fg) + bytes([round(255 * c)])
            else:
                raw += bytes(round(u + (f - u) * c) for f, u in zip(fg, under))
    chunk = lambda tag, data: struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    with open(path, "wb") as out:
        out.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6 if alpha else 2, 0, 0, 0))
                  + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))

def write(path, text):
    with open(os.path.join(ROOT, path), "w") as out: out.write(text)

# brand files
write("brand/ducat-icon.svg", svg("rounded"))
write("brand/ducat-icon-square.svg", svg("square"))
write("brand/ducat-symbol.svg", svg(None))

# web
write("web/public/favicon.svg", svg("rounded"))

# mobile (Expo). iOS masks the corners itself, so the icon is a full square with no transparency.
assets = os.path.join(ROOT, "mobile", "assets")
png(os.path.join(assets, "icon.png"), 1024)
png(os.path.join(assets, "favicon.png"), 48)
# Android crops an adaptive icon to the middle two thirds, so the symbol is drawn smaller there
png(os.path.join(assets, "android-icon-foreground.png"), 512, scale=2 / 3, bg=None)
png(os.path.join(assets, "android-icon-monochrome.png"), 432, scale=2 / 3, bg=None)
png(os.path.join(assets, "android-icon-background.png"), 512, scale=0)

print("symbol path (viewBox 0 0 240 240, fill-rule evenodd):")
print(D)
