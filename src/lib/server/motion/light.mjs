// Where the light comes from in a painted background, so the 3D shadows, the rim light on the character and the
// shadow colour all agree with the picture. Shared by the studio (Blender's sun) and the compositor (grade and tint).
//
// A background is painted, not rendered, so its sun is read the way a layout artist reads it: the brightest glow in
// the sky. A glow low in the sky (a sunset or a visible sun) means the light is IN FRONT of the camera: the scene is
// backlit, shadows run toward the viewer and both edges of the figure catch a rim. Otherwise the brighter side of the
// sky is the side the light comes from, from behind the camera, and shadows fall away from the viewer.
import sharp from 'sharp'

/** Sky band searched for the sun: the top share of the picture (a painted horizon sits near the middle). */
const SKY = 0.58
/**
 * A backlit scene: the glow is this much brighter than the sky as a whole AND than the sky straight above it (a
 * sunset darkens upward; a clear day sky lit from one side does not), and sits in the lower part of the sky.
 */
const BACKLIT_RATIO = 1.18, ABOVE_RATIO = 1.3
/**
 * ...and it is a local glow: this much brighter than its own row as a whole. A clear day sky brightening toward the
 * horizon, or a sunlit wall along it, is as bright across the whole row and is not a sun.
 */
const LOCAL_RATIO = 1.15
/** How far off the camera's axis the sun may sit (degrees). The picture is narrow, so this widens what it shows. */
export const SIDE_DEG = 32
/** Shadow length is kept readable: a sun lower than this throws shadows off the frame, higher ones look like noon. */
export const ELEVATION = { min: 28, max: 50 }

/** The light in a drawing prompt: the side the key light comes from, the same side Blender lights its toon from. */
export const lightWords = l => `light from the ${l.side < 0 ? 'left' : 'right'}`

const toLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

/**
 * Reads the light of a background plate.
 * @param {string | Buffer} input
 * @returns {Promise<{ back: boolean, side: number, sunAt: [number, number] | null, azimuth: number, elevation: number,
 *   sun: [number, number, number], sky: [number, number, number], shade: [number, number, number] }>}
 *   side: -1 (left) to 1 (right), where the light comes from. sunAt: the glow in picture fractions (backlit only).
 *   azimuth: degrees from straight into the picture toward the right (0 = sun ahead of the camera, ±180 = behind).
 *   sun / sky: sRGB colours of the glow and of the open sky. shade: the sRGB colour a shadow multiplies by.
 */
export async function plateLight(input) {
  const SW = 96
  const { data, info } = await sharp(input).removeAlpha().resize(SW, null, { kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height, skyH = Math.max(4, Math.round(h * SKY))
  const lum = new Float32Array(w * h)
  for (let p = 0; p < w * h; p++) lum[p] = 0.2126 * toLin(data[p * 3]) + 0.7152 * toLin(data[p * 3 + 1]) + 0.0722 * toLin(data[p * 3 + 2])
  // A soft glow, not one bright speck: blur before looking for the peak (box blur, twice, radius 3).
  const blur = src => {
    const r = 3, tmp = new Float32Array(w * h), out = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += src[y * w + xx]; n++ } } tmp[y * w + x] = s / n }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; n++ } } out[y * w + x] = s / n }
    return out
  }
  const soft = blur(blur(lum))
  let peak = -1, px = 0, py = 0
  for (let y = 0; y < skyH; y++) for (let x = 0; x < w; x++) if (soft[y * w + x] > peak) { peak = soft[y * w + x]; px = x; py = y }
  const sky = []
  for (let y = 0; y < skyH; y++) for (let x = 0; x < w; x++) sky.push(soft[y * w + x])
  sky.sort((a, b) => a - b)
  const median = sky[Math.floor(sky.length / 2)] || 1e-6
  const above = soft[Math.round(skyH * 0.08) * w + px] || 1e-6
  const row = Array.from(soft.subarray(py * w, (py + 1) * w)).sort((a, b) => a - b)
  const rowMedian = row[Math.floor(w / 2)] || 1e-6
  const back = peak / median > BACKLIT_RATIO && peak / above > ABOVE_RATIO && peak / rowMedian > LOCAL_RATIO && py > skyH * 0.35

  // Colours: the glow (brightest 2% of the sky band), the open sky (the top quarter), and the shade a shadow takes.
  const avg = sel => { const s = [0, 0, 0]; let n = 0; for (const p of sel) { for (let k = 0; k < 3; k++) s[k] += data[p * 3 + k]; n++ } return n ? s.map(v => Math.round(v / n)) : [128, 128, 128] }
  const order = Array.from({ length: w * skyH }, (_, p) => p).sort((a, b) => lum[b] - lum[a])
  const sun = avg(order.slice(0, Math.max(1, Math.round(order.length * 0.02))))
  const sky0 = avg(Array.from({ length: w * Math.max(1, Math.round(h * 0.25)) }, (_, p) => p))
  // Shadow: the open sky's hue (shadows are lit by the sky), darkened, never darker than 35% or a cast of the sun's own.
  const m = Math.max(...sky0, 1)
  const shade = sky0.map(v => Math.round(clamp(0.35 + 0.4 * (v / m), 0.35, 0.8) * 255))

  let side, azimuth, elevation, sunAt = null
  if (back) {
    side = clamp((px + 0.5) / w * 2 - 1, -1, 1)
    sunAt = [(px + 0.5) / w, (py + 0.5) / h]
    azimuth = side * SIDE_DEG
    // The higher the glow above the horizon, the higher the sun; a sunset sits at the low end.
    const height = clamp((skyH - py) / skyH, 0, 1)
    elevation = ELEVATION.min + (ELEVATION.max - ELEVATION.min) * Math.pow(height, 1.5)
  } else {
    // Front or side light: the brighter third of the sky is the light's side; the sun is behind the camera on that side.
    let l = 0, r = 0
    for (let y = 0; y < skyH; y++) for (let x = 0; x < w; x++) { if (x < w / 3) l += soft[y * w + x]; else if (x >= (2 * w) / 3) r += soft[y * w + x] }
    const d = (r - l) / Math.max(1e-6, r + l)
    side = Math.abs(d) < 0.03 ? -1 : clamp(d * 8, -1, 1) // no clear side: the house light comes from the left
    azimuth = Math.sign(side) * (180 - 55)
    elevation = 40
  }
  return { back, side: +side.toFixed(3), sunAt, azimuth: +azimuth.toFixed(1), elevation: +elevation.toFixed(1), sun, sky: sky0, shade }
}
