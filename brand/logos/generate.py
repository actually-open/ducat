import math, os, sys
OUT = sys.argv[1]
BG, FG = "#1E1E1B", "#FDFDFB"
T = 15.0            # stroke weight on a 240 grid
K = 0.345           # lean: x gained per unit of y, the same backward lean as the reference
HW = T / math.cos(math.atan(K)) / 2

def f(n): return f"{n:.2f}".rstrip("0").rstrip(".")
def stem(xt, yt, yb, k=K, hw=HW):
    xb = xt + k * (yb - yt)
    pts = [(xt - hw, yt), (xt + hw, yt), (xb + hw, yb), (xb - hw, yb)]
    return '<polygon points="' + " ".join(f"{f(x)},{f(y)}" for x, y in pts) + '"/>'
def bar(x1, x2, yc): return f'<rect x="{f(x1)}" y="{f(yc - T/2)}" width="{f(x2 - x1)}" height="{f(T)}"/>'
def ring(cx, cy, r): return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(r)}" fill="none" stroke="currentColor" stroke-width="{f(T)}"/>'
def at(xt, yt, y, k=K): return xt + k * (y - yt)

marks = {}
groups = {}  # mark name -> row on the preview sheet

# 1. Digamma: the archaic Greek letter that became F, with the reference's lean
xt, yt, yb = 86, 54, 186
marks["1-digamma"] = ("Digamma", [stem(xt, yt, yb), bar(xt - HW, 174, yt + T/2), bar(at(xt, yt, 113.5), 152, 113.5)])

# 2. Phi-F: a phi (the Greek f sound) whose stem carries the F's top arm
cx, cy, r = 112, 140, 32
yt, yb = 46, 194
xt = cx - K * (cy - yt)
marks["2-phi-f"] = ("Phi F", [ring(cx, cy, r), stem(xt, yt, yb), bar(xt - HW, 164, yt + T/2)])

# 3. Florin sign: the currency's own symbol, drawn in one weight
marks["3-florin-sign"] = ("Florin sign", [
    f'<path d="M172 80 C172 52 139.6 46 132 78 L112 162 C104.4 194 72 188 68 160" fill="none" stroke="currentColor" stroke-width="{f(T)}"/>',
    bar(92, 166, 110)])

# 4. Double gamma: "digamma" means two gammas, so the F is literally two of them
marks["4-double-gamma"] = ("Double gamma", [
    f'<rect x="76" y="54" width="{f(T)}" height="132"/>', bar(76, 172, 54 + T/2),
    f'<rect x="108" y="104" width="{f(T)}" height="50"/>', bar(108, 156, 104 + T/2)])

# 5. Upright phi-F: the same idea as 2, standing straight
cx, cy, r = 110, 138, 33
marks["5-phi-f-upright"] = ("Phi F, upright", [ring(cx, cy, r), f'<rect x="{f(cx - T/2)}" y="46" width="{f(T)}" height="148"/>', bar(cx - T/2, 170, 46 + T/2)])


for name in list(marks): groups[name] = "Letterforms"

# ---------------------------------------------------------------- helpers for the later sets
def stroke(d, w=T, join="miter", cap="butt", extra=""):
    return f'<path d="{d}" fill="none" stroke="currentColor" stroke-width="{f(w)}" stroke-linejoin="{join}" stroke-linecap="{cap}"{extra}/>'
def circle(cx, cy, r, w=T, extra=""):
    return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(r)}" fill="none" stroke="currentColor" stroke-width="{f(w)}"{extra}/>'
def disc(cx, cy, r): return f'<circle cx="{f(cx)}" cy="{f(cy)}" r="{f(r)}"/>'
def florin(cx, cy, s, w=T, crossbar=True):
    """The florin sign (an integral sign when crossbar is off), scaled by s and centred on cx, cy."""
    P = lambda x, y: f"{f(cx + s * (x - 120))} {f(cy + s * (y - 120))}"
    d = f"M{P(172, 80)} C{P(172, 52)} {P(139.6, 46)} {P(132, 78)} L{P(112, 162)} C{P(104.4, 194)} {P(72, 188)} {P(68, 160)}"
    out = [stroke(d, w)]
    if crossbar:
        out.append(f'<rect x="{f(cx + s * (92 - 120))}" y="{f(cy + s * (110 - 120) - w / 2)}" width="{f(s * 74)}" height="{f(w)}"/>')
    return out
def digamma(xt, yt, yb, top, mid, midy):
    return [stem(xt, yt, yb), bar(xt - HW, top, yt + T/2), bar(at(xt, yt, midy), mid, midy)]
def knockout(shape, holes, key):
    """shape with holes cut out of it, so the tile shows through."""
    return [f'<mask id="{key}"><rect width="240" height="240" fill="#fff"/><g fill="#000" color="#000">{"".join(holes)}</g></mask>'
            f'<g mask="url(#{key})">{shape}</g>']
def coin(name, title, body): marks[name] = (title, body); groups[name] = "Coins"
def maths(name, title, body): marks[name] = (title, body); groups[name] = "Mathematical"

# ---------------------------------------------------------------- coins
# 6. A coin with the leaning F struck on it
coin("6-coin-f", "Coin F", [circle(120, 120, 78)] + digamma(101, 77, 165, 152, 145, 119))

# 7. The same coin, solid: the F is cut out of the disc
coin("7-solid-coin", "Solid coin", knockout(disc(120, 120, 84), digamma(99, 70, 172, 158, 149, 119), "k7"))

# 8. A milled edge around the florin sign
coin("8-milled-coin", "Milled edge", [circle(120, 120, 81, 13, ' stroke-dasharray="5.4 5.2"')] + florin(120, 120, 0.66, 13))

# 9. The F drawn as chords of the coin: stem and top arm run out to the rim
h = math.sqrt(80**2 - 22**2)
coin("9-inscribed-f", "Inscribed F", [circle(120, 120, 80),
    f'<rect x="{f(98 - T/2)}" y="{f(120 - h)}" width="{f(T)}" height="{f(2 * h)}"/>',
    bar(98, 120 + math.sqrt(80**2 - 34**2), 86), bar(98, 158, 128)])

# 10. The lily of Florence, which the gold florin carried on its face
half = ('<path d="M110 134 C104 108 92 92 74 90 C62 90 56 104 64 114 C66 104 76 102 84 108 C94 116 98 126 100 134 Z"/>'
        '<path d="M108 146 C106 158 100 166 90 170 C94 160 98 154 98 146 Z"/>')
lily = ('<path d="M120 52 C134 72 137 100 120 138 C103 100 106 72 120 52 Z"/>'
        '<rect x="96" y="134" width="48" height="12" rx="3"/>'
        '<path d="M120 146 C127 156 127 166 120 180 C113 166 113 156 120 146 Z"/>'
        + half + f'<g transform="translate(240,0) scale(-1,1)">{half}</g>')
coin("10-lily-coin", "Florentine lily", [circle(120, 120, 80, 12),
    f'<g transform="translate(120,120) scale(0.86) translate(-120,-116)">{lily}</g>'])

# ---------------------------------------------------------------- mathematical
# 11. The closed-path integral: an integral sign carrying a coin. The reference is a
#     derivative sign, so this is its opposite number.
maths("11-contour-integral", "Contour integral", florin(121, 120, 1.0, T, crossbar=False) + [circle(122, 120, 29)])

# 12. An F whose arms are an equals sign: both sides of every entry are equal
maths("12-balanced-f", "Balanced F", [f'<rect x="72" y="54" width="{f(T)}" height="132"/>', bar(102, 170, 61.5), bar(102, 170, 109.5)])

# 13. A root sign whose bar is the F's top arm
x118 = 84 + (174 - 118) / (174 - 61.5) * 32
maths("13-root-f", "Root F", [stroke("M62 126 L84 174 L116 61.5 L184 61.5"), bar(x118 - 3, 160, 118)])

# 14. Phi as mathematicians write it, the golden ratio, in one stroke
maths("14-golden-phi", "Golden phi", [stroke("M84.8 80.4 A46 46 0 1 0 166 110 A23 50 0 0 0 120 110 L120 194")])

# 15. f of a coin
maths("15-function", "f of a coin", florin(78, 120, 0.82, 13)
      + [stroke("M146 72 Q124 120 146 168", 13), stroke("M196 72 Q218 120 196 168", 13), disc(171, 120, 11)])

# 16. Blackboard-bold F, the way a field is written
W16 = 11
maths("16-field-f", "Blackboard F", [
    f'<rect x="76" y="59.5" width="26" height="121" fill="none" stroke="currentColor" stroke-width="{W16}"/>',
    f'<rect x="{f(76 - W16/2)}" y="{f(59.5 - W16/2)}" width="{f(96 + W16/2)}" height="{W16}"/>',
    f'<rect x="102" y="{f(116 - W16/2)}" width="52" height="{W16}"/>'])

# ---------------------------------------------------------------- milled edge
# The reeded rim of 8 around each F. (Not around the florin sign: an italic f
# inside a coin is how Filecoin draws its mark.)
RIM = circle(120, 120, 81, 13, ' stroke-dasharray="5.4 5.2"')
def milled(name, title, body): marks[name] = (title, [RIM] + body); groups[name] = "Milled edge"
def box(x, y, w, h): return f'<rect x="{f(x)}" y="{f(y)}" width="{f(w)}" height="{f(h)}"/>'

# 17. The leaning F of 1
milled("17-milled-f", "Leaning F", digamma(102, 80, 162, 150, 143, 119))

# 18. A plain upright F
milled("18-milled-upright", "Upright F", [box(94, 78, T, 84), bar(94, 148, 85.5), bar(94, 139, 119)])

# 19. The phi F of 2: ring, leaning stem, flag. A lighter stroke keeps the ring open at this size.
W19 = 11
hw19 = W19 / math.cos(math.atan(K)) / 2
cx, cy, yt, yb = 118, 134, 72, 171
xt = cx - K * (cy - yt)
milled("19-milled-phi-f", "Phi F", [circle(cx, cy, 24, W19), stem(xt, yt, yb, K, hw19), box(xt - hw19, yt, 150 - (xt - hw19), W19)])

# 20. The upright phi F of 5
milled("20-milled-phi-upright", "Phi F, upright", [circle(115, 135, 24, W19), box(115 - W19/2, 72, W19, 100), box(115 - W19/2, 72, 37 + W19/2, W19)])

# 21. The balanced F of 12: a stem and an equals sign
milled("21-milled-balanced", "Balanced F", [box(86, 78, T, 84), bar(111, 154, 85.5), bar(111, 154, 115.5)])

# 22. The root F of 13
x116 = 97 + (152 - 116) / (152 - 83.5) * 21
milled("22-milled-root", "Root F", [stroke("M83 120 L97 152 L118 83.5 L158 83.5"), bar(x116 - 3, 147, 116)])

# 23. The blackboard F of 16
W23 = 10
milled("23-milled-blackboard", "Blackboard F", [
    f'<rect x="92" y="81" width="20" height="78" fill="none" stroke="currentColor" stroke-width="{W23}"/>',
    box(87, 76, 65, W23), box(112, 111, 30, W23)])

# 24. A solid coin inside the rim, with the leaning F cut out of it
marks["24-milled-solid"] = ("Solid, leaning F", [RIM] + knockout(disc(120, 120, 62), digamma(104, 84, 158, 147, 141, 119), "k24"))
groups["24-milled-solid"] = "Milled edge"

# 25. The same with an upright F
marks["25-milled-solid-upright"] = ("Solid, upright F", [RIM] + knockout(disc(120, 120, 62), [box(97, 84, T, 74), bar(97, 146, 91.5), bar(97, 138, 121)], "k25"))
groups["25-milled-solid-upright"] = "Milled edge"

# ---------------------------------------------------------------- mathematical coins
def mcoin(name, title, body): marks[name] = (title, body); groups[name] = "Mathematical coins"
def reeded(cx, cy, r, w, teeth):
    period = 2 * math.pi * r / teeth
    return circle(cx, cy, r, w, f' stroke-dasharray="{f(period * 0.52)} {f(period * 0.48)}"')
def beads(n, r, dot, cx=120, cy=120):
    return "".join(disc(cx + r * math.sin(2 * math.pi * i / n), cy - r * math.cos(2 * math.pi * i / n), dot) for i in range(n))

# 26. The contour integral of 11, with the milled coin as its closed path.
#     (In calculus F is the usual name for an integral, so the sign stands for the letter.)
mcoin("26-contour-coin", "Contour coin", [reeded(122, 120, 45, 12, 28)] + florin(121, 120, 1.08, T, crossbar=False))

# 27. The phi F of 2 with the milled coin as its ring
cx, cy, yt, yb = 113, 136, 44, 198
xt = cx - K * (cy - yt)
mcoin("27-phi-coin", "Phi coin", [reeded(cx, cy, 48, 12, 30), stem(xt, yt, yb), bar(xt - HW, 166, yt + T/2)])

# 28. The same, upright: a capital phi carrying the F's arm
mcoin("28-phi-coin-upright", "Phi coin, upright", [reeded(112, 136, 48, 12, 30), box(112 - T/2, 44, T, 154), bar(112 - T/2, 170, 51.5)])

# 29. F prime: the derivative, which is what the reference's own sign means
mcoin("29-f-prime", "F prime", [RIM] + digamma(94, 82, 162, 140, 134, 120) + [stroke("M162 76 L154 100", 10)])

# 30. The golden ratio's phi on a milled coin
mcoin("30-phi-on-coin", "Golden phi coin", [RIM, stroke("M97 88.7 A30 30 0 1 0 150 108 A15 33 0 0 0 120 108 L120 166", 13)])

# 31. Roots of unity: the rim is 24 points evenly spaced on a circle, which is also how a coin is beaded
mcoin("31-roots-of-unity", "Roots of unity", [beads(24, 81, 5.5)] + digamma(102, 80, 162, 150, 143, 119))

# 32. The F as points of a lattice, inside the same beaded rim
grid = [(0, r) for r in range(5)] + [(1, 0), (2, 0), (1, 2)]
mcoin("32-lattice-f", "Lattice F", [beads(24, 81, 5.5)] + [disc(100 + 20 * c, 80 + 20 * r, 6.8) for c, r in grid])

# 33. A graduated rim, like a dial or a protractor: sixty divisions, every fifth one long
ticks = []
for i in range(60):
    a = 2 * math.pi * i / 60
    r1 = 71 if i % 5 == 0 else 78
    ticks.append(f'<line x1="{f(120 + r1 * math.sin(a))}" y1="{f(120 - r1 * math.cos(a))}" x2="{f(120 + 87 * math.sin(a))}" y2="{f(120 - 87 * math.cos(a))}" stroke="currentColor" stroke-width="{4.5 if i % 5 == 0 else 3.5}"/>')
mcoin("33-graduated-rim", "Graduated rim", ["".join(ticks)] + digamma(103, 84, 158, 147, 141, 120))

def svg(body, dark=True, tile=True, size=240):
    bg, fg = (BG, FG) if dark else (FG, BG)
    rect = f'<rect width="240" height="240" rx="36" fill="{bg}"/>' if tile else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="{size}" height="{size}">{rect}'
            f'<g fill="{fg}" color="{fg}">{"".join(body)}</g></svg>\n')

for name, (_, body) in marks.items():
    open(os.path.join(OUT, f"florin-{name}.svg"), "w").write(svg(body))
    open(os.path.join(OUT, f"florin-{name}-light.svg"), "w").write(svg(body, dark=False))
    open(os.path.join(OUT, f"florin-{name}-glyph.svg"), "w").write(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><g fill="currentColor" color="currentColor">{"".join(body)}</g></svg>\n')

# preview sheets: a row (or more) per group
def cell(i, name, title, body):
    g = "".join(body)
    # every copy on the sheet needs its own mask id
    inst = lambda tag: g.replace('id="k', f'id="{tag}{i}k').replace('url(#k', f'url(#{tag}{i}k')
    return (
        f'<rect width="240" height="240" rx="36" fill="{BG}"/><g fill="{FG}" color="{FG}">{inst("a")}</g>'
        f'<text x="0" y="272" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#55554F">{name.split("-")[0]}. {title}</text>'
        f'<g transform="translate(0,292) scale(0.2)"><rect width="240" height="240" rx="36" fill="{BG}"/><g fill="{FG}" color="{FG}">{inst("b")}</g></g>'
        f'<g transform="translate(60,304) scale(0.1)"><rect width="240" height="240" rx="36" fill="{BG}"/><g fill="{FG}" color="{FG}">{inst("c")}</g></g>'
        f'<g transform="translate(96,292) scale(0.2)"><rect x="2" y="2" width="236" height="236" rx="36" fill="{FG}" stroke="#D9D8D0" stroke-width="5"/><g fill="{BG}" color="{BG}">{inst("d")}</g></g>'
        f'<g transform="translate(0,366) scale(0.2)"><g fill="{BG}" color="{BG}">{inst("e")}</g></g>'
        f'<text x="50" y="400" font-family="Georgia, serif" font-size="30" fill="{BG}">Florin</text>')

def sheet(filename, only=None, per_row=6):
    rows = []  # (label or None, names)
    by_group = {}
    for name in marks:
        if only is None or groups[name] in only: by_group.setdefault(groups[name], []).append(name)
    for group, names in by_group.items():
        for k in range(0, len(names), per_row): rows.append((group if k == 0 else None, names[k:k + per_row]))
    ROW = 480
    W, H = max(len(names) for _, names in rows) * 280 + 40, len(rows) * ROW + 30
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}"><rect width="{W}" height="{H}" fill="#F4F3EE"/>']
    n = 0
    for r, (label, names) in enumerate(rows):
        y = 30 + r * ROW
        if label:
            out.append(f'<text x="40" y="{y + 18}" font-family="Helvetica, Arial, sans-serif" font-size="13" letter-spacing="1.5" fill="#8A897F">{label.upper()}</text>')
        for c, name in enumerate(names):
            title, body = marks[name]
            out.append(f'<g transform="translate({40 + c * 280},{y + 36})">{cell(n, name, title, body)}</g>')
            n += 1
    out.append("</svg>")
    open(os.path.join(OUT, filename), "w").write("".join(out))

sheet("preview.svg")
sheet("preview-milled.svg", only={"Milled edge"}, per_row=5)
sheet("preview-math-coins.svg", only={"Mathematical coins"}, per_row=4)
