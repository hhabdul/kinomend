import 'server-only'
import sharp from 'sharp'
import type { Crop } from './guides'

/**
 * Registers a drawn cel onto its pose guide: the similarity transform (uniform scale and translation) that best
 * overlaps the drawing's silhouette with the guide's inside the shot's square crop. The overlap doubles as the
 * pose score, with separate checks for the legs and for each shoe's contact with the floor.
 */

const N = 192 // mask resolution for the search

async function mask(input: string | Buffer, size: number, crop?: Crop): Promise<Uint8Array> {
  let img = sharp(input).ensureAlpha()
  if (crop) {
    const m = await sharp(input).metadata()
    const ext = { left: Math.max(0, -crop.left), top: Math.max(0, -crop.top), right: Math.max(0, crop.left + crop.size - (m.width ?? 0)), bottom: Math.max(0, crop.top + crop.size - (m.height ?? 0)), background: { r: 0, g: 0, b: 0, alpha: 0 } }
    const padded = await sharp(input).ensureAlpha().extend(ext).png().toBuffer()
    img = sharp(padded).extract({ left: Math.max(0, crop.left), top: Math.max(0, crop.top), width: crop.size, height: crop.size })
  }
  const a = await sharp(await img.png().toBuffer()).resize(size, size, { fit: 'fill' }).extractChannel(3).raw().toBuffer()
  const m = new Uint8Array(size * size)
  for (let i = 0; i < m.length; i++) m[i] = a[i] > 100 ? 1 : 0
  return m
}

function bbox(m: Uint8Array, n: number) {
  let x0 = n, x1 = -1, y0 = n, y1 = -1, count = 0
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y * n + x]) { count++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  return { x0, x1, y0, y1, count }
}

/** IoU of drawing mask d mapped by (s, tx, ty) against guide g, sampled in guide space from row yFrom down. */
function iou(d: Uint8Array, g: Uint8Array, n: number, s: number, tx: number, ty: number, yFrom = 0) {
  let inter = 0, union = 0
  for (let y = yFrom; y < n; y++) {
    const sy = Math.round((y - ty) / s)
    for (let x = 0; x < n; x++) {
      const sx = Math.round((x - tx) / s)
      const a = sx >= 0 && sy >= 0 && sx < n && sy < n ? d[sy * n + sx] : 0
      const b = g[y * n + x]
      if (a && b) inter++
      if (a || b) union++
    }
  }
  return union ? inter / union : 0
}

export type Registration = {
  s: number; tx: number; ty: number
  iou: number
  /** IoU of the bottom 45% of the figure (legs and feet drift most). */
  lowerIou: number
  /** Drawing's lowest pixel minus the guide's, in % of figure height. */
  floorGap: number
  soleContact: number
  /** Contact of the planted front shoe with its own floor line (0..1). */
  soleFront: number
  /** Contact of the rear shoe, or null when its heel is lifted in the guide (too few pixels to score). */
  soleRear: number | null
  /** Where the cel goes in shot pixels (a square of this width). */
  place: { left: number; top: number; width: number }
}

export async function register(drawing: string | Buffer, guide: string, crop: Crop): Promise<Registration | null> {
  const g = await mask(guide, N, crop), d = await mask(drawing, N)
  const gb = bbox(g, N), db = bbox(d, N)
  if (!db.count || !gb.count) return null
  // Start: match heights and bottoms (the feet), centre horizontally; then a coarse-to-fine local search.
  const s0 = (gb.y1 - gb.y0) / (db.y1 - db.y0)
  let best = { s: s0, tx: (gb.x0 + gb.x1) / 2 - ((db.x0 + db.x1) / 2) * s0, ty: gb.y1 - db.y1 * s0, iou: -1 }
  best.iou = iou(d, g, N, best.s, best.tx, best.ty)
  for (const [ds, dt, steps] of [[0.03, 6, 3], [0.01, 2, 3], [0.004, 1, 2]]) {
    let improved = true
    while (improved) {
      improved = false
      const c = best
      // One sweep is ~150 overlap counts (tens of ms); let the server answer requests between sweeps.
      await new Promise(r => setImmediate(r))
      for (let i = -steps; i <= steps; i++) for (let j = -steps; j <= steps; j++) for (let k = -1; k <= 1; k++) {
        const s = c.s * (1 + k * ds), tx = c.tx + i * dt, ty = c.ty + j * dt
        if (s < s0 * 0.75 || s > s0 * 1.3) continue
        const v = iou(d, g, N, s, tx, ty)
        if (v > best.iou + 1e-4) { best = { s, tx, ty, iou: v }; improved = true }
      }
    }
  }
  const yLegs = Math.round(gb.y1 - 0.45 * (gb.y1 - gb.y0))
  const lowerIou = iou(d, g, N, best.s, best.tx, best.ty, yLegs)
  const floorGap = +(((db.y1 * best.s + best.ty) - gb.y1) / (gb.y1 - gb.y0) * 100).toFixed(1)

  // Per-shoe floor contact. The camera sits at chest height, so the near shoe stands lower on screen than the far
  // one: each shoe gets its own floor line (its lowest row), from column clusters in the bottom 12% of the figure.
  const band = Math.max(3, Math.round(0.03 * (gb.y1 - gb.y0)))
  const yFeet = Math.round(gb.y1 - 0.12 * (gb.y1 - gb.y0))
  const low = new Int32Array(N).fill(-1)
  for (let x = 0; x < N; x++) for (let y = Math.min(N - 1, gb.y1); y >= yFeet; y--) if (g[y * N + x]) { low[x] = y; break }
  const shoes: { x0: number; x1: number; floor: number }[] = []
  let cur: { x0: number; x1: number; floor: number } | null = null, gap = 0
  for (let x = 0; x <= N; x++) {
    if (x < N && low[x] >= 0) { if (!cur) { cur = { x0: x, x1: x, floor: low[x] }; shoes.push(cur) } cur.x1 = x; cur.floor = Math.max(cur.floor, low[x]); gap = 0 }
    else if (cur && ++gap > 2) cur = null
  }
  let want = 0, hit = 0
  const perShoe: { x: number; contact: number; lifted: boolean }[] = []
  for (const sh of shoes) {
    if (sh.x1 - sh.x0 < 4) continue
    let w = 0, h = 0
    for (let x = sh.x0; x <= sh.x1; x++) {
      if (low[x] < sh.floor - band) continue // off the floor in the guide (a lifted heel)
      w++
      for (let y = sh.floor - band; y <= sh.floor + Math.ceil(band / 2) && y < N; y++) {
        const sx = Math.round((x - best.tx) / best.s), sy = Math.round((y - best.ty) / best.s)
        if (sx >= 0 && sy >= 0 && sx < N && sy < N && d[sy * N + sx]) { h++; break }
      }
    }
    want += w; hit += h
    // Under 80% of the shoe on the floor means the heel is lifted.
    perShoe.push({ x: sh.x0, contact: w ? +(h / w).toFixed(3) : 0, lifted: w / (sh.x1 - sh.x0 + 1) < 0.8 })
  }
  perShoe.sort((a, b) => a.x - b.x)
  const front = perShoe.at(-1), rear = perShoe.length > 1 ? perShoe[0] : null // facing right: the rightmost shoe is in front
  const meta = await sharp(drawing).metadata()
  const k = crop.size / N
  const width = Math.round((meta.width ?? N) * (N / (meta.width ?? N)) * best.s * k)
  return {
    ...best, lowerIou, floorGap,
    soleContact: want ? +(hit / want).toFixed(3) : 0,
    soleFront: front ? front.contact : 0,
    soleRear: rear && !rear.lifted ? rear.contact : null,
    place: { left: Math.round(crop.left + best.tx * k), top: Math.round(crop.top + best.ty * k), width },
  }
}

/**
 * The acceptance gate: silhouette, legs, the planted front foot, the rear foot when flat, and the floor gap.
 * Returns the reasons a drawing fails it.
 */
export function gate(r: Pick<Registration, 'iou' | 'lowerIou' | 'soleFront' | 'soleRear' | 'floorGap'>, smear = false): string[] {
  const why: string[] = []
  if (r.iou < (smear ? 0.55 : 0.65)) why.push(`pose off the guide (${r.iou.toFixed(2)})`)
  if (r.lowerIou < 0.6) why.push(`legs off the guide (${r.lowerIou.toFixed(2)})`)
  if (r.soleFront < 0.6) why.push(`front foot off the floor (${r.soleFront})`)
  if (r.soleRear !== null && r.soleRear < 0.45) why.push(`rear foot off the floor (${r.soleRear})`)
  if (Math.abs(r.floorGap) > 4) why.push(`floor gap ${r.floorGap}%`)
  return why
}

/** Ranks candidates that passed: overall pose, legs and the planted foot count equally. */
export const rank = (r: Pick<Registration, 'iou' | 'lowerIou' | 'soleFront'>) => r.iou + r.lowerIou + r.soleFront
