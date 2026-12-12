// Renders mobile/assets/splash.png: the welcome painting with its shades and the white Ducat lockup centred.
// swift brand/build-splash.swift mobile/assets/welcome.jpg <mark.svg with a #F7F7F5 tile and #1E1E1B symbol> <LibreBaskerville_500Medium.ttf> mobile/assets/splash.png
import AppKit
// Renders mobile/assets/splash.png: the welcome painting with its shades and the white Ducat lockup centred.
// swift brand/build-splash.swift mobile/assets/welcome.jpg <mark.svg with a #F7F7F5 tile and #1E1E1B symbol> <LibreBaskerville_500Medium.ttf> mobile/assets/splash.png
import CoreText
// Renders mobile/assets/splash.png: the welcome painting with its shades and the white Ducat lockup centred.
// swift brand/build-splash.swift mobile/assets/welcome.jpg <mark.svg with a #F7F7F5 tile and #1E1E1B symbol> <LibreBaskerville_500Medium.ttf> mobile/assets/splash.png
let a = CommandLine.arguments
let painting = NSImage(contentsOfFile: a[1])!, mark = NSImage(contentsOfFile: a[2])!
let fontURL = URL(fileURLWithPath: a[3]); let out = a[4]
CTFontManagerRegisterFontsForURL(fontURL as CFURL, .process, nil)
let W = 1290.0, H = 2796.0, S = 3.0
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(W), pixelsHigh: Int(H), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
rep.size = NSSize(width: W, height: H)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ink = NSColor(red: 0x1E/255, green: 0x1E/255, blue: 0x1B/255, alpha: 1)
ink.setFill(); NSRect(x: 0, y: 0, width: W, height: H).fill()
// cover
let ps = painting.size; let k = max(W/ps.width, H/ps.height)
let dw = ps.width*k, dh = ps.height*k
painting.draw(in: NSRect(x: (W-dw)/2, y: (H-dh)/2, width: dw, height: dh))
// shades, as on the welcome screen (y is flipped: 0 is the bottom)
func shade(_ r: NSRect, _ topToBottom: [CGFloat]) {
  let cols = topToBottom.reversed().map { ink.withAlphaComponent($0) }
  NSGradient(colors: Array(cols))!.draw(in: r, angle: 90)
}
shade(NSRect(x: 0, y: H - 240*S, width: W, height: 240*S), [0.55, 0.2, 0])
shade(NSRect(x: 0, y: 0, width: W, height: H*0.62), [0, 0.45, 0.85])
// lockup: tile, 12pt gap, name in the serif at 30pt, centred
let font = NSFont(name: "LibreBaskerville-Medium", size: 30*S) ?? NSFont(name: "Libre Baskerville Medium", size: 30*S)!
let name = NSAttributedString(string: "Ducat", attributes: [.font: font, .foregroundColor: NSColor(red: 0xF7/255, green: 0xF7/255, blue: 0xF5/255, alpha: 1)])
let tile = 44*S, gap = 12*S, ts = name.size()
let total = tile + gap + ts.width; let x0 = (W-total)/2
mark.draw(in: NSRect(x: x0, y: (H-tile)/2, width: tile, height: tile))
name.draw(at: NSPoint(x: x0 + tile + gap, y: (H-ts.height)/2 - font.descender*0.0))
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("font:", font.fontName)
