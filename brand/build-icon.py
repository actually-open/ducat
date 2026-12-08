"""Builds the Florin icon everywhere it is used, from one definition.

The mark is the double gamma: two nested right angles that make an F, white on black.
Its arms climb to the right and end in a point, so the letter also reads as a rising arrow.

    python3 brand/build-icon.py

Writes the brand SVGs, the web favicon, the mobile app icons and the phone app's tab bar
icons, and prints the points
that web/src/ui/Icon.tsx and mobile/src/components/Mark.tsx repeat. The PNGs are drawn
directly (the mark is two polygons), so nothing needs installing.
"""
import math, os, struct, zlib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
BLACK, WHITE = (0, 0, 0), (255, 255, 255)

WEIGHT = 24   # stroke weight on the 240 grid
RISE = 0.2    # how far the arms climb for each unit they travel right (about 11 degrees)
POINT = 24    # how far the top edge of an arm runs past its bottom edge: the arrow's point

def mark():
    """The two angles as polygons on a 240 grid, centred on (120, 120)."""
    w, p = WEIGHT, POINT
    outer = [(70, 50), (166 + p, 50), (166, 50 + w), (70 + w, 50 + w), (70 + w, 190), (70, 190)]
    inner = [(112, 104), (150 + p, 104), (150, 104 + w), (112 + w, 104 + w), (112 + w, 164), (112, 164)]
    # stems stay upright; everything else leans, by sliding each point up in proportion to its x
    lean = [[(x, y - RISE * x) for x, y in poly] for poly in (outer, inner)]
    xs = [x for poly in lean for x, _ in poly]
    ys = [y for poly in lean for _, y in poly]
    dx, dy = 120 - (min(xs) + max(xs)) / 2, 120 - (min(ys) + max(ys)) / 2
    return [[(round(x + dx, 1), round(y + dy, 1)) for x, y in poly] for poly in lean]

MARK = mark()

def hexcolor(c): return "#%02X%02X%02X" % c

def points(poly): return " ".join(f"{x:g},{y:g}" for x, y in poly)

def svg(tile, fg=WHITE, bg=BLACK):
    """tile: 'rounded', 'square' or None (the bare mark, in currentColor)."""
    back = {"rounded": f'<rect width="240" height="240" rx="36" fill="{hexcolor(bg)}"/>',
            "square": f'<rect width="240" height="240" fill="{hexcolor(bg)}"/>', None: ""}[tile]
    fill = hexcolor(fg) if tile else "currentColor"
    shapes = "".join(f'<polygon points="{points(poly)}"/>' for poly in MARK)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">{back}<g fill="{fill}">{shapes}</g></svg>\n'

def coverage(polys, size, sub=4):
    """How much of each pixel a set of polygons (in pixel units) covers, 0 to 1, as rows of floats.
    Each pixel row is cut into `sub` slices; in each slice the exact left and right edges are found
    and overlapping polygons are merged, so slanted edges come out smooth and joins are not doubled."""
    rows = []
    for row in range(size):
        cover = [0.0] * size
        for j in range(sub):
            y = row + (j + 0.5) / sub
            spans = []
            for poly in polys:
                hits = []
                for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]):
                    if (y0 <= y < y1) or (y1 <= y < y0):
                        hits.append(x0 + (y - y0) * (x1 - x0) / (y1 - y0))
                hits.sort()
                spans += zip(hits[::2], hits[1::2])
            spans.sort()
            merged = []
            for a, b in spans:
                if merged and a <= merged[-1][1]: merged[-1][1] = max(merged[-1][1], b)
                else: merged.append([a, b])
            for a, b in merged:
                a, b = max(0.0, a), min(float(size), b)
                for x in range(int(a), min(size, int(b) + 1)):
                    cover[x] += max(0.0, min(b, x + 1) - max(a, x)) / sub
        rows.append(cover)
    return rows

def png(path, size, scale=1.0, fg=WHITE, bg=BLACK, polys=None):
    """A square PNG with the mark centred. bg None leaves the background transparent.
    scale 1 gives the mark the size it has on the tile; smaller leaves more room around it,
    and 0 leaves the mark out. polys, in pixel units, are drawn instead of the mark."""
    alpha = bg is None
    under = bg or fg
    raw = bytearray()
    blank = bytes(under) + (b"\x00" if alpha else b"")
    if polys is None and scale:
        k = size / 240 * scale
        polys = [[(size / 2 + (x - 120) * k, size / 2 + (y - 120) * k) for x, y in poly] for poly in MARK]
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

# ---- tab bar icons -----------------------------------------------------------
# Drawn like the mark: straight strokes, square ends, sharp corners, and a line that climbs to the
# right. Each icon is a list of strokes on a 24 grid: (points, closed).

STROKE = 2.0

def ring(cx, cy, r, n=40):
    return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]

TAB_ICONS = {
    "home": [([(4, 20), (4, 11.5), (20, 6), (20, 20)], True), ([(10, 20), (10, 15), (14, 15), (14, 20)], False)],
    "review": [([(4, 7), (20, 7)], False), ([(4, 12), (20, 12)], False), ([(4, 17), (12, 17)], False),
               ([(15, 17), (17, 19), (20.5, 15)], False)],
    "proposals": [([(5, 5), (19, 5), (19, 19), (5, 19)], True), ([(9, 15), (15, 9)], False),
                  ([(10.5, 9), (15, 9), (15, 13.5)], False)],
    "settings": [([(12, 3), (19.8, 7.5), (19.8, 16.5), (12, 21), (4.2, 16.5), (4.2, 7.5)], True), (ring(12, 12, 3), True)],
}

def outline(points, closed, width=STROKE):
    """The polygons that fill a stroked line: a rectangle for each segment, a wedge that squares off
    each corner to a point, and half a stroke of extra length on each open end."""
    h = width / 2
    n = len(points)
    polys = []
    segments = [(points[i], points[(i + 1) % n]) for i in range(n if closed else n - 1)]
    for i, ((x0, y0), (x1, y1)) in enumerate(segments):
        length = math.hypot(x1 - x0, y1 - y0)
        ux, uy = (x1 - x0) / length, (y1 - y0) / length
        if not closed and i == 0: x0, y0 = x0 - ux * h, y0 - uy * h
        if not closed and i == len(segments) - 1: x1, y1 = x1 + ux * h, y1 + uy * h
        px, py = -uy * h, ux * h
        polys.append([(x0 + px, y0 + py), (x1 + px, y1 + py), (x1 - px, y1 - py), (x0 - px, y0 - py)])
    for i in (range(n) if closed else range(1, n - 1)):
        (ax, ay), (vx, vy), (bx, by) = points[i - 1], points[i], points[(i + 1) % n]
        la, lb = math.hypot(vx - ax, vy - ay), math.hypot(bx - vx, by - vy)
        ux, uy, wx, wy = (vx - ax) / la, (vy - ay) / la, (bx - vx) / lb, (by - vy) / lb
        cross = ux * wy - uy * wx
        if abs(cross) < 1e-9: continue
        side = -1 if cross > 0 else 1            # the outside of the turn
        p1 = (vx + side * -uy * h, vy + side * ux * h)
        p2 = (vx + side * -wy * h, vy + side * wx * h)
        t = ((p2[0] - p1[0]) * wy - (p2[1] - p1[1]) * wx) / cross
        tip = (p1[0] + ux * t, p1[1] + uy * t)
        polys.append([(vx, vy), p1, tip, p2])
    return polys

def tab_icon(name, path_base, points=26):
    """One icon at 1x, 2x and 3x, white on clear: the tab bar tints it."""
    for times in (1, 2, 3):
        size = points * times
        k = size / 24
        polys = [[(x * k, y * k) for x, y in poly] for line, closed in TAB_ICONS[name] for poly in outline(line, closed)]
        png(f"{path_base}{'' if times == 1 else f'@{times}x'}.png", size, bg=None, polys=polys)

def write(path, text):
    with open(os.path.join(ROOT, path), "w") as out: out.write(text)

# brand files
write("brand/florin-icon.svg", svg("rounded"))
write("brand/florin-icon-square.svg", svg("square"))
write("brand/florin-mark.svg", svg(None))

# web
write("web/public/favicon.svg", svg("rounded"))

# mobile (Expo). iOS masks the corners itself, so the icon is a full square with no transparency.
assets = os.path.join(ROOT, "mobile", "assets")
png(os.path.join(assets, "icon.png"), 1024)
png(os.path.join(assets, "favicon.png"), 48)
# Android crops an adaptive icon to the middle two thirds, so the mark is drawn smaller there
png(os.path.join(assets, "android-icon-foreground.png"), 512, scale=2 / 3, bg=None)
png(os.path.join(assets, "android-icon-monochrome.png"), 432, scale=2 / 3, bg=None)
png(os.path.join(assets, "android-icon-background.png"), 512, scale=0)

# the phone app's tab bar
os.makedirs(os.path.join(assets, "tabs"), exist_ok=True)
for name in TAB_ICONS: tab_icon(name, os.path.join(assets, "tabs", name))

print("mark polygons (viewBox 0 0 240 240):")
for poly in MARK: print("  " + points(poly))
