// Cuts the subject (the dish, the product) out of a photo with a small open model, for Windows and Linux.
// The Mac uses Apple's Vision framework instead (native/cutout.swift); both write the same kind of PNG.
// Take One runs this in its own process (see src/lib/server/cutoutPortable.ts), so the model never loads into the studio.
//
// usage: node cutout.mjs <engine folder> <model.onnx> <in-image> <out.png>
// Prints "<width> <height>" of the written PNG. Exit codes: 2 usage, 3 unreadable, 4 model error, 5 no subject found.
// A photo that already has a transparent background is written back unchanged (as PNG).
import { createRequire } from 'node:module'
import path from 'node:path'
import sharp from 'sharp'

const fail = (code, message) => { process.stderr.write(`${message}\n`); process.exit(code) }

const [engineDir, modelFile, input, output] = process.argv.slice(2)
if (!output) fail(2, 'usage: cutout.mjs <engine folder> <model.onnx> <in> <out.png>')

// The model sees a 320 × 320 picture, normalised the way it was trained (ImageNet mean and spread).
const SIZE = 320
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

let pixels, width, height, hasAlpha
try {
  const meta = await sharp(input).metadata()
  hasAlpha = !!meta.hasAlpha
  const { data, info } = await sharp(input).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  pixels = data; width = info.width; height = info.height
} catch (e) {
  fail(3, `can't read that image: ${e.message}`)
}

const raw = { raw: { width, height, channels: 4 } }

if (hasAlpha) {
  // Already cut out: some pixels are see-through.
  for (let i = 3; i < pixels.length; i += 4 * 7) {
    if (pixels[i] < 250) {
      await sharp(pixels, raw).png().toFile(output)
      process.stdout.write(`${width} ${height}\n`)
      process.exit(0)
    }
  }
}

let mask
try {
  const load = createRequire(path.join(path.resolve(engineDir), 'package.json'))
  const ort = load('onnxruntime-node')

  const small = await sharp(pixels, raw).removeAlpha().resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer()
  let max = 1e-6
  for (const v of small) if (v > max) max = v
  const plane = SIZE * SIZE
  const tensor = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) tensor[c * plane + i] = (small[i * 3 + c] / max - MEAN[c]) / STD[c]
  }

  const session = await ort.InferenceSession.create(modelFile)
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]) })
  const pred = result[session.outputNames[0]].data

  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < plane; i++) { if (pred[i] < lo) lo = pred[i]; if (pred[i] > hi) hi = pred[i] }
  const span = hi - lo || 1
  mask = Buffer.alloc(plane)
  let solid = 0
  for (let i = 0; i < plane; i++) {
    mask[i] = Math.round(((pred[i] - lo) / span) * 255)
    if (mask[i] > 127) solid++
  }
  // A mask with (almost) nothing in it means the model found no subject.
  if (hi - lo < 0.05 || solid < plane * 0.002) fail(5, 'no subject found')
} catch (e) {
  fail(4, `the cut-out model failed: ${e.message}`)
}

try {
  const alpha = await sharp(mask, { raw: { width: SIZE, height: SIZE, channels: 1 } })
    .resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).extractChannel(0).raw().toBuffer()
  if (alpha.length !== width * height) throw new Error(`mask is ${alpha.length} bytes, expected ${width * height}`)
  for (let i = 0; i < alpha.length; i++) pixels[i * 4 + 3] = alpha[i]
  await sharp(pixels, raw).png().toFile(output)
} catch (e) {
  fail(4, `couldn't write the cut-out: ${e.message}`)
}
process.stdout.write(`${width} ${height}\n`)
