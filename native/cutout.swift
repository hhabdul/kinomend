// Cuts the subject (the dish, the product) out of a photo with Apple's Vision framework, on this Mac.
// Kinomend compiles this once into data/bin and runs it per photo; see src/lib/server/finish.ts.
//
// usage: cutout <in-image> <out.png>
// Prints "<width> <height>" of the written PNG. Exit codes: 2 usage, 3 unreadable, 5 no subject found, 4/6 Vision errors.
// A photo that already has a transparent background is written back unchanged (as PNG).
import CoreImage
import Foundation
import ImageIO
import Vision

func fail(_ code: Int32, _ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(code)
}

let args = CommandLine.arguments
guard args.count == 3 else { fail(2, "usage: cutout <in> <out.png>") }
let inURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])

guard let source = CGImageSourceCreateWithURL(inURL as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail(3, "can't read that image") }
let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
let orientation = (props?[kCGImagePropertyOrientation] as? UInt32).flatMap(CGImagePropertyOrientation.init) ?? .up
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
let context = CIContext()

/// True when some pixel is see-through, i.e. the background was already removed.
func hasTransparency(_ img: CGImage) -> Bool {
  switch img.alphaInfo {
  case .none, .noneSkipFirst, .noneSkipLast: return false
  default: break
  }
  let w = img.width, h = img.height
  var data = [UInt8](repeating: 0, count: w * h * 4)
  guard let ctx = CGContext(data: &data, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: srgb,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  var i = 3
  while i < data.count { if data[i] < 250 { return true }; i += 4 * 7 }   // a sparse scan is plenty
  return false
}

var output: CIImage
if hasTransparency(image) {
  output = CIImage(cgImage: image).oriented(orientation)
} else {
  let request = VNGenerateForegroundInstanceMaskRequest()
  let handler = VNImageRequestHandler(cgImage: image, orientation: orientation)
  do { try handler.perform([request]) } catch { fail(4, "Vision failed: \(error.localizedDescription)") }
  guard let result = request.results?.first, !result.allInstances.isEmpty else { fail(5, "no subject found") }
  do {
    let buffer = try result.generateMaskedImage(ofInstances: result.allInstances, from: handler, croppedToInstancesExtent: false)
    output = CIImage(cvPixelBuffer: buffer)
  } catch { fail(6, "masking failed: \(error.localizedDescription)") }
}

do {
  try context.writePNGRepresentation(of: output, to: outURL, format: .RGBA8, colorSpace: srgb)
} catch { fail(6, "couldn't write the cutout: \(error.localizedDescription)") }
print("\(Int(output.extent.width)) \(Int(output.extent.height))")
