// Draws a piece's words (or its colour fill) into a PNG with the Mac's own type engine, so the editor's
// preview and the export show exactly the same picture. Reads one JSON job on stdin:
//   { "text": TextSpec } or { "fill": { color, color2?, angle } }, plus "out": "/path/file.png"
// and prints the picture's size as "W H".
import AppKit

struct Bg: Decodable { let color: String; let padX: Double; let padY: Double; let radius: Double }
struct Stroke: Decodable { let width: Double; let color: String }
struct TextSpec: Decodable {
  let text: String; let font: String; let weight: Int; let size: Double; let color: String; let align: String
  let line: Double; let tracking: Double; let width: Double; let caps: Bool; let bg: Bg?; let stroke: Stroke?
}
struct Fill: Decodable { let color: String; let color2: String?; let angle: Double }
struct Job: Decodable { let text: TextSpec?; let fill: Fill?; let out: String }

func rgb(_ hex: String) -> NSColor {
  var v: UInt64 = 0
  Scanner(string: String(hex.dropFirst())).scanHexInt64(&v)
  return NSColor(deviceRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}

/// NSFontManager weights (0–15) for CSS weights 100–900.
func managerWeight(_ w: Int) -> Int { [100: 2, 200: 3, 300: 4, 400: 5, 500: 6, 600: 8, 700: 9, 800: 10, 900: 11][w] ?? 5 }
func systemWeight(_ w: Int) -> NSFont.Weight {
  switch w { case ..<200: return .ultraLight; case ..<300: return .thin; case ..<400: return .light; case ..<500: return .regular
  case ..<600: return .medium; case ..<700: return .semibold; case ..<800: return .bold; case ..<900: return .heavy; default: return .black }
}

func font(_ family: String, _ weight: Int, _ size: CGFloat) -> NSFont {
  let system = NSFont.systemFont(ofSize: size, weight: systemWeight(weight))
  switch family {
  case "SF Pro": return system
  case "SF Pro Rounded", "New York":
    if let d = system.fontDescriptor.withDesign(family == "New York" ? .serif : .rounded), let f = NSFont(descriptor: d, size: size) { return f }
    return system
  default:
    // The family's upright face nearest the weight asked for.
    let want = managerWeight(weight)
    let members = (NSFontManager.shared.availableMembers(ofFontFamily: family) ?? []).compactMap { m -> (String, Int)? in
      guard m.count >= 4, let name = m[0] as? String, let w = m[2] as? Int, let traits = m[3] as? UInt else { return nil }
      return traits & NSFontTraitMask.italicFontMask.rawValue == 0 ? (name, w) : nil
    }
    if let best = members.min(by: { abs($0.1 - want) < abs($1.1 - want) }), let f = NSFont(name: best.0, size: size) { return f }
    return system
  }
}

func bitmap(_ w: Int, _ h: Int, _ draw: () -> Void) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: w, height: h)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current?.shouldAntialias = true
  draw()
  NSGraphicsContext.restoreGraphicsState()
  return rep
}

func drawText(_ s: TextSpec) -> NSBitmapImageRep {
  let size = CGFloat(s.size)
  let f = font(s.font, s.weight, size)
  let para = NSMutableParagraphStyle()
  para.alignment = s.align == "center" ? .center : s.align == "right" ? .right : .left
  para.lineBreakMode = .byWordWrapping
  let lh = size * CGFloat(s.line)
  para.minimumLineHeight = lh
  para.maximumLineHeight = lh
  let natural = f.ascender - f.descender
  var attrs: [NSAttributedString.Key: Any] = [.font: f, .foregroundColor: rgb(s.color), .paragraphStyle: para, .kern: CGFloat(s.tracking),
                                              .baselineOffset: max(0, (lh - natural) / 2)]
  let text = s.caps ? s.text.uppercased() : s.text
  let str = NSAttributedString(string: text, attributes: attrs)
  let limit = s.width > 0 ? CGFloat(s.width) : 100_000
  let r = str.boundingRect(with: NSSize(width: limit, height: 100_000), options: [.usesLineFragmentOrigin, .usesFontLeading])
  let tw = s.width > 0 ? CGFloat(s.width) : ceil(r.width)
  let th = ceil(max(r.height, lh))
  let sw = CGFloat(s.stroke?.width ?? 0)
  // Room for strokes and for letters that reach past their box (italics, script faces).
  let spill = ceil(size * 0.08) + sw
  let padX = CGFloat(s.bg?.padX ?? 0) + spill
  let padY = CGFloat(s.bg?.padY ?? 0) + spill
  let W = Int(ceil(tw + 2 * padX)), H = Int(ceil(th + 2 * padY))
  return bitmap(W, H) {
    if let bg = s.bg {
      let inset = spill
      let rect = NSRect(x: inset, y: inset, width: CGFloat(W) - 2 * inset, height: CGFloat(H) - 2 * inset)
      let rad = min(CGFloat(bg.radius), rect.height / 2, rect.width / 2)
      rgb(bg.color).setFill()
      NSBezierPath(roundedRect: rect, xRadius: rad, yRadius: rad).fill()
    }
    let box = NSRect(x: padX, y: padY, width: tw, height: th)
    if let st = s.stroke, st.width > 0 {
      attrs[.strokeWidth] = (st.width * 2 / s.size) * 100
      attrs[.strokeColor] = rgb(st.color)
      NSAttributedString(string: text, attributes: attrs).draw(with: box, options: [.usesLineFragmentOrigin, .usesFontLeading])
    }
    str.draw(with: box, options: [.usesLineFragmentOrigin, .usesFontLeading])
  }
}

func drawFill(_ f: Fill) -> NSBitmapImageRep {
  let n = f.color2 == nil ? 8 : 512
  return bitmap(n, n) {
    let rect = NSRect(x: 0, y: 0, width: n, height: n)
    if let c2 = f.color2 { NSGradient(starting: rgb(f.color), ending: rgb(c2))!.draw(in: rect, angle: CGFloat(90 - f.angle)) }  // CSS degrees: 90 = left to right, 180 = top to bottom
    else { rgb(f.color).setFill(); rect.fill() }
  }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let job = try? JSONDecoder().decode(Job.self, from: input) else { FileHandle.standardError.write("bad job\n".data(using: .utf8)!); exit(2) }
let rep: NSBitmapImageRep
if let t = job.text { rep = drawText(t) } else if let f = job.fill { rep = drawFill(f) } else { exit(2) }
guard let png = rep.representation(using: .png, properties: [:]) else { exit(3) }
do { try png.write(to: URL(fileURLWithPath: job.out)) } catch { FileHandle.standardError.write("\(error)\n".data(using: .utf8)!); exit(4) }
print("\(rep.pixelsWide) \(rep.pixelsHigh)")
