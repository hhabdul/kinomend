import 'server-only'
import sharp from 'sharp'

/**
 * The photo pass's checks: how much an AI "make it a real photo" pass moved a render, lining the result back up
 * with the render, and pasting the parts that must stay exact (labels, logos, text) back from the render.
 *
 * Image models redraw the whole frame, so a photo pass is never pixel-exact: the crop and size shift a little and
 * small text gets rewritten. These functions measure that, undo the shift and keep marked areas exact.
 */

export type Raw = { data: Uint8Array; width: number; height: number; channels: number }
export type Fidelity = {
  /** Share of the render's strongest outlines still within 2 px in the result (1 = layout untouched). */
  edgesKept: number
  /** Share of the result's strongest outlines that weren't in the render. */
  edgesNew: number
  /** Mean structural similarity of 16-px blocks of brightness. */
  ssim: number
  /** Difference of the mean CIELAB colour (L, a and b differences added). */
  colourShift: number
}

/** The bar a photo pass must clear to count as "the same picture, photographed". */
export const PASS = { edgesKept: 0.9, ssim: 0.75 }
/** Below this share of outlines kept, the AI redrew the scene instead of photographing it. */
export const REDRAWN = 0.6
export const passes = (f: Fidelity) => f.edgesKept >= PASS.edgesKept && f.ssim >= PASS.ssim
/** Ranks tries: layout first, structure second. */
export const score = (f: Fidelity) => f.edgesKept + 0.5 * f.ssim
/** The try to keep: one that passed beats one that didn't, then the closest to the render. */
export const pickBest = <T extends { fidelity: Fidelity }>(tries: T[]): T | undefined =>
  [...tries].sort((a, b) => Number(passes(b.fidelity)) - Number(passes(a.fidelity)) || score(b.fidelity) - score(a.fidelity))[0]
/** What missed the bar, in words ('' when it passed). */
export function shortfall(f: Fidelity): string {
  const why: string[] = []
  if (f.edgesKept < PASS.edgesKept) why.push(`${Math.round(f.edgesKept * 100)}% of the outlines in place, under ${PASS.edgesKept * 100}%`)
  if (f.ssim < PASS.ssim) why.push(`structure match ${f.ssim.toFixed(2)}, under ${PASS.ssim}`)
  return why.join('; ')
}

const MEASURE_W = 512

// ---------- Pure helpers (raw pixels) ----------

/** Brightness (0..255) of an RGB or RGBA raw image. */
export function grey(img: Raw): Float32Array {
  const out = new Float32Array(img.width * img.height)
  const c = img.channels
  for (let i = 0; i < out.length; i++) out[i] = 0.299 * img.data[i * c] + 0.587 * img.data[i * c + 1] + 0.114 * img.data[i * c + 2]
  return out
}

function boxBlur(g: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return g
  const tmp = new Float32Array(g.length), out = new Float32Array(g.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += g[y * w + xx]; n++ } }
    tmp[y * w + x] = s / n
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; n++ } }
    out[y * w + x] = s / n
  }
  return out
}

/** Gradient strength (central differences) of a softened brightness image. */
export function gradient(g: Float32Array, w: number, h: number): Float32Array {
  const b = boxBlur(g, w, h, 1)
  const out = new Float32Array(g.length)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    out[i] = Math.hypot(b[i + 1] - b[i - 1], b[i + w] - b[i - w])
  }
  return out
}

/** The strongest 12% of edges. */
function edges(g: Float32Array, w: number, h: number): Uint8Array {
  const m = gradient(g, w, h)
  const sorted = Float32Array.from(m).sort()
  const cut = sorted[Math.floor(sorted.length * 0.88)]
  const out = new Uint8Array(m.length)
  for (let i = 0; i < m.length; i++) out[i] = m[i] > cut && m[i] > 0 ? 1 : 0
  return out
}

function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(m.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m[y * w + x]) continue
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const yy = y + dy, xx = x + dx
      if (yy >= 0 && yy < h && xx >= 0 && xx < w) out[yy * w + xx] = 1
    }
  }
  return out
}

function blockSsim(a: Float32Array, b: Float32Array, w: number, h: number, n = 16): number {
  const c1 = (0.01 * 255) ** 2, c2 = (0.03 * 255) ** 2
  let total = 0, count = 0
  for (let by = 0; by + n <= h; by += n) for (let bx = 0; bx + n <= w; bx += n) {
    let ma = 0, mb = 0
    for (let y = by; y < by + n; y++) for (let x = bx; x < bx + n; x++) { ma += a[y * w + x]; mb += b[y * w + x] }
    ma /= n * n; mb /= n * n
    let va = 0, vb = 0, cov = 0
    for (let y = by; y < by + n; y++) for (let x = bx; x < bx + n; x++) {
      const da = a[y * w + x] - ma, db = b[y * w + x] - mb
      va += da * da; vb += db * db; cov += da * db
    }
    va /= n * n; vb /= n * n; cov /= n * n
    total += ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))
    count++
  }
  return count ? total / count : 0
}

/** Mean CIELAB (D65) of an sRGB raw image. */
export function meanLab(img: Raw): [number, number, number] {
  const lin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  const f = (t: number) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116
  let L = 0, A = 0, B = 0
  const n = img.width * img.height, c = img.channels
  for (let i = 0; i < n; i++) {
    const r = lin(img.data[i * c]), g = lin(img.data[i * c + 1]), b = lin(img.data[i * c + 2])
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
    L += 116 * y - 16; A += 500 * (x - y); B += 200 * (y - z)
  }
  return [L / n, A / n, B / n]
}

/** How much `after` moved from `before`. Both must be the same size. */
export function fidelityOf(before: Raw, after: Raw): Fidelity {
  if (before.width !== after.width || before.height !== after.height) throw new Error('Pictures must be the same size to compare.')
  const { width: w, height: h } = before
  const ga = grey(before), gb = grey(after)
  const ea = edges(ga, w, h), eb = edges(gb, w, h)
  const da = dilate(ea, w, h, 2), db = dilate(eb, w, h, 2)
  let na = 0, nb = 0, kept = 0, added = 0
  for (let i = 0; i < ea.length; i++) {
    if (ea[i]) { na++; if (db[i]) kept++ }
    if (eb[i]) { nb++; if (!da[i]) added++ }
  }
  const la = meanLab(before), lb = meanLab(after)
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  return {
    edgesKept: r3(kept / Math.max(1, na)),
    edgesNew: r3(added / Math.max(1, nb)),
    ssim: r3(blockSsim(ga, gb, w, h)),
    colourShift: Math.round((Math.abs(la[0] - lb[0]) + Math.abs(la[1] - lb[1]) + Math.abs(la[2] - lb[2])) * 10) / 10,
  }
}

export type Placement = { scale: number; dx: number; dy: number }

/**
 * Bilinear resample of `src` scaled by `scale` about the centre and moved by (dx, dy) pixels, into a `w` × `h`
 * frame. Edges the move uncovers repeat the picture's nearest pixel, so no strip of anything else shows.
 */
export function warp(src: Raw, p: Placement, w: number, h: number): Raw {
  const c = src.channels, sw = src.width, sh = src.height, d = src.data
  const out = new Uint8Array(w * h * c)
  const cx = (w - 1) / 2, cy = (h - 1) / 2
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y - cy - p.dy) / p.scale + cy))
    const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, sh - 1), fy = sy - y0
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x - cx - p.dx) / p.scale + cx))
      const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, sw - 1), fx = sx - x0
      const a = (y0 * sw + x0) * c, b = (y0 * sw + x1) * c, e = (y1 * sw + x0) * c, f = (y1 * sw + x1) * c
      const o = (y * w + x) * c
      for (let k = 0; k < c; k++) out[o + k] = Math.round((d[a + k] * (1 - fx) + d[b + k] * fx) * (1 - fy) + (d[e + k] * (1 - fx) + d[f + k] * fx) * fy)
    }
  }
  return { data: out, width: w, height: h, channels: c }
}

/** Share of a `w` × `h` frame that `warp` fills from the picture itself rather than by repeating its edge. */
export function covered(p: Placement, w: number, h: number, sw = w, sh = h): number {
  const cx = (w - 1) / 2, cy = (h - 1) / 2
  const span = (n: number, c: number, d: number, s: number) => {
    // Frame coordinates whose source lies inside [0, s - 1].
    const lo = Math.max(0, (0 - c) * p.scale + c + d), hi = Math.min(n - 1, (s - 1 - c) * p.scale + c + d)
    return Math.max(0, hi - lo + 1) / n
  }
  return Math.round(span(w, cx, p.dx, sw) * span(h, cy, p.dy, sh) * 1000) / 1000
}

/**
 * Finds the scale and shift that line `moved` up with `ref` (same size, both brightness): normalised correlation of
 * their gradients, searched over ±3% scale and ±`range` pixels. Given `start`, it only refines around it (±1%
 * scale, ±`range` pixels in 1-px steps), for a second pass at a larger size. `match` is the correlation found
 * (1 = identical outlines; near 0 = nothing lines up).
 */
export function align(ref: Float32Array, moved: Float32Array, w: number, h: number, range = 8, start?: Placement): Placement & { match: number } {
  const a = gradient(ref, w, h), b = gradient(moved, w, h)
  const cx = (w - 1) / 2, cy = (h - 1) / 2
  const m = 4 // skip the border, where gradients are zero
  let best: Placement & { v: number } = { scale: 1, dx: 0, dy: 0, v: -Infinity }
  const tryAt = (scale: number, dx: number, dy: number) => {
    let sab = 0, saa = 0, sbb = 0, sa = 0, sb = 0, n = 0
    for (let y = m; y < h - m; y += 1) {
      const sy = Math.round((y - cy - dy) / scale + cy)
      if (sy < m || sy >= h - m) continue
      for (let x = m; x < w - m; x += 1) {
        const sx = Math.round((x - cx - dx) / scale + cx)
        if (sx < m || sx >= w - m) continue
        const va = a[y * w + x], vb = b[sy * w + sx]
        sab += va * vb; saa += va * va; sbb += vb * vb; sa += va; sb += vb; n++
      }
    }
    if (n < (w * h) / 4) return
    const cov = sab / n - (sa / n) * (sb / n), den = Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2))
    const v = den > 0 ? cov / den : -Infinity
    if (v > best.v) best = { scale, dx, dy, v }
  }
  const done = () => ({ scale: Math.round(best.scale * 10000) / 10000, dx: best.dx, dy: best.dy, match: Number.isFinite(best.v) ? Math.round(best.v * 1000) / 1000 : 0 })
  if (start) {
    for (let k = -4; k <= 4; k++) for (let dy = -range; dy <= range; dy++) for (let dx = -range; dx <= range; dx++) tryAt(start.scale + k * 0.0025, Math.round(start.dx) + dx, Math.round(start.dy) + dy)
    return done()
  }
  for (let s = 0.97; s <= 1.0301; s += 0.01) for (let dy = -range; dy <= range; dy += 2) for (let dx = -range; dx <= range; dx += 2) tryAt(s, dx, dy)
  const c0 = best
  for (let s = c0.scale - 0.005; s <= c0.scale + 0.0051; s += 0.0025) for (let dy = c0.dy - 2; dy <= c0.dy + 2; dy++) for (let dx = c0.dx - 2; dx <= c0.dx + 2; dx++) tryAt(s, dx, dy)
  return done()
}

/** Mixes `top` over `base` where `mask` is white (0..255, one value per pixel). */
export function mix(base: Raw, top: Raw, mask: Uint8Array): Raw {
  const out = new Uint8Array(base.data.length)
  const c = base.channels
  for (let i = 0; i < mask.length; i++) {
    const m = mask[i] / 255
    for (let k = 0; k < c; k++) out[i * c + k] = Math.round(base.data[i * c + k] * (1 - m) + top.data[i * c + k] * m)
  }
  return { ...base, data: out }
}

/**
 * Matches `top`'s brightness to `base` inside the mask (one gain and offset for all three channels, gain kept
 * within 0.6–1.6), so pasted labels keep their exact shapes and colours but sit in the photo's light.
 */
export function matchTone(top: Raw, base: Raw, mask: Uint8Array): Raw {
  const c = top.channels
  const lum = (d: Uint8Array, i: number) => 0.299 * d[i * c] + 0.587 * d[i * c + 1] + 0.114 * d[i * c + 2]
  let w = 0, mt = 0, mb = 0
  for (let i = 0; i < mask.length; i++) { const m = mask[i] / 255; if (!m) continue; w += m; mt += m * lum(top.data, i); mb += m * lum(base.data, i) }
  if (w < 1) return top
  mt /= w; mb /= w
  let vt = 0, vb = 0
  for (let i = 0; i < mask.length; i++) { const m = mask[i] / 255; if (!m) continue; vt += m * (lum(top.data, i) - mt) ** 2; vb += m * (lum(base.data, i) - mb) ** 2 }
  const gain = vt > 1e-6 ? Math.min(1.6, Math.max(0.6, Math.sqrt(vb / vt))) : 1
  const out = new Uint8Array(top.data)
  for (let i = 0; i < mask.length; i++) for (let k = 0; k < Math.min(c, 3); k++) out[i * c + k] = Math.max(0, Math.min(255, Math.round((top.data[i * c + k] - mt) * gain + mb)))
  return { ...top, data: out }
}

// ---------- Files ----------

const BACKDROP = '#808080' // what a transparent render stands on, everywhere it's read

async function rawOf(file: string, width?: number, height?: number): Promise<Raw> {
  let img = sharp(file).rotate().flatten({ background: BACKDROP })
  if (width && height) img = img.resize(width, height, { fit: 'fill' })
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height, channels: info.channels }
}

async function rawOfBuffer(img: Raw, width: number, height: number): Promise<Raw> {
  const { data, info } = await sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: img.channels as 3 } })
    .resize(width, height, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height, channels: info.channels }
}

const save = (img: Raw, file: string) => sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: img.channels as 3 } }).png().toFile(file)

/**
 * Writes a picture upright (EXIF rotation applied) and opaque (a transparent render on mid grey) as PNG, so what
 * the image tool sees and what the checks measure are the same pixels. Throws when it isn't a readable picture.
 */
export async function preparePicture(file: string, out: string): Promise<{ width: number; height: number }> {
  const info = await sharp(file).rotate().flatten({ background: BACKDROP }).png().toFile(out)
  return { width: info.width, height: info.height }
}

/** Measures `after` against `before` at a fixed working size. */
export async function measure(before: string, after: string): Promise<Fidelity> {
  const b = await rawOf(before)
  const w = MEASURE_W, h = Math.max(16, Math.round((b.height * w) / b.width))
  return fidelityOf(await rawOfBuffer(b, w, h), await rawOf(after, w, h))
}

export type Alignment = { placement: Placement; match: number; covered: number; fidelity: Fidelity }

/**
 * Lines the AI picture up with the render and saves it at the render's exact size: a centre crop to the render's
 * shape, then the scale and shift that best match the render's outlines. Returns where it went, how well the
 * outlines matched, how much of the frame the picture itself covers, and how much it moved from the render.
 */
export async function alignToRender(render: string, ai: string, out: string): Promise<Alignment> {
  const renderRaw = await rawOf(render)
  const W = renderRaw.width, H = renderRaw.height
  const full = await rawOf(ai)
  const aw = full.width, ah = full.height
  // Same shape as the render: cut the centre if the image tool made another shape.
  const want = W / H
  const cw = aw / ah > want ? Math.round(ah * want) : aw, ch = aw / ah > want ? ah : Math.round(aw / want)
  const cropped = await sharp(Buffer.from(full.data), { raw: { width: aw, height: ah, channels: full.channels as 3 } })
    .extract({ left: Math.floor((aw - cw) / 2), top: Math.floor((ah - ch) / 2), width: cw, height: ch })
    .resize(W, H, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
  const aiRaw: Raw = { data: new Uint8Array(cropped.data.buffer, cropped.data.byteOffset, cropped.data.length), width: W, height: H, channels: cropped.info.channels }
  // Search with the long side at 256 px, refine with it at up to 640 px, then scale the shift up to full size.
  const sized = (long: number) => { const k = Math.min(1, long / Math.max(W, H)); return [Math.max(16, Math.round(W * k)), Math.max(16, Math.round(H * k))] as const }
  const greyAt = async (img: Raw, w: number, h: number) => grey(w === img.width && h === img.height ? img : await rawOfBuffer(img, w, h))
  const [sw, sh] = sized(256), [rw, rh] = sized(640)
  const coarse = align(await greyAt(renderRaw, sw, sh), await greyAt(aiRaw, sw, sh), sw, sh)
  const k = rw / sw
  const fine = align(await greyAt(renderRaw, rw, rh), await greyAt(aiRaw, rw, rh), rw, rh, Math.ceil(k) + 1, { scale: coarse.scale, dx: coarse.dx * k, dy: coarse.dy * k })
  const placement = { scale: fine.scale, dx: Math.round((fine.dx * W) / rw), dy: Math.round((fine.dy * H) / rh) }
  await save(warp(aiRaw, placement, W, H), out)
  return { placement, match: fine.match, covered: covered(placement, W, H), fidelity: await measure(render, out) }
}

export type MaskInfo = { share: number }

/**
 * The keep-exact mask as one value per pixel, cut to black or white at half strength and then softened by 1.5 px:
 * white where the render stays. A mask with see-through pixels uses its opacity (a label rendered on a transparent
 * background); an opaque one uses its brightness.
 */
async function maskValues(file: string, width: number, height: number): Promise<Uint8Array> {
  // Only real transparency counts: many opaque PNGs carry an alpha channel that is solid everywhere.
  const seeThrough = (await sharp(file).metadata()).hasAlpha && !(await sharp(file).stats()).isOpaque
  const base = sharp(file).rotate().resize(width, height, { fit: 'fill' })
  const one = seeThrough ? base.ensureAlpha().extractChannel(3) : base.flatten({ background: '#000000' }).greyscale()
  const cut = await one.threshold(128).toColourspace('b-w').png().toBuffer()
  const { data } = await sharp(cut).blur(1.5).greyscale().raw().toBuffer({ resolveWithObject: true })
  return new Uint8Array(data.buffer, data.byteOffset, data.length)
}

/** How much of the frame the mask keeps (0..1). Throws when it isn't a readable picture. */
export async function maskInfo(file: string): Promise<MaskInfo> {
  const v = await maskValues(file, 256, 256)
  let on = 0
  for (const x of v) if (x >= 128) on++
  return { share: Math.round((on / v.length) * 1000) / 1000 }
}

/**
 * Pastes the render back over the aligned picture where `mask` is white (labels, logos, text), with a soft
 * 1.5-px edge so the seam doesn't show. With `tone` (the default) the pasted part takes the photo's brightness
 * first, keeping its exact shapes and colours; without it the render's pixels come back unchanged.
 */
export async function pasteBack(aligned: string, render: string, mask: string, out: string, tone = true): Promise<void> {
  const base = await rawOf(aligned)
  const top = await rawOf(render, base.width, base.height)
  const m = await maskValues(mask, base.width, base.height)
  await save(mix(base, tone ? matchTone(top, base, m) : top, m), out)
}
