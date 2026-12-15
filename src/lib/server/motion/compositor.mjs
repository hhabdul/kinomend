// The action-shot compositor. It runs in its own Node process (spawned by composite.ts) so a render never stalls the
// studio: drawn cels on their placement, a living camera (push-in, body tracking, impact punch and shake, background
// parallax), effects (ghost fists, focus lines, shockwave refraction, grit, a locally dented bag, motes blown by the
// hit), satsuei light, then event sound.
// Usage: node compositor.mjs <job.json>. Prints "FRAME <i> <n>" while rendering and the report as the last line.
// Every number is in shot pixels (1080x1920, the guide camera) unless it says otherwise.
import sharp from 'sharp'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { mixSound } from './sound.mjs'
import { plateLight, SIDE_DEG } from './light.mjs'

sharp.concurrency(4)
// Started by the studio's server with an IPC channel: if the server goes away mid-render, stop rather than keep writing
// files a resumed shot is about to write again. unref() so the open channel alone doesn't keep this process alive.
if (process.channel) { process.channel.unref(); process.on('disconnect', () => process.exit(3)) }
const job = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const OUT = job.out, BARE = !!job.bare, KEEP = job.keepFrames ?? null
// Blender's cels arrive already lit (toon ramp, cool shadows): they get a lighter scene grade and glow, or the warm
// light washes their colour design out. Drawn cels are flat colour and need the full grade.
const LIT = job.cels && job.lit === true
const L = job.layout, shot = job.shot ?? {}
const W = L.width, H = L.height, FPS = job.fps ?? 24, M = 112, CW = W + 2 * M, CH = H + 2 * M
// Every frame the exposure sheet names has its drawing (checked before any file is read, so it fails in plain words).
const missing = [...new Set(job.exposure.map(e => String(e[0])).filter(f => !job.cels[f]))]
if (missing.length) throw new Error(`No drawing for frame${missing.length > 1 ? 's' : ''} ${missing.join(', ')}.`)
// One light for the whole shot, read from the painted background: where the sun is (backlit or from a side), its colour,
// and the colour shadows take. Blender's shadows (job.ground) were cast from the same reading.
/** What Blender built round the character (ground.py's set.json), or null for a shot without guides. */
const GROUND = (() => {
  if (!job.ground) return null
  try { return JSON.parse(readFileSync(path.join(job.ground, 'set.json'), 'utf8')) } catch {
    throw new Error('Blender’s set file is damaged. Press Try again to build it again.')
  }
})()
const LIGHTING = await (async () => {
  const read = await plateLight(job.background)
  // With Blender's set, its sun decides the direction (the shadows were cast from it), so the rim and rays can never
  // disagree with the shadows; the plate still gives the colours and where the glow sits.
  const az = GROUND?.sun?.azimuth
  if (typeof az !== 'number' || !Number.isFinite(az)) return read
  const back = Math.abs(az) < 90
  const side = back ? Math.max(-1, Math.min(1, az / SIDE_DEG)) : (az < 0 ? -1 : 1)
  return { ...read, back, side, sunAt: back ? read.sunAt : null }
})()
const SUN_SIDE = LIGHTING.side < 0 ? -1 : 1
const groundFile = f => path.join(job.ground, f)
// Preset beats (frames of the action): the strike starts, the rear toe drives, the whoosh begins, the breath out.
const STRIKE_FROM = shot.strikeFrom ?? 16, PUSH_OFF = shot.pushOff ?? [16, 19], WHOOSH_FROM = shot.whooshFrom ?? 17, EXHALE_AT = shot.exhaleAt ?? 34

/** Alpha mask helpers on raw single-channel buffers. */
async function alphaOf(input) { const { data, info } = await sharp(input).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true }); return { a: data, w: info.width, h: info.height } }
function bounds({ a, w, h }, thr = 100) {
  let x0 = w, x1 = -1, y0 = h, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > thr) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  return { x0, x1, y0, y1 }
}
/** Front toe: rightmost opaque pixel in the bottom band; sole: lowest opaque row. */
function feetOf(m) {
  const b = bounds(m), band = Math.max(4, Math.round((b.y1 - b.y0) * 0.03))
  let toe = -1
  for (let y = b.y1 - band; y <= b.y1; y++) for (let x = m.w - 1; x >= 0; x--) if (m.a[y * m.w + x] > 100) { if (x > toe) toe = x; break }
  return { toe, sole: b.y1, ...b }
}
/** The planted FRONT shoe of a drawing: the rightmost cluster of opaque columns in the bottom 8% of the figure. */
function frontShoe(m) {
  const b = bounds(m), y0 = Math.round(b.y1 - 0.08 * (b.y1 - b.y0))
  const occ = new Uint8Array(m.w)
  for (let y = y0; y <= b.y1; y++) for (let x = 0; x < m.w; x++) if (m.a[y * m.w + x] > 100) occ[x] = 1
  const gap = Math.round(0.012 * (b.y1 - b.y0))
  let x1 = m.w - 1; while (x1 >= 0 && !occ[x1]) x1--
  let x0 = x1, empty = 0
  for (let x = x1; x >= 0; x--) { if (occ[x]) { x0 = x; empty = 0 } else if (++empty > gap) break }
  let sole = -1
  for (let y = y0; y <= b.y1; y++) for (let x = x0; x <= x1; x++) if (m.a[y * m.w + x] > 100) { sole = y; break }
  return { toe: x1, heel: x0, sole }
}
/** Fist tip: rightmost opaque pixel in the top 55% of the figure. */
function tipOf(m) {
  const b = bounds(m); let tip = { x: -1, y: 0 }
  for (let y = b.y0; y < b.y0 + (b.y1 - b.y0) * 0.55; y++) for (let x = m.w - 1; x >= 0; x--) if (m.a[y * m.w + x] > 100) { if (x > tip.x) tip = { x, y }; break }
  return tip
}

// ------------------------------------------------------------------ cels and placement
// One scale for the whole shot so the character never breathes in size between drawings. With guides: the median
// registered width, the fitted centre, then the planted front toe and sole locked to the guide's front shoe. Without:
// every cel at the size that makes the first key drawing as tall as the standing figure, its front toe and sole
// pinned to the same point.
const celEntries = Object.entries(job.cels)
let CEL_W
if (job.placement === 'guide') {
  const unplaced = celEntries.filter(([, c]) => !c.place).map(([f]) => f)
  if (unplaced.length) throw new Error(`No placement for drawing${unplaced.length > 1 ? 's' : ''} ${unplaced.join(', ')}.`)
  const widths = celEntries.map(([, c]) => c.place.width).sort((a, b) => a - b)
  CEL_W = widths[Math.floor(widths.length / 2)]
} else {
  const hero = job.cels[String(job.sizeFrom)]
  if (!hero) throw new Error(`No drawing ${job.sizeFrom} to size the shot from.`)
  const hm = await alphaOf(hero.file), hb = bounds(hm)
  if (hb.y1 <= hb.y0) throw new Error(`Drawing ${job.sizeFrom} is empty.`)
  CEL_W = Math.round(hm.w * L.figureH / (hb.y1 - hb.y0))
}
const cels = {}
const anchor = L.front[0]
for (const [f, src] of celEntries) {
  const img = await sharp(src.file).resize(CEL_W, CEL_W).png().toBuffer()
  const m = await alphaOf(img)
  if (bounds(m).y1 < 0) throw new Error(`Drawing ${f} is empty.`)
  const dFeet = feetOf(m), dShoe = frontShoe(m)
  let left, top, lock, shift = { dx: 0, dy: 0 }
  if (job.placement !== 'guide') {
    left = anchor.toe - dShoe.toe; top = anchor.sole - dShoe.sole; lock = { dx: 0, dy: 0 }
  } else {
    const gShoe = L.front[Number(f)]
    const cx = src.place.left + src.place.width / 2, cy = src.place.top + src.place.width / 2
    left = Math.round(cx - CEL_W / 2); top = Math.round(cy - CEL_W / 2)
    lock = { dx: gShoe.toe - (left + dShoe.toe), dy: gShoe.sole - (top + dShoe.sole) }
    const lim = 0.06 * (dFeet.y1 - dFeet.y0) // guards against a mis-detected shoe; a real lock is a few % at most
    shift = { dx: Math.round(Math.max(-lim, Math.min(lim, lock.dx))), dy: Math.round(Math.max(-lim, Math.min(lim, lock.dy))) }
    left += shift.dx; top += shift.dy
  }
  // Blender cast this frame's shadow at the guide's shoe, and the lock puts the drawing's shoe there: the shadow stays
  // where Blender put it, moved only by the part of the lock the clamp held back (so it stays under the drawn shoe).
  const shadowAt = { dx: Math.round(shift.dx - lock.dx), dy: Math.round(shift.dy - lock.dy) }
  cels[f] = { img, m, left, top, feet: dFeet, tip: tipOf(m), scaleDev: src.place ? +(src.place.width / CEL_W - 1).toFixed(3) : 0, lock, shadowAt }
}

// ------------------------------------------------------------------ timeline (exposure sheet + hitstop)
const CONTACT = String(job.contact), HITSTOP = shot.hitstop ?? 5
const timeline = []
for (const [cel, from, to] of job.exposure) for (let g = from; g <= to; g++) {
  // Contact: one clean frame of the fist landing, then the hitstop: k=0 the negative impact frame, k=1 the flash,
  // then the freeze.
  if (String(cel) === CONTACT && g === from) { timeline.push({ cel: String(cel), g, clean: true }); for (let k = 0; k < HITSTOP; k++) timeline.push({ cel: String(cel), g, hit: k }) }
  else timeline.push({ cel: String(cel), g })
}
const N = timeline.length
const hitAt = timeline.findIndex(t => t.hit === 0)
if (hitAt < 0) throw new Error(`The exposure sheet never shows the contact drawing ${CONTACT}.`)
const afterHit = i => i - (hitAt + HITSTOP - 1)
const pxPerM = L.pxPerM, floorY = L.floorY

// ------------------------------------------------------------------ background plate (cover-fit to the shake canvas)
const bg = await sharp(job.background).resize(CW, CH, { fit: 'cover', position: 'centre', kernel: 'lanczos3' }).removeAlpha().png().toBuffer()
/** Where the light sits on screen (fractions): the painted sun when backlit, else the top corner on the light's side. */
const lightAt = await (async () => {
  if (!LIGHTING.sunAt) return { x: SUN_SIDE < 0 ? 0 : 1, y: 0 }
  const { width: pw = 1, height: ph = 1 } = await sharp(job.background).metadata()
  const k = Math.max(CW / pw, CH / ph) // the cover fit's scale, centred
  return { x: (LIGHTING.sunAt[0] * pw * k - (pw * k - CW) / 2 - M) / W, y: (LIGHTING.sunAt[1] * ph * k - (ph * k - CH) / 2 - M) / H }
})()

// ------------------------------------------------------------------ bag: real size, hung so the contact fist lands on it
const bagM = await alphaOf(job.prop)
let bodyTop = -1, bodyBot = -1, maxRun = 0
const rowW = []
for (let y = 0; y < bagM.h; y++) { let c = 0; for (let x = 0; x < bagM.w; x++) if (bagM.a[y * bagM.w + x] > 100) c++; rowW.push(c); if (c > maxRun) maxRun = c }
for (let y = 0; y < bagM.h; y++) if (rowW[y] > maxRun * 0.6) { if (bodyTop < 0) bodyTop = y; bodyBot = y }
if (bodyBot <= bodyTop) throw new Error('The prop picture has no body to hang.')
// With Blender's set, the bag hangs from its stand: its size and height come from the 3D bag (the same depth as the
// stand), and the chain stops at the hook. Without it, the chain runs up out of the frame.
const HUNG = GROUND?.bag ?? null
const bagPxPerM = HUNG ? HUNG.pxPerM : pxPerM
const bagScale = (1.2 * bagPxPerM) / (bodyBot - bodyTop) // a heavy bag body is ~1.2 m
const bagW = Math.round(bagM.w * bagScale), bagH = Math.round(bagM.h * bagScale)
const bagTop = Math.round((HUNG ? HUNG.top[1] : floorY - 1.75 * pxPerM) - bodyTop * bagScale) // body top at 1.75 m
const bagImg = await hangBag(await sharp(job.prop).resize(bagW, bagH).png().toBuffer())
const bagB = bounds(await alphaOf(bagImg))
const contactCel = cels[CONTACT]
if (!contactCel) throw new Error(`No drawing for the contact frame ${CONTACT}.`)
const fist = { x: contactCel.left + contactCel.tip.x, y: contactCel.top + contactCel.tip.y }
const bagLeft = Math.round(fist.x - 10 - bagB.x0) // the fist sinks 10 px into the leather
const pivot = { x: bagLeft + (bagB.x0 + bagB.x1) / 2, y: HUNG ? HUNG.hook[1] : bagTop + bagB.y0 }
const chainLenM = ((bagTop + (bodyTop + bodyBot) / 2 * bagScale) - pivot.y) / bagPxPerM
/** The stand was built where Blender's fist landed; the drawn fist lands a few pixels away. Slide the stand to the bag. */
const standAt = HUNG ? { dx: Math.round(pivot.x - HUNG.hook[0]), dy: 0 } : null
/**
 * On a stand: nothing of the prop above the hook (its chain ran up out of frame), and a chain drawn from the hook down
 * when the picture's own chain stops short of it.
 */
async function hangBag(img) {
  if (!HUNG) return img
  const hookRow = Math.round(HUNG.hook[1] - bagTop), topRow = Math.round(bodyTop * bagScale)
  if (hookRow <= 0 || hookRow >= topRow) return img
  const cx = bagW / 2
  const cut = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${bagW}" height="${bagH}"><rect width="${bagW}" height="${hookRow}" fill="#000"/></svg>`)
  let out = await sharp(img).composite([{ input: cut, blend: 'dest-out' }]).png().toBuffer()
  const m = await alphaOf(out)
  let rows = 0
  for (let y = hookRow; y < topRow; y++) for (let x = Math.round(cx - 8); x <= Math.round(cx + 8); x++) if (m.a[y * m.w + x] > 100) { rows++; break }
  if (rows < 0.6 * (topRow - hookRow)) {
    const link = Math.max(8, Math.round(0.06 * bagPxPerM)), n = Math.ceil((topRow - hookRow) / link)
    let svg = ''
    for (let k = 0; k < n; k++) {
      const y = hookRow + k * link + link / 2, wide = k % 2 === 0
      svg += `<ellipse cx="${cx}" cy="${y}" rx="${wide ? link * 0.34 : link * 0.12}" ry="${link * 0.6}" fill="none" stroke="#5d6068" stroke-width="${Math.max(2, link * 0.14)}"/>`
    }
    out = await sharp(out).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${bagW}" height="${bagH}">${svg}</svg>`), blend: 'dest-over' }]).png().toBuffer()
  }
  return out
}
const bagPeriod = 2 * Math.PI * Math.sqrt(Math.max(0.2, chainLenM) / 9.81)
/** Hitstop shiver: attacker and target vibrate horizontally in opposite directions, shrinking over the freeze. */
function shiver(i) {
  const k = timeline[i].hit
  if (k === undefined || k === 0) return 0
  return (k % 2 ? 1 : -1) * Math.round(5 * (1 - k / HITSTOP))
}
/** Damped pendulum in degrees (negative = bottom swings right, away from the fist). Frozen during hitstop. */
function bagAngle(i) {
  const s = afterHit(i); if (s <= 0) return 0
  const t = s / FPS, w = 2 * Math.PI / bagPeriod
  return -(shot.bagKick ?? 7) * Math.exp(-0.9 * t) * Math.sin(w * t)
}
const bagRaw = await sharp(bagImg).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const dentAt = { x: bagB.x0 + 10, y: fist.y - bagTop } // contact point in bag-image pixels
const dentCache = new Map()
async function dentBag(depth) {
  const key = depth.toFixed(3)
  if (dentCache.has(key)) return dentCache.get(key)
  const { data, info } = bagRaw, w = info.width, h = info.height, out = Buffer.alloc(data.length)
  const A = 0.055 * bagW * depth, Rx = 0.32 * bagW, Ry = 0.13 * bagH
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = (x - dentAt.x) / Rx, v = (y - dentAt.y) / Ry, f = Math.max(0, 1 - u * u - v * v)
    const sx = Math.max(0, Math.min(w - 1, Math.round(x - A * f * f)))
    const o = (y * w + x) * 4, q = (y * w + sx) * 4
    out[o] = data[q]; out[o + 1] = data[q + 1]; out[o + 2] = data[q + 2]; out[o + 3] = data[q + 3]
    if (f > 0) { const shade = 1 - 0.25 * f * depth; for (let k = 0; k < 3; k++) out[o + k] = Math.round(out[o + k] * shade) }
  }
  const png = await sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
  dentCache.set(key, png)
  return png
}
async function bagLayer(i) {
  const th = bagAngle(i), hit = timeline[i].hit
  // The leather dents locally round the fist, held through the hitstop, then springs back over 5 frames.
  const s = afterHit(i), depth = hit !== undefined ? 1 : timeline[i].clean ? 0.6 : s > 0 && s <= 5 ? Math.pow(1 - s / 6, 2) : 0
  const src = depth ? await dentBag(depth) : bagImg
  const r = th * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r)
  const img = await sharp(src).rotate(th, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png({ compressionLevel: 0 }).toBuffer()
  const Wp = Math.round(bagW * Math.abs(c) + bagH * Math.abs(sn)), Hp = Math.round(bagW * Math.abs(sn) + bagH * Math.abs(c))
  const vx = (pivot.x - bagLeft) - bagW / 2, vy = (pivot.y - bagTop) - bagH / 2
  const px = Wp / 2 + vx * c - vy * sn, py = Hp / 2 + vx * sn + vy * c
  return { input: img, left: Math.round(pivot.x - px) + M - shiver(i), top: Math.round(pivot.y - py) + M, th }
}

// ------------------------------------------------------------------ per-cel satsuei (cached: cels are held)
// The rim colour: the background's own sun, kept warm and bright (a painted sun can be pale or deep orange).
const LIGHT = LIGHTING.sun.map((v, k) => Math.round(Math.min(255, 0.55 * v + 0.45 * [255, 186, 128][k])))
const S2L = new Float32Array(256).map((_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) })
const L2S = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) }
/**
 * The scene grade on one drawing: cool body, warm rim from the light, light wrap from the plate. `inset` (px) starts
 * the rim and the wrap that far inside the silhouette, so a thin ink line stays dark (light painted over it erases the
 * outline and the shape reads flat); 0 keeps both on the very edge.
 */
async function gradeCel(c, lit = LIT, inset = 0) {
  const { data, info } = await sharp(c.img).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height, a = c.m.a
  const soft = await sharp(Buffer.from(a), { raw: { width: w, height: h, channels: 1 } }).blur(9).raw().toBuffer()
  // The plate under the cel (the cel may hang off the canvas: pad, then cut).
  const ext = { left: Math.max(0, -(c.left + M)), top: Math.max(0, -(c.top + M)), right: Math.max(0, c.left + M + w - CW), bottom: Math.max(0, c.top + M + h - CH), background: { r: 0, g: 0, b: 0 } }
  const padded = await sharp(bg).extend(ext).png().toBuffer()
  const bgUnder = await sharp(padded).extract({ left: Math.max(0, c.left + M), top: Math.max(0, c.top + M), width: w, height: h }).blur(18).raw().toBuffer()
  const out = Buffer.from(data), D = 5 // rim offset toward the light
  // Backlit: both edges catch a thinner rim and the body facing the camera sits a little in shade. From a side: one rim.
  const back = LIGHTING.back, rimK = (lit ? 0.3 : 0.45) * (back ? 0.8 : 1), body = back ? 0.93 : 1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, al = a[p] / 255; if (al <= 0) continue
    const I = inset, fromLeft = x - D - I >= 0 ? a[p - D - I] / 255 : 0, fromRight = x + D + I < w ? a[p + D + I] / 255 : 0
    // With an inset, a pixel only takes the rim when the pixels between it and the edge (the ink) are solid.
    const inL = I ? (x - I >= 0 ? a[p - I] / 255 : 0) : 1, inR = I ? (x + I < w ? a[p + I] / 255 : 0) : 1
    const openL = inL * (1 - fromLeft), openR = inR * (1 - fromRight)
    const open = back ? Math.max(openL, openR) : SUN_SIDE < 0 ? openL : openR
    const rim = al * open * rimK
    // Light wrap also stays off the ink line when there is an inset (it would lift the line toward the plate).
    const wrap = Math.max(0, al - soft[p] / 255) * 2 * (lit ? 0.08 : 0.18) * (I ? inL * inR : 1)
    const gx = SUN_SIDE < 0 ? (c.left + x) / W : 1 - (c.left + x) / W // 0 on the light's side
    const tint = lit ? [1.0 - 0.03 * gx, 0.98 - 0.03 * gx, 0.97] : [1.0 - 0.1 * gx, 0.93 - 0.08 * gx, 0.9 + 0.02 * gx]
    for (let k = 0; k < 3; k++) {
      let v = S2L[data[p * 4 + k]] * tint[k] * body
      v += rim * S2L[LIGHT[k]] * 0.7 + wrap * S2L[bgUnder[p * 3 + k]]
      out[p * 4 + k] = L2S(v)
    }
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}
const graded = {}
if (!BARE) for (const f of Object.keys(cels)) graded[f] = await gradeCel(cels[f])

// ------------------------------------------------------------------ grounding
// Shadows multiply the plate by the background's own shade colour (lit by the sky, not grey). With Blender's set: the
// character's sun shadow and contact occlusion for each drawing, the stand's, and the bag's (sliding with the swing),
// all cast in 3D from the same sun. Without it: a shadow drawn from the cel's silhouette, pinned at the soles, and a
// soft contact under each foot that touches the floor.
const SHADE = LIGHTING.shade, CORE = SHADE.map(v => Math.round(v * 0.6))
const CAST_A = 0.6, CONTACT_A = 0.85
/** A shadow layer from a strength mask (alpha 0-255, any size: it is stretched to the shot), in one colour. */
async function shadowLayer(file, rgb, opacity) {
  const a = await sharp(file).ensureAlpha().extractChannel(3).resize(W, H, { kernel: 'cubic' }).linear(opacity, 0).raw().toBuffer()
  return sharp({ create: { width: W, height: H, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).joinChannel(a, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer()
}
const shadowCache = {}
let standShadows = [], bagShadow = null, standLayer = null
if (!BARE && GROUND) {
  for (const f of Object.keys(cels)) {
    const n = String(f).padStart(4, '0') + '.png'
    shadowCache[f] = [await shadowLayer(groundFile(path.join('cast', n)), SHADE, CAST_A), await shadowLayer(groundFile(path.join('contact', n)), CORE, CONTACT_A)]
  }
  if (HUNG) {
    standShadows = [await shadowLayer(groundFile('stand_cast.png'), SHADE, CAST_A), await shadowLayer(groundFile('stand_contact.png'), CORE, CONTACT_A)]
    bagShadow = await shadowLayer(groundFile('bag_cast.png'), SHADE, CAST_A)
    const img = await sharp(groundFile('stand.png')).resize(W, H).png().toBuffer()
    // The stand's ink line is thin (ground.py: 5 mm): its rim starts just inside it so the steel keeps its outline.
    standLayer = await gradeCel({ img, m: await alphaOf(img), left: standAt.dx, top: standAt.dy }, true, Math.max(1, Math.round(0.0035 * HUNG.pxPerM)))
  }
} else if (!BARE) for (const f of Object.keys(cels)) shadowCache[f] = await shadow2D(cels[f])
/** The bag's shadow slides sideways as the bag swings (degrees, negative = bottom swings right). */
const bagShadowDx = th => HUNG ? -Math.sin(th * Math.PI / 180) * ((HUNG.centre[1] - HUNG.hook[1]) / HUNG.pxPerM) * HUNG.shadowPxPerM : 0

/**
 * The 2D shadow: the silhouette cut to the figure, laid on the floor from the soles. Backlit it falls toward the
 * camera (mirrored, below the feet, leaning away from the sun's side); lit from a side it falls away from the camera
 * (above the feet, upright, leaning away from the light). It fades with distance from the feet.
 */
async function shadow2D(c) {
  const b = c.feet, fw = b.x1 - b.x0 + 1, fh = b.y1 - b.y0 + 1
  if (fw < 2 || fh < 2) return []
  const back = LIGHTING.back, k = back ? 0.42 : 0.2
  const s = back ? -LIGHTING.side * 0.5 : SUN_SIDE * 1.2 // shear: x shifts by s per row
  let sil = sharp(Buffer.from(c.m.a), { raw: { width: c.m.w, height: c.m.h, channels: 1 } }).extract({ left: b.x0, top: b.y0, width: fw, height: fh })
  if (back) sil = sil.flip()
  const hs = Math.max(2, Math.round(fh * k))
  const flat = await sil.resize(fw, hs, { fit: 'fill' }).raw().toBuffer()
  const fade = Buffer.alloc(fw * hs)
  for (let y = 0; y < hs; y++) { const d = back ? y / hs : 1 - y / hs; for (let x = 0; x < fw; x++) fade[y * fw + x] = Math.round(flat[y * fw + x] * CAST_A * (1 - 0.75 * d)) }
  const mask = await sharp(fade, { raw: { width: fw, height: hs, channels: 1 } }).affine([1, s, 0, 1], { background: '#000000' }).blur(2).raw().toBuffer({ resolveWithObject: true })
  const sw = mask.info.width, sh = mask.info.height
  const img = await sharp({ create: { width: sw, height: sh, channels: 3, background: { r: SHADE[0], g: SHADE[1], b: SHADE[2] } } }).joinChannel(mask.data, { raw: { width: sw, height: sh, channels: 1 } }).png().toBuffer()
  // Row r of the sheared mask moved s*r right of its leftmost row: put the sole row back under the soles.
  const soleRow = back ? 0 : hs - 1, off = s * soleRow - Math.min(0, s * (hs - 1))
  return [{ img, left: Math.round(c.left + b.x0 - off), top: back ? c.top + b.y1 : c.top + b.y1 - (hs - 1) }]
}
/** Without Blender: a soft contact shadow under each foot that touches the floor (not one ellipse across the stance). */
function contact2D(c) {
  const b = c.feet, band = Math.max(4, Math.round((b.y1 - b.y0) * 0.035)), gap = Math.round(0.012 * (b.y1 - b.y0))
  const low = new Int32Array(c.m.w).fill(-1)
  for (let y = b.y1 - band; y <= b.y1; y++) for (let x = 0; x < c.m.w; x++) if (c.m.a[y * c.m.w + x] > 100) low[x] = y
  let out = `<defs><radialGradient id="cs"><stop offset="0" stop-color="rgb(${CORE})" stop-opacity="0.75"/><stop offset="1" stop-color="rgb(${CORE})" stop-opacity="0"/></radialGradient></defs>`
  for (let x = 0; x < c.m.w;) {
    if (low[x] < 0) { x++; continue }
    let x1 = x, deepest = low[x], empty = 0
    for (let k = x; k < c.m.w; k++) { if (low[k] >= 0) { x1 = k; empty = 0; deepest = Math.max(deepest, low[k]) } else if (++empty > gap) break }
    // Only a foot on the floor: its lowest row within a third of the band of the figure's sole.
    if (deepest >= b.y1 - band / 3) out += `<ellipse cx="${c.left + (x + x1) / 2 + M}" cy="${c.top + deepest + 3 + M}" rx="${(x1 - x) / 2 + 14}" ry="9" fill="url(#cs)"/>`
    x = x1 + gap + 1
  }
  return out
}
function bag2D(bagTh) {
  const bagX = pivot.x + Math.sin(-bagTh * Math.PI / 180) * (floorY - pivot.y)
  return `<defs><radialGradient id="bs"><stop offset="0" stop-color="rgb(${CORE})" stop-opacity="0.4"/><stop offset="1" stop-color="rgb(${CORE})" stop-opacity="0"/></radialGradient></defs><ellipse cx="${bagX + M}" cy="${floorY + 6 + M}" rx="${0.22 * pxPerM}" ry="12" fill="url(#bs)"/>`
}

// ------------------------------------------------------------------ effects (2D, drawn per frame, anchored to joints)
const rnd = (i, salt) => { const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453; return x - Math.floor(x) }
function impact(cx, cy, k) {
  // Contact-local and irregular: 9 spikes thrown mostly forward, 80-200 px, gone in 3 frames.
  const grow = 1 + k * 0.25, fade = Math.max(0, 1 - k / 3)
  cx += M; cy += M
  let out = `<defs><radialGradient id="fl"><stop offset="0" stop-color="#fffdf6" stop-opacity="${0.85 * fade}"/><stop offset="1" stop-color="#ffd9a8" stop-opacity="0"/></radialGradient></defs><circle cx="${cx}" cy="${cy}" r="${110 * grow}" fill="url(#fl)"/>`
  for (let i = 0; i < 9; i++) {
    const a = (rnd(i, 6) - 0.5) * Math.PI * 1.5
    const behind = Math.cos(a) < 0 ? 0.5 : 1
    const r0 = (30 + rnd(i, 7) * 30) * grow, r1 = r0 + (80 + rnd(i, 8) * 120) * grow * behind, w = (3 + rnd(i, 9) * 6) * Math.max(0.3, 1 - k * 0.25)
    const nx = -Math.sin(a), ny = Math.cos(a), bx = cx + Math.cos(a) * r0, by = cy + Math.sin(a) * r0
    out += `<polygon points="${bx + nx * w},${by + ny * w} ${bx - nx * w},${by - ny * w} ${cx + Math.cos(a) * r1},${cy + Math.sin(a) * r1}" fill="#fffaf0" opacity="${fade}"/>`
  }
  const rr = 60 + k * 70, rf = Math.max(0, 1 - k / 5)
  out += `<ellipse cx="${cx + 40}" cy="${cy}" rx="${rr * 0.55}" ry="${rr}" fill="none" stroke="#fff3df" stroke-width="${Math.max(1, 6 - k)}" opacity="${0.6 * rf}"/>`
  return out
}
/** Leather dust from the bag after the hit: specks thrown right and up, falling with gravity. */
function debris(cx, cy, s) {
  let out = ''
  for (let i = 0; i < 26; i++) {
    const vx = 6 + rnd(i, 11) * 22, vy = -(4 + rnd(i, 12) * 16), t = s
    const x = cx + vx * t, y = cy + vy * t + 0.9 * t * t, r = 1.5 + rnd(i, 13) * 3.5
    out += `<circle cx="${x + M}" cy="${y + M}" r="${r}" fill="#f3dcc0" opacity="${Math.max(0, 1 - t / 12) * 0.9}"/>`
  }
  return out
}
/** Grit: 3-6 px specks thrown from a sole edge (dir -1 back, +1 forward), arcing under gravity, plus a faint low puff. */
function grit(x, y, s, dir, n) {
  let out = `<ellipse cx="${x + dir * (12 + s * 9) + M}" cy="${y - 6 + M}" rx="${26 + s * 12}" ry="${7 + s * 2}" fill="#c9b7c2" opacity="${Math.max(0, 0.22 - s * 0.03)}" filter="url(#db)"/>`
  for (let i = 0; i < n; i++) {
    const vx = dir * (3 + rnd(i, 21 + dir) * 9), vy = -(2 + rnd(i, 22 + dir) * 6), t = s + 1
    const px = x + vx * t, py = y + vy * t + 0.8 * t * t
    if (py > y + 2) continue
    out += `<circle cx="${px + M}" cy="${py + M}" r="${1.5 + rnd(i, 23) * 1.5}" fill="#b9a6b3" opacity="${Math.max(0, 0.6 - s * 0.07)}"/>`
  }
  return out
}
const dust = (x, y, s) => grit(x, y, s, -1, 10)

// ------------------------------------------------------------------ whole-frame satsuei (linear light)
/** Para: a soft lift of the picture spreading from the light (up to 8%), the haze a camera sees looking toward a sun. */
const PARA = new Float32Array(W * H)
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) PARA[y * W + x] = 1 + 0.08 * Math.max(0, 1 - Math.hypot((x / W - lightAt.x) * 1.2, (y / H - lightAt.y) * 0.55))
function noise(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 } }
const GLOW = [{ f: 0.004, w: 1, t: [1, 1, 1] }, { f: 0.015, w: 0.6, t: [1, 1, 1] }, { f: 0.04, w: 0.35, t: [1, 0.85, 0.65] }, { f: 0.09, w: 0.2, t: [1, 0.8, 0.58] }]
async function satsuei(rgb, i, impactK, at) {
  const px = W * H
  // Bloom in LINEAR light: highlights above 0.45 linear luma, blurred at 4 radii, the two outer ones warm.
  const hi = Buffer.alloc(px * 3)
  for (let p = 0; p < px; p++) {
    const r = S2L[rgb[p * 3]], g = S2L[rgb[p * 3 + 1]], b = S2L[rgb[p * 3 + 2]], l = 0.2126 * r + 0.7152 * g + 0.0722 * b
    const k = Math.max(0, l - 0.45) / 0.55
    hi[p * 3] = Math.round(255 * r * k); hi[p * 3 + 1] = Math.round(255 * g * k); hi[p * 3 + 2] = Math.round(255 * b * k)
  }
  const qw = Math.round(W / 4), qh = Math.round(H / 4)
  const small = await sharp(hi, { raw: { width: W, height: H, channels: 3 } }).resize(qw, qh).raw().toBuffer()
  const bl = await Promise.all(GLOW.map(gl => sharp(small, { raw: { width: qw, height: qh, channels: 3 } }).blur(Math.max(0.5, gl.f * H / 4)).resize(W, H).raw().toBuffer()))
  const strength = (LIT ? 0.2 : 0.45) + (impactK != null ? 1.1 * Math.max(0, 1 - impactK / 5) : 0)
  const rand = noise(1000 + i * 7919), sigma = 0.022
  // Chromatic aberration: radial around the impact point only, up to 3 px, fading with distance, first 2 frames.
  const caMax = impactK != null && impactK <= 2 && at ? 3 : 0, caR = 0.35 * H
  const out = Buffer.alloc(px * 3)
  for (let y = 0; y < H; y++) {
    const vy = (y / H - 0.5) * 2
    for (let x = 0; x < W; x++) {
      const p = y * W + x
      const vx = (x / W - 0.5) * 2, vig = 1 - 0.14 * Math.min(1, (vx * vx * 0.6 + vy * vy * 0.5))
      const para = PARA[p]
      const grain = (rand() + rand() + rand() - 1.5) * sigma * 1.4
      for (let k = 0; k < 3; k++) {
        let src = p
        if (caMax && k !== 1) {
          const dx = x - at.x, dy = y - at.y, d = Math.hypot(dx, dy) + 1, amt = caMax * Math.max(0, 1 - d / caR) * (k === 0 ? 1 : -1)
          src = Math.max(0, Math.min(H - 1, Math.round(y + dy / d * amt))) * W + Math.max(0, Math.min(W - 1, Math.round(x + dx / d * amt)))
        }
        let v = S2L[rgb[src * 3 + k]]
        for (let n = 0; n < GLOW.length; n++) v += strength * GLOW[n].w * GLOW[n].t[k] * bl[n][p * 3 + k] / 255
        v *= vig * (k === 0 ? para : k === 1 ? 1 + (para - 1) * 0.6 : 1)
        out[p * 3 + k] = L2S(v + grain * (0.25 + v))
      }
    }
  }
  return out
}

/** sharp refuses layers larger than the base or hanging off it; crop each layer to the canvas. */
async function clip(l) {
  const m = await sharp(l.input).metadata()
  const x0 = Math.max(0, l.left), y0 = Math.max(0, l.top), x1 = Math.min(CW, l.left + m.width), y1 = Math.min(CH, l.top + m.height)
  if (x0 === l.left && y0 === l.top && x1 === l.left + m.width && y1 === l.top + m.height) return l
  if (x1 <= x0 || y1 <= y0) return { ...l, input: { create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }, left: 0, top: 0 }
  const input = await sharp(l.input).extract({ left: x0 - l.left, top: y0 - l.top, width: x1 - x0, height: y1 - y0 }).png().toBuffer()
  return { ...l, input, left: x0, top: y0 }
}

// ------------------------------------------------------------------ living camera
// A slow push-in that accelerates into the hit, a punch-in and decaying shake on the hit, an ease back out on the
// release, and a track that follows a third of the body's travel. The plate sits at half depth (parallax).
const hipsX = g => L.hipsX[g]
const smooth = t => t * t * (3 - 2 * t)
const PUSH = 0.045, PUNCH = 0.03, BG_DEPTH = 0.5, SHAKE = 0.0075
function camera(i) {
  const t = timeline[i], s = afterHit(i)
  let zoom
  if (i < hitAt) zoom = 1 + PUSH * Math.pow(i / hitAt, 2)
  else if (t.hit !== undefined) zoom = 1 + PUSH + PUNCH * (t.hit === 0 ? 1 : Math.max(0, 1 - t.hit / 5))
  else zoom = 1 + PUSH * (1 - smooth(Math.min(1, s / 30)))
  const k = t.hit !== undefined ? t.hit : s > 0 ? HITSTOP - 1 + s : null
  let sx = 0, sy = 0
  if (k !== null && k < 12) { const amp = SHAKE * H * Math.exp(-k / 3); sx = Math.sin(k * 2.3 + 0.5) * amp; sy = Math.cos(k * 3.1) * amp * 0.6 }
  const bump = k !== null && k < 8 ? -0.007 * W * Math.exp(-k / 2) : 0
  return { zoom, x: 0.33 * (hipsX(t.g) - hipsX(0)) + sx + bump, y: sy }
}
function viewRect(cam, depth) {
  const z = 1 + (cam.zoom - 1) * depth, cw = Math.round(W / z), ch = Math.round(H / z)
  return { left: Math.round(M + (W - cw) / 2 + cam.x * depth), top: Math.round(M + (H - ch) / 2 + cam.y * depth), width: cw, height: ch }
}
const toScreen = (r, x, y) => ({ x: (x + M - r.left) * W / r.width, y: (y + M - r.top) * H / r.height })

// ------------------------------------------------------------------ living background (BG layers, cloud slide, light)
// The painted plate is split the way an anime BG is: the open SKY (inpainted where buildings and posts stood, so it can
// slide), the BOOK (skyline, walls: one flat layer at the depth where the floor ends), and the FLOOR, whose depth grows
// row by row toward the camera so the floor under the feet moves exactly with them (a floor at half depth lets the feet
// skate). The clouds drift, faster overhead than at the horizon, and stop with the hitstop. Backlit, the sun breathes and
// throws faint rays across the sky. The plate is read at a quarter of its size.
const SKY_DEPTH = 0.12, DRIFT = 20 // px a second at the top of the sky
const living = BARE ? null : await (async () => {
  const plate = await sharp(bg).raw().toBuffer()
  const S = 4, sw = Math.round(CW / S), sh = Math.round(CH / S)
  const sm = await sharp(plate, { raw: { width: CW, height: CH, channels: 3 } }).resize(sw, sh).blur(1).raw().toBuffer()
  const E = new Float32Array(sw * sh)
  for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) {
    let g = 0
    for (let k = 0; k < 3; k++) g += Math.abs(sm[(y * sw + x + 1) * 3 + k] - sm[(y * sw + x - 1) * 3 + k]) + Math.abs(sm[((y + 1) * sw + x) * 3 + k] - sm[((y - 1) * sw + x) * 3 + k])
    E[y * sw + x] = g
  }
  const rowE = Array.from({ length: sh }, (_, y) => { let t = 0; for (let x = 1; x < sw - 1; x++) t += E[y * sw + x]; return t / sw })
  const toS = cy => cy * S - M // a 1/4-size row as a screen row
  // The horizon band: the strongest row of edges in the middle of the picture (the skyline or the parapet's top).
  let yh = -1
  for (let y = Math.round((0.35 * H + M) / S); y < Math.round((0.75 * H + M) / S); y++) if (yh < 0 || rowE[y] > rowE[yh]) yh = y
  // Where the floor ends (a wall's foot): the next strong row of edges below it, above the feet. None: the band itself.
  const floorRows = rowE.slice(Math.round((floorY + M) / S), sh).sort((a, b) => a - b)
  const floorMed = floorRows[Math.floor(floorRows.length / 2)] ?? 0
  let yf = yh
  for (let y = yh + Math.round(40 / S); y < Math.round((floorY - 60 + M) / S); y++) if (rowE[y] > 0.5 * rowE[yh] && rowE[y] > 2 * floorMed && (yf === yh || rowE[y] > rowE[yf])) yf = y
  // Structures standing in the sky are strong edges joined to the horizon band; clouds float free of it.
  const vals = []
  for (let y = 1; y < yh; y++) for (let x = 1; x < sw - 1; x++) vals.push(E[y * sw + x])
  vals.sort((a, b) => a - b)
  const T = Math.max(60, vals[Math.floor(vals.length * 0.97)] ?? 60)
  const edge = new Uint8Array(sw * sh)
  for (let p = 0; p < sw * sh; p++) if (E[p] > T) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = p + dy * sw + dx; if (q >= 0 && q < sw * sh) edge[q] = 1 }
  const held = new Uint8Array(sw * sh), stack = []
  for (let y = yh - 2; y <= yh + 2; y++) for (let x = 0; x < sw; x++) { const p = y * sw + x; if (edge[p]) { held[p] = 1; stack.push(p) } }
  while (stack.length) {
    const p = stack.pop(), x = p % sw, y = (p - x) / sw
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx < 0 || xx >= sw || yy < 0 || yy > yh + 2) continue
      const q = yy * sw + xx
      if (edge[q] && !held[q]) { held[q] = 1; stack.push(q) }
    }
  }
  const top = new Int32Array(sw).fill(yh)
  for (let x = 0; x < sw; x++) for (let y = 0; y < yh; y++) if (held[y * sw + x]) { top[x] = y; break }
  const line = new Float32Array(CW) // per canvas column: the first canvas row that is not sky
  for (let x = 0; x < CW; x++) { const c = Math.min(sw - 1, Math.floor(x / S)); line[x] = Math.min(top[c], top[Math.max(0, c - 1)], top[Math.min(sw - 1, c + 1)]) * S - 2 }
  const mask = new Float32Array(CW * CH)
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) mask[y * CW + x] = Math.max(0, Math.min(1, (line[x] - y) / 3))
  // The sky with the structures painted out, row by row from the sky on either side.
  const sky = Buffer.from(plate), lastSky = Math.ceil(Math.max(...line))
  for (let y = 0; y <= Math.min(CH - 1, lastSky); y++) {
    let prev = -1
    for (let x = 0; x <= CW; x++) {
      const isSky = x < CW && mask[y * CW + x] >= 1
      if (x < CW && !isSky) continue
      const a = prev, b = x < CW ? x : -1
      for (let k = a + 1; k < (b < 0 ? CW : b); k++) for (let c = 0; c < 3; c++) {
        const va = a >= 0 ? plate[(y * CW + a) * 3 + c] : -1, vb = b >= 0 ? plate[(y * CW + b) * 3 + c] : -1
        sky[(y * CW + k) * 3 + c] = va < 0 && vb < 0 ? (y > 0 ? sky[((y - 1) * CW + k) * 3 + c] : 0) : va < 0 ? vb : vb < 0 ? va : Math.round(va + (vb - va) * (k - a) / (b - a))
      }
      prev = x
    }
  }
  const yhS = toS(yh), yfS = toS(yf)
  const law = ys => (ys - H / 2) / Math.max(1, floorY - H / 2) // a floor row's depth, 1 at the feet
  const book = Math.max(0.3, Math.min(1, law(yfS)))
  // Faint rays and a breathing glow from a sun in the picture (output space, 1/4 size).
  let rays = null
  if (LIGHTING.back) {
    const rw = Math.round(W / S), rh = Math.round(H / S), sx = lightAt.x * rw, sy = lightAt.y * rh
    rays = { w: rw, h: rh, ang: new Float32Array(rw * rh), fall: new Float32Array(rw * rh), glow: new Float32Array(rw * rh) }
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
      const dx = x - sx, dy = y - sy, r = Math.hypot(dx, dy) / rh, p = y * rw + x
      rays.ang[p] = Math.atan2(dy, dx); rays.fall[p] = Math.exp(-r / 0.45) * Math.min(1, r / 0.05); rays.glow[p] = Math.exp(-(r * r) / 0.004)
    }
  }
  return { plate, sky, mask, yh: yhS, yf: yfS, book, law, rays, rowDepth: ys => ys < yfS ? book : Math.max(book, law(ys)) }
})()
const SUN_LIN = LIGHT.map(v => S2L[v])
/**
 * The background for frame i, seen through camera `cam`, sized to the depth-1 view rect `r` (BG layers + light).
 * `shade`: this frame's shadows as a multiplier on the canvas (RGB, 255 = none). They lie on the floor, so they move
 * with the floor's rows, never sliding over it.
 */
async function livingView(i, cam, r, shade) {
  const t = timeline[i], tm = (i < hitAt ? i : afterHit(i) > 0 ? hitAt + afterHit(i) : hitAt) / FPS
  const rw = r.width, rh = r.height, out = Buffer.alloc(rw * rh * 3)
  const { plate, sky, mask, rays } = living
  const breathe = 1 + 0.12 * Math.sin(tm * 2.2), phase = tm * 0.05
  const hit = t.hit !== undefined ? Math.max(0, 1 - t.hit / 5) : 0
  for (let v = 0; v < rh; v++) {
    const yo = v * H / rh
    // The book or floor row (depth from the row), and the sky (far, sliding).
    const d = living.rowDepth(yo), zd = 1 + (cam.zoom - 1) * d
    const ys = M + (H - H / zd) / 2 + cam.y * d + yo / zd
    const zs = 1 + (cam.zoom - 1) * SKY_DEPTH, yss = M + (H - H / zs) / 2 + cam.y * SKY_DEPTH + yo / zs
    const y0 = Math.max(0, Math.min(CH - 2, Math.floor(ys))), fy = Math.max(0, Math.min(1, ys - y0))
    const s0 = Math.max(0, Math.min(CH - 2, Math.floor(yss))), sfy = Math.max(0, Math.min(1, yss - s0))
    const drift = DRIFT * tm * smooth(Math.max(0, Math.min(1, (living.yh + M - yss) / (0.3 * H))))
    const left = M + (W - W / zd) / 2 + cam.x * d, sleft = M + (W - W / zs) / 2 + cam.x * SKY_DEPTH - drift
    for (let u = 0; u < rw; u++) {
      const xo = u * W / rw
      const xs = left + xo / zd, x0 = Math.max(0, Math.min(CW - 2, Math.floor(xs))), fx = Math.max(0, Math.min(1, xs - x0))
      const p00 = y0 * CW + x0, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
      const m = mask[p00] * w00 + mask[p00 + 1] * w10 + mask[p00 + CW] * w01 + mask[p00 + CW + 1] * w11
      const o = (v * rw + u) * 3
      let sxs = sleft + xo / zs
      // Mirrored, not wrapped, past the edge: a painted sky doesn't tile, so a long drift folds back with no seam.
      const P = 2 * (CW - 1), t = ((sxs % P) + P) % P
      sxs = t <= CW - 1 ? t : P - t
      const sx0 = Math.min(CW - 2, Math.floor(sxs)), sfx = Math.min(1, sxs - sx0), q00 = s0 * CW + sx0
      let ray = 0
      if (rays) {
        const rp = Math.min(rays.h - 1, Math.floor(yo / H * rays.h)) * rays.w + Math.min(rays.w - 1, Math.floor(xo / W * rays.w))
        const a = rays.ang[rp] + phase
        ray = (Math.pow(0.5 + 0.5 * Math.sin(a * 23), 6) * 0.6 + Math.pow(0.5 + 0.5 * Math.sin(a * 9 + 1.3), 4) * 0.4) * rays.fall[rp] * 0.16 * breathe + rays.glow[rp] * (0.35 * breathe + 0.6 * hit)
      }
      for (let k = 0; k < 3; k++) {
        const b = plate[p00 * 3 + k] * w00 + plate[(p00 + 1) * 3 + k] * w10 + plate[(p00 + CW) * 3 + k] * w01 + plate[(p00 + CW + 1) * 3 + k] * w11
        let val = shade ? b * (shade[p00 * 3 + k] * w00 + shade[(p00 + 1) * 3 + k] * w10 + shade[(p00 + CW) * 3 + k] * w01 + shade[(p00 + CW + 1) * 3 + k] * w11) / 255 : b
        if (m > 0) {
          const sk = sky[q00 * 3 + k] * (1 - sfx) * (1 - sfy) + sky[(q00 + 1) * 3 + k] * sfx * (1 - sfy) + sky[(q00 + CW) * 3 + k] * (1 - sfx) * sfy + sky[(q00 + CW + 1) * 3 + k] * sfx * sfy
          val = b + (sk - b) * m
        }
        if (ray > 0) val = L2S(S2L[Math.max(0, Math.min(255, Math.round(val)))] + ray * SUN_LIN[k] * (0.4 + 0.6 * m))
        out[o + k] = Math.max(0, Math.min(255, Math.round(val)))
      }
    }
  }
  return sharp(out, { raw: { width: rw, height: rh, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
}

// ------------------------------------------------------------------ ghost fists (obake) on the strike drawings
const order = job.exposure.map(e => String(e[0]))
async function ghostOf(f, opacity) {
  const c = cels[f], R = Math.round(0.2 * CEL_W)
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${c.m.w}" height="${c.m.h}"><defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="0.6" stop-color="#fff" stop-opacity="0.6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><ellipse cx="${c.tip.x - R * 0.35}" cy="${c.tip.y}" rx="${R * 1.3}" ry="${R * 0.7}" fill="url(#g)"/></svg>`)
  const K = 21 // horizontal box blur along the punch (sharp needs a kernel at least 3 rows tall)
  const masked = await sharp(BARE ? c.img : graded[f]).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
  return sharp(masked).convolve({ width: K, height: 3, kernel: [...Array(K).fill(0), ...Array(K).fill(1), ...Array(K).fill(0)] }).ensureAlpha().linear([1, 1, 1, opacity], [0, 0, 0, 0]).png().toBuffer()
}
const STRIKE = new Set(order.filter(f => Number(f) >= STRIKE_FROM && Number(f) < Number(CONTACT)))
const ghosts = {}
if (!BARE) for (let e = 0; e < order.length; e++) {
  const f = order[e]
  if (!STRIKE.has(f) && f !== CONTACT) continue
  const list = []
  if (e > 0 && Number(order[e - 1]) >= STRIKE_FROM - 2) list.push({ f: order[e - 1], img: await ghostOf(order[e - 1], 0.3) })
  if (e > 1 && Number(order[e - 2]) >= STRIKE_FROM) list.push({ f: order[e - 2], img: await ghostOf(order[e - 2], 0.15) })
  ghosts[f] = list
}
// Holds stay pixel-identical (no breathing scale): a redrawn or warped hold boils, the clearest AI tell.

// ------------------------------------------------------------------ more effects
/** Focus lines: light wedges from the frame edge toward the hit, redrawn on 2s, fading over the hitstop. */
function focusLines(cx, cy, k) {
  const fade = Math.max(0, 1 - k / 7), seed = Math.floor(k / 2) * 2 + 1
  let out = ''
  for (let n = 0; n < 60; n++) {
    const cl = Math.floor(rnd(n, 30) * 14), a = (cl / 14) * 2 * Math.PI + (rnd(cl, 35 + seed) - 0.5) * 0.3 + (rnd(n, 31 + seed) - 0.5) * 0.18
    const r0 = 0.2 * H * (0.8 + 0.6 * rnd(n, 32 + seed)), r1 = 1.4 * H, w = 2 + rnd(n, 33 + seed) * 10
    const nx = -Math.sin(a), ny = Math.cos(a), ex = cx + M + Math.cos(a) * r1, ey = cy + M + Math.sin(a) * r1
    out += `<polygon points="${cx + M + Math.cos(a) * r0},${cy + M + Math.sin(a) * r0} ${ex + nx * w},${ey + ny * w} ${ex - nx * w},${ey - ny * w}" fill="#fff4e4" opacity="${(0.3 + 0.35 * rnd(n, 34)) * fade}"/>`
  }
  return out
}
/** Floor dust kicked out both ways from the planted front shoe when the weight slams through it. */
const slamDust = (x, y, s, halfLen) => grit(x - halfLen, y, s, -1, 8) + grit(x + halfLen, y, s, 1, 5)
/**
 * The dust the slam raised, hanging low and settling: soft puffs either side of the front shoe that swell, lift a
 * little, then sink back and thin out over a second (s: frames after the freeze ends).
 */
function settle(x, y, s, halfLen) {
  if (s < 1 || s > 26) return ''
  const k = s / 26, a = 0.2 * Math.sin(Math.PI * Math.min(1, s / 4) / 2) * (1 - k) * (1 - k)
  let out = ''
  for (let n = 0; n < 5; n++) {
    const dir = n % 2 ? 1 : -1, spread = halfLen + 18 + (10 + 26 * rnd(n, 61)) * Math.pow(k, 0.5) * 2.2
    const lift = 26 * Math.sin(Math.PI * Math.min(1, k * 1.6)) * (0.6 + 0.4 * rnd(n, 62))
    out += `<ellipse cx="${x + dir * spread + M}" cy="${y - 6 - lift + M}" rx="${30 + 40 * k + 14 * rnd(n, 63)}" ry="${8 + 9 * k}" fill="#cbbcc6" opacity="${a * (0.7 + 0.3 * rnd(n, 64))}" filter="url(#db)"/>`
  }
  return out
}
const MOTE = `rgb(${LIGHT.map(v => Math.round(v + (255 - v) * 0.6))})`
/** Dust motes drifting through the low sun; they freeze with the hitstop, then the shockwave throws them outward. */
function motes(i, fistAt) {
  const tm = i < hitAt ? i : afterHit(i) > 0 ? hitAt + afterHit(i) : hitAt
  const s = afterHit(i)
  let out = '<defs><filter id="mb" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="4"/></filter><filter id="db" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="7"/></filter></defs>'
  for (let n = 0; n < 44; n++) {
    const d = 0.35 + 1.3 * rnd(n, 51)
    let x = ((rnd(n, 52) * CW - tm * (0.5 + 0.7 * rnd(n, 53)) * d * 1.6) % CW + CW) % CW
    let y = rnd(n, 54) * floorY * 0.95 + Math.sin(tm / 17 + n) * 10 * d
    if (s > 0) {
      const dx = x - M - fistAt.x, dy = y - M - fistAt.y, dist = Math.hypot(dx, dy) + 1
      const push = 300 * Math.exp(-dist / 380) * (1 - Math.exp(-s / 3))
      x += dx / dist * push; y += dy / dist * push
    }
    const r = 1.2 + 2.6 * d
    out += `<circle cx="${x}" cy="${y}" r="${r}" fill="${MOTE}" opacity="${0.22 + 0.3 * rnd(n, 55)}"${d > 1.2 ? ' filter="url(#mb)"' : ''}/>`
  }
  return out
}
/** Shockwave refraction: an expanding ring that bends the picture behind it, applied to the finished frame. */
function refract(rgb, cx, cy, R, amp, w) {
  const src = Buffer.from(rgb)
  const x0 = Math.max(0, Math.floor(cx - R - w)), x1 = Math.min(W - 1, Math.ceil(cx + R + w))
  const y0 = Math.max(0, Math.floor(cy - R - w)), y1 = Math.min(H - 1, Math.ceil(cy + R + w))
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy), u = (r - R) / w
    if (Math.abs(u) >= 1 || r < 1) continue
    const d = amp * Math.cos(u * Math.PI / 2), sr = (r - d) / r
    const sxp = Math.max(0, Math.min(W - 1, Math.round(cx + dx * sr))), syp = Math.max(0, Math.min(H - 1, Math.round(cy + dy * sr)))
    const lift = 1 + 0.12 * Math.cos(u * Math.PI / 2)
    for (let k = 0; k < 3; k++) rgb[(y * W + x) * 3 + k] = Math.min(255, Math.round(src[(syp * W + sxp) * 3 + k] * lift))
  }
}
const frontAt = (() => { const c = cels[CONTACT], fs = frontShoe(c.m); return { x: c.left + (fs.heel + fs.toe) / 2, y: c.top + fs.sole, half: (fs.toe - fs.heel) / 2 } })()

// ------------------------------------------------------------------ render
const video = OUT + '.video.mp4'
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-tune', 'animation', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', video])
let ffErr = ''; ff.stderr.on('data', d => { ffErr = (ffErr + d).slice(-4000) })
// Resolves with the exit code, or with the error when ffmpeg can't start (not installed): never hangs either way.
const ffDone = new Promise(r => { ff.on('close', r); ff.on('error', r) })
let ffGone = false
ffDone.then(() => { ffGone = true })
ff.stdin.on('error', () => {}) // EPIPE when ffmpeg dies mid-frame: the exit code below reports it
const encodeError = code => new Error(code instanceof Error ? `ffmpeg couldn’t be started: ${code.message}` : `ffmpeg couldn’t encode the shot: ${ffErr.trim().split('\n').slice(-2).join(' ') || `code ${code}`}`)
if (KEEP) mkdirSync(KEEP, { recursive: true })
const t0 = Date.now()
const camLog = []
for (let i = 0; i < N; i++) {
  const t = timeline[i], c = cels[t.cel], bag = await bagLayer(i), s = afterHit(i)
  const cam = BARE ? { zoom: 1, x: 0, y: 0 } : camera(i)
  const r = viewRect(cam, 1)
  camLog.push({ i, zoom: +cam.zoom.toFixed(4), x: +cam.x.toFixed(1), y: +cam.y.toFixed(1) })
  // Shadows on the floor, as one multiplier the background is painted through.
  const shadeLayers = []
  if (!BARE) {
    if (GROUND) {
      for (const sh of standShadows) shadeLayers.push({ input: sh, left: M + standAt.dx, top: M + standAt.dy, blend: 'multiply' })
      if (bagShadow) shadeLayers.push({ input: bagShadow, left: Math.round(M + standAt.dx + bagShadowDx(bag.th)), top: M, blend: 'multiply' })
      for (const sh of shadowCache[t.cel]) shadeLayers.push({ input: sh, left: M + c.shadowAt.dx, top: M + c.shadowAt.dy, blend: 'multiply' })
    } else {
      for (const sh of shadowCache[t.cel]) shadeLayers.push({ input: sh.img, left: sh.left + M, top: sh.top + M, blend: 'multiply' })
      shadeLayers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}">${contact2D(c)}${bag2D(bag.th)}</svg>`), left: 0, top: 0, blend: 'multiply' })
    }
  }
  const shade = shadeLayers.length ? await sharp({ create: { width: CW, height: CH, channels: 3, background: { r: 255, g: 255, b: 255 } } }).composite(await Promise.all(shadeLayers.map(clip))).removeAlpha().raw().toBuffer() : null
  const bgView = living ? await livingView(i, cam, r, shade) : await sharp(bg).extract(viewRect(cam, BG_DEPTH)).resize(r.width, r.height).png().toBuffer()
  const layers = [{ input: bgView, left: r.left, top: r.top }]
  if (!BARE) {
    let back = ''
    if (t.hit !== undefined && t.hit >= 1) back += focusLines(fist.x, fist.y, t.hit - 1)
    if (s > 0 && s <= 2) back += focusLines(fist.x, fist.y, HITSTOP - 1 + s)
    if (back) layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}">${back}</svg>`), left: 0, top: 0 })
  }
  if (standLayer) layers.push({ input: standLayer, left: M + standAt.dx, top: M + standAt.dy })
  layers.push({ input: bag.input, left: bag.left, top: bag.top })
  if (!BARE && i < hitAt) for (const gh of ghosts[t.cel] ?? []) { const gc = cels[gh.f]; layers.push({ input: gh.img, left: gc.left + M, top: gc.top + M, blend: 'screen' }) }
  layers.push({ input: BARE ? c.img : graded[t.cel], left: c.left + M + (BARE ? 0 : shiver(i)), top: c.top + M })
  let fx = ''
  if (!BARE) {
    fx += motes(i, fist)
    if (t.hit !== undefined && t.hit >= 1) fx += impact(fist.x, fist.y, t.hit - 1)
    if (s > 0 && s < 12) fx += debris(fist.x + 20, fist.y, s)
    if (t.g >= PUSH_OFF[0] && t.g <= PUSH_OFF[1] && i < hitAt) { const [x, y] = L.rearToe[t.g]; fx += dust(x, Math.min(y, floorY), t.g - PUSH_OFF[0]) }
    if (t.hit !== undefined && t.hit >= 1) fx += slamDust(frontAt.x, frontAt.y, t.hit - 1, frontAt.half)
    else if (s > 0 && s < 4) fx += slamDust(frontAt.x, frontAt.y, HITSTOP - 1 + s, frontAt.half)
    if (s > 0) fx += settle(frontAt.x, frontAt.y, s, frontAt.half)
  }
  if (fx) layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}">${fx}</svg>`), left: 0, top: 0 })
  const canvas = await sharp(bg).composite(await Promise.all(layers.map(clip))).png({ compressionLevel: 0 }).toBuffer()
  let rgb = await sharp(canvas).extract(r).resize(W, H, { kernel: 'lanczos3' }).removeAlpha().raw().toBuffer()
  if (!BARE) {
    const fs = toScreen(r, fist.x, fist.y)
    if (t.hit === 0) {
      // Impact frame: a two-tone negative of the hit, ink black on hot white with a red cast.
      const g = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).greyscale().negate().linear(2.2, -150).raw().toBuffer()
      rgb = Buffer.alloc(W * H * 3)
      for (let p = 0; p < W * H; p++) { const v = g[p] / 255; rgb[p * 3] = Math.round(26 + 229 * v); rgb[p * 3 + 1] = Math.round(4 + 238 * v); rgb[p * 3 + 2] = Math.round(10 + 228 * v) }
    } else {
      const wave = t.hit !== undefined ? t.hit - 1 : s > 0 ? HITSTOP - 1 + s : -1
      if (wave >= 0 && wave < 6) refract(rgb, fs.x + 30, fs.y, (90 + wave * 120) * W / r.width, 12 * (1 - wave / 6), 18 + wave * 3)
      rgb = await satsuei(rgb, i, t.hit !== undefined ? t.hit : s > 0 && s < 6 ? HITSTOP + s : null, fs)
      if (t.hit === 1) { for (let p = 0; p < rgb.length; p++) rgb[p] = Math.min(255, rgb[p] + 64) }
    }
  }
  if (KEEP) await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(KEEP, `${String(i).padStart(4, '0')}.png`))
  if (ffGone) throw encodeError(await ffDone)
  // Wait for room in the pipe, or for ffmpeg to end (a drain that never comes would hang the render).
  if (!ff.stdin.write(rgb)) await Promise.race([new Promise(res => ff.stdin.once('drain', res)), ffDone])
  console.log(`FRAME ${i + 1} ${N}`)
}
ff.stdin.end()
{ const code = await ffDone; if (code !== 0) throw encodeError(code) }

// ------------------------------------------------------------------ sound on picture events, then mux
const ev = [
  { frame: timeline.findIndex(t => t.g === STRIKE_FROM), kind: 'scuff' },
  { frame: hitAt - 1, kind: 'whoosh', lead: hitAt - 1 - timeline.findIndex(t => t.g === WHOOSH_FROM) },
  { frame: hitAt - 1, kind: 'impact' }, // on the clean contact frame
  { frame: hitAt + HITSTOP + 1, kind: 'chain' },
  { frame: hitAt + HITSTOP + Math.round(bagPeriod * FPS / 2), kind: 'creak' },
  { frame: timeline.findIndex(t => t.g === EXHALE_AT), kind: 'exhale' },
  { frame: hitAt - 1, kind: 'scuff' }, // the front foot takes the weight at contact
  { frame: hitAt + HITSTOP, kind: 'exhale' },
].filter(e => e.frame >= 0 && e.frame < N && (e.kind !== 'whoosh' || e.lead > 0))
let loud = null
if (!BARE) {
  loud = mixSound(ev, N, FPS, OUT + '.wav', job.sfxDir)
  const mux = spawn('ffmpeg', ['-v', 'error', '-y', '-i', video, '-i', OUT + '.wav', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-shortest', '-movflags', '+faststart', OUT])
  let muxErr = ''; mux.stderr.on('data', d => { muxErr = (muxErr + d).slice(-4000) })
  const muxCode = await new Promise(r => { mux.on('close', r); mux.on('error', r) })
  if (muxCode !== 0) throw new Error(`ffmpeg couldn’t add the sound: ${muxCode instanceof Error ? muxCode.message : muxErr.trim().split('\n').slice(-2).join(' ')}`)
} else {
  renameSync(video, OUT)
}
const report = {
  out: OUT, frames: N, seconds: +(N / FPS).toFixed(2), hitAt, hitstop: HITSTOP, renderSecPerFrame: +((Date.now() - t0) / 1000 / N).toFixed(2),
  pxPerM: +pxPerM.toFixed(1), floorY, celWidth: CEL_W, placement: job.placement,
  bag: { scale: +bagScale.toFixed(3), chainLenM: +chainLenM.toFixed(2), periodSec: +bagPeriod.toFixed(2) },
  cels: Object.fromEntries(Object.entries(cels).map(([f, c]) => [f, { scaleDev: c.scaleDev, footLock: c.lock }])),
  sound: loud, events: ev, camera: camLog,
}
writeFileSync(OUT.replace(/\.mp4$/, '.report.json'), JSON.stringify(report, null, 1))
console.log('REPORT ' + JSON.stringify(report))
