import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { Candidate, DrawingRecord } from '@/lib/motion'
import { bestOverall } from './draw'

/**
 * Blender poses, ChatGPT draws. Blender's toon frames go to the plan six at a time on one 3x2 grid; the picture that
 * comes back is cut into cells again, each cell's flat grey background is keyed out, and the drawing is enlarged to
 * the size the compositor uses, so a shot takes a handful of pictures instead of one per frame.
 *
 * Every grid after the first carries one drawing the first grid already made, in its top-left cell, so the plan draws
 * the rest to match it inside the same picture.
 */

export const GRID = { cols: 3, rows: 2, cell: 500, gutter: 12, bg: { r: 233, g: 235, b: 238 } } as const
export const PER_GRID = GRID.cols * GRID.rows
/** Width and height of the grid picture sent to the plan (about 3:2). */
export const GRID_W = GRID.cols * GRID.cell + (GRID.cols + 1) * GRID.gutter
export const GRID_H = GRID.rows * GRID.cell + (GRID.rows + 1) * GRID.gutter
/** Size a redrawn frame is saved at: the compositor scales it to the shot's cel width (about 1,000 px). */
export const DRAWN_SIZE = 1024

export type Box = { left: number; top: number; width: number; height: number }

/**
 * One cell of a grid: a Blender frame, the prop, nothing, or the anchor (a drawing the first grid already made, shown
 * so the others match it; which one is decided once that grid is back).
 */
export type GridItem = { kind: 'frame'; frame: number; file: string } | { kind: 'prop'; file: string } | { kind: 'empty' } | { kind: 'anchor' }

/**
 * Frames into grids, in order: six in the first, then the anchor and five more in each of the others. The prop takes
 * a spare cell in the last grid; with no spare cell it isn't redrawn.
 */
export function gridPlan(frames: { frame: number; file: string }[], prop: string | null): GridItem[][] {
  const items: GridItem[] = frames.map(f => ({ kind: 'frame', ...f }))
  const out: GridItem[][] = []
  for (let i = 0; i < items.length;) {
    const take = out.length ? PER_GRID - 1 : PER_GRID
    out.push([...(out.length ? [{ kind: 'anchor' } as const] : []), ...items.slice(i, i + take)])
    i += take
  }
  const last = out.at(-1)
  if (prop && last && last.length < PER_GRID) last.push({ kind: 'prop', file: prop })
  for (const g of out) while (g.length < PER_GRID) g.push({ kind: 'empty' })
  return out
}

/**
 * Drawings of the first grid the others may be drawn to match, best first: frames the plan drew that kept their pose,
 * in grid order (never a closest try or Blender's own frame).
 */
export function anchorRefs(grid: GridItem[], drawings: Record<string, DrawingRecord | undefined>): string[] {
  return grid.flatMap(it => {
    const r = it.kind === 'frame' ? drawings[String(it.frame)] : undefined
    return r?.chosen?.startsWith('drawn:') && !r.escalated ? [r.chosen] : []
  })
}

/** A redraw that missed the gate is still used (as the closest try) only this close to Blender's pose; below it, Blender's own frame is truer. */
export const CLOSEST_MIN_IOU = 0.6
export const CLOSEST_MAX_GAP = 8
export function closestRedraw<T extends Candidate>(cands: T[]): T | undefined {
  return bestOverall(cands.filter(c => c.ref.startsWith('drawn:') && (c.iou ?? 0) >= CLOSEST_MIN_IOU && Math.abs(c.floorGap ?? 0) <= CLOSEST_MAX_GAP))
}

/** Where cell i sits in the grid picture that was sent. */
export function cellBox(i: number): Box {
  const c = i % GRID.cols, r = Math.floor(i / GRID.cols)
  return { left: GRID.gutter + c * (GRID.cell + GRID.gutter), top: GRID.gutter + r * (GRID.cell + GRID.gutter), width: GRID.cell, height: GRID.cell }
}

/**
 * The grid picture for one batch: each frame (a square crop with transparency) on flat grey, white gutters. `anchor`
 * is the file of the drawing shown in the anchor cell (left empty without one).
 */
export async function buildGrid(items: GridItem[], out: string, anchor?: string) {
  const bg = { ...GRID.bg, alpha: 1 }
  const tiles = await Promise.all(items.map(async (item, i) => {
    const box = cellBox(i)
    const it: GridItem = item.kind === 'anchor' ? (anchor ? { kind: 'prop', file: anchor } : { kind: 'empty' }) : item
    const input = it.kind === 'empty'
      ? await sharp({ create: { width: GRID.cell, height: GRID.cell, channels: 3, background: bg } }).png().toBuffer()
      : await sharp(it.file).resize(GRID.cell, GRID.cell, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).flatten({ background: bg }).png().toBuffer()
    return { input, left: box.left, top: box.top }
  }))
  await fs.mkdir(path.dirname(out), { recursive: true })
  // Written whole, then renamed: a restart mid-write never leaves a broken picture to be sent.
  const part = `${out}.part`
  await sharp({ create: { width: GRID_W, height: GRID_H, channels: 3, background: '#ffffff' } }).composite(tiles).png().toFile(part)
  await fs.rename(part, out)
}

/** Runs of "not gutter" along one axis, longer than `min`. */
function runs(gutter: boolean[], min: number): [number, number][] {
  const out: [number, number][] = []
  let start = -1
  for (let i = 0; i <= gutter.length; i++) {
    const g = i === gutter.length || gutter[i]
    if (!g && start < 0) start = i
    if (g && start >= 0) { if (i - start > min) out.push([start, i]); start = -1 }
  }
  return out
}

/**
 * The cells of a grid that came back: found from its white gutters (rows and columns that are almost all white), or,
 * when the gutters can't be found, by scaling the layout that was sent to the picture's size.
 */
export function findCells(rgb: Buffer, w: number, h: number): { boxes: Box[]; found: boolean } {
  const white = (x: number, y: number) => { const p = (y * w + x) * 3; return Math.min(rgb[p], rgb[p + 1], rgb[p + 2]) > 245 }
  const colG: boolean[] = [], rowG: boolean[] = []
  for (let x = 0; x < w; x++) { let n = 0; for (let y = 0; y < h; y += 2) if (white(x, y)) n++; colG.push(n / Math.ceil(h / 2) > 0.9) }
  for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x += 2) if (white(x, y)) n++; rowG.push(n / Math.ceil(w / 2) > 0.9) }
  const xs = runs(colG, w / GRID.cols / 2), ys = runs(rowG, h / GRID.rows / 2)
  if (xs.length === GRID.cols && ys.length === GRID.rows) {
    // A couple of pixels in from each gutter: the edge rows are often a blend of gutter and background.
    const boxes = ys.flatMap(([y0, y1]) => xs.map(([x0, x1]) => ({ left: x0 + 2, top: y0 + 2, width: x1 - x0 - 4, height: y1 - y0 - 4 })))
    return { boxes, found: true }
  }
  const sx = w / GRID_W, sy = h / GRID_H
  const boxes = Array.from({ length: PER_GRID }, (_, i) => {
    const b = cellBox(i)
    return { left: Math.round(b.left * sx) + 2, top: Math.round(b.top * sy) + 2, width: Math.round(b.width * sx) - 4, height: Math.round(b.height * sy) - 4 }
  })
  return { boxes, found: false }
}

const T_FLOOD = 48 // colour distance (sum of channels) still counted as background when reached from the edge
const T_HOLE = 30 // tighter, for closed-in background (the gap between an arm and the body)

/**
 * Keys out a cell's flat background. The background colour is read from the cell's border (and the grey that was sent,
 * when the model drew the cell inside a white margin); everything of that colour connected to the border goes, and so does closed-in background outside `keep` (where Blender's own figure is, a
 * little wider), so a white top inside its outline stays. Edges get a one-pixel soft alpha with the grey removed.
 * Returns RGBA pixels at the cell's size.
 */
export function keyCell(rgb: Buffer, w: number, h: number, keep?: Uint8Array): Buffer {
  const n = w * h
  const border: number[][] = [[], [], []]
  const take = (x: number, y: number) => { const p = (y * w + x) * 3; for (let k = 0; k < 3; k++) border[k].push(rgb[p + k]) }
  for (let x = 0; x < w; x++) { take(x, 0); take(x, h - 1) }
  for (let y = 0; y < h; y++) { take(0, y); take(w - 1, y) }
  const edgeBg = border.map(c => c.sort((a, b) => a - b)[c.length >> 1])
  const sent = [GRID.bg.r, GRID.bg.g, GRID.bg.b]
  const gap = (c: number[], i: number) => Math.abs(rgb[i * 3] - c[0]) + Math.abs(rgb[i * 3 + 1] - c[1]) + Math.abs(rgb[i * 3 + 2] - c[2])
  // Usually the border is the grey that was sent. Sometimes the model draws a cell smaller, inside a white margin: the
  // border is then white, and the drawing sits on the sent grey. Both count as background; the grey is the one the
  // drawing's edges are blended with.
  const margin = Math.abs(edgeBg[0] - sent[0]) + Math.abs(edgeBg[1] - sent[1]) + Math.abs(edgeBg[2] - sent[2]) >= T_FLOOD
  const bg = margin ? sent : edgeBg
  const d = new Uint16Array(n)
  for (let i = 0; i < n; i++) d[i] = margin ? Math.min(gap(edgeBg, i), gap(sent, i)) : gap(bg, i)

  // 1 = background. Flood from the border.
  const isBg = new Uint8Array(n)
  const stack: number[] = []
  const seed = (i: number) => { if (!isBg[i] && d[i] < T_FLOOD) { isBg[i] = 1; stack.push(i) } }
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x) }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1) }
  const flood = (test: (j: number) => boolean, mark: (j: number) => void) => {
    while (stack.length) {
      const i = stack.pop()!, x = i % w
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) if (j >= 0 && j < n && test(j)) { mark(j); stack.push(j) }
    }
  }
  flood(j => !isBg[j] && d[j] < T_FLOOD, j => { isBg[j] = 1 })

  // Image models leave a light halo just outside the ink line (lighter than the background, so the flood stops at
  // it). Two passes peel pixels at the edge that are as light as the background or lighter; the ink line stops them.
  // A third peels edge pixels that are still half background (a grey blend outside the line), whatever their light.
  const lum = (i: number) => rgb[i * 3] * 0.3 + rgb[i * 3 + 1] * 0.59 + rgb[i * 3 + 2] * 0.11
  const bgLum = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11
  for (let pass = 0; pass < 3; pass++) {
    const peel: number[] = []
    for (let i = 0; i < n; i++) {
      if (isBg[i] || (pass < 2 ? lum(i) < bgLum - 6 : d[i] >= 70)) continue
      const x = i % w
      if ((x > 0 && isBg[i - 1]) || (x < w - 1 && isBg[i + 1]) || (i >= w && isBg[i - w]) || (i + w < n && isBg[i + w])) peel.push(i)
    }
    for (const i of peel) isBg[i] = 1
  }

  // Closed-in background: each pocket of background colour goes when most of it lies outside Blender's figure.
  if (keep) {
    const seen = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (isBg[i] || seen[i] || d[i] >= T_HOLE) continue
      const pocket = [i]
      seen[i] = 1; stack.push(i)
      flood(j => !isBg[j] && !seen[j] && d[j] < T_HOLE, j => { seen[j] = 1; pocket.push(j) })
      let outside = 0
      for (const j of pocket) if (!keep[j]) outside++
      if (outside > pocket.length / 2) for (const j of pocket) isBg[j] = 1
    }
  }

  const out = Buffer.alloc(n * 4)
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i / w) | 0
    // Keyed pixels take the ink's colour, not the grey: the outline is what borders them, so enlarging and sharpening
    // can't pull a light rim out of them.
    if (isBg[i]) { out[i * 4] = 24; out[i * 4 + 1] = 22; out[i * 4 + 2] = 28; out[i * 4 + 3] = 0; continue }
    const edge = (x > 0 && isBg[i - 1]) || (x < w - 1 && isBg[i + 1]) || (y > 0 && isBg[i - w]) || (y < h - 1 && isBg[i + w])
    for (let k = 0; k < 3; k++) out[i * 4 + k] = rgb[i * 3 + k]
    out[i * 4 + 3] = 255
    if (!edge) continue
    // An edge pixel is mostly a blend of the outline and the grey. Un-mix it against the darkest drawn pixel next to
    // it (the ink): its share of ink becomes its alpha, and it takes the ink's colour.
    let ink = -1
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
      const j = yy * w + xx
      if (!isBg[j] && (ink < 0 || lum(j) < lum(ink))) ink = j
    }
    const L = lum(i), inkL = lum(ink)
    if (ink === i || bgLum - inkL < 40 || L < inkL + 10) continue // the pixel is the ink itself, or no ink nearby
    const a = Math.max(0, Math.min(1, (bgLum - L) / (bgLum - inkL)))
    if (a < 0.08) { out[i * 4 + 3] = 0; continue }
    for (let k = 0; k < 3; k++) out[i * 4 + k] = rgb[ink * 3 + k]
    out[i * 4 + 3] = Math.round(a * 255)
  }
  return out
}

/** A mask (1 = inside) of an image's alpha at w x h, grown by `grow` pixels: where a redrawn figure may be. */
export async function figureMask(file: string, w: number, h: number, grow: number): Promise<Uint8Array> {
  const a = await sharp(file).ensureAlpha().resize(w, h, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).extractChannel(3).raw().toBuffer()
  let m = new Uint8Array(w * h)
  for (let i = 0; i < m.length; i++) m[i] = a[i] > 40 ? 1 : 0
  // Square dilation, rows then columns.
  for (const horizontal of [true, false]) {
    const next = new Uint8Array(m.length)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let on = 0
      for (let k = -grow; k <= grow && !on; k++) {
        const xx = horizontal ? x + k : x, yy = horizontal ? y : y + k
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && m[yy * w + xx]) on = 1
      }
      next[y * w + x] = on
    }
    m = next
  }
  return m
}

/**
 * Cuts one cell out of a returned grid and keys it: a frame comes back as a DRAWN_SIZE square (the same square as
 * Blender's crop, so registration places it), the prop trimmed to its drawing. Null when nothing is left after keying.
 */
export async function cutCell(grid: { rgb: Buffer; w: number; h: number }, box: Box, item: GridItem): Promise<Buffer | null> {
  if (item.kind === 'empty' || item.kind === 'anchor') return null
  const raw = await sharp(grid.rgb, { raw: { width: grid.w, height: grid.h, channels: 3 } })
    .extract({ left: box.left, top: box.top, width: box.width, height: box.height })
    .resize(GRID.cell, GRID.cell, { fit: 'fill' }).raw().toBuffer()
  const keep = await figureMask(item.file, GRID.cell, GRID.cell, Math.round(0.03 * GRID.cell))
  await new Promise(r => setImmediate(r)) // both passes are synchronous pixel work: let the server answer between them
  const rgba = keyCell(raw, GRID.cell, GRID.cell, keep)
  let solid = 0
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 100) solid++
  if (solid < 0.01 * GRID.cell * GRID.cell) return null
  const img = sharp(rgba, { raw: { width: GRID.cell, height: GRID.cell, channels: 4 } })
  if (item.kind === 'prop') return img.trim({ threshold: 1 }).png().toBuffer()
  // The plan's grids come back at about 1,500 px wide (cells near 500 px): enlarge to the compositor's size with a
  // light sharpen so the ink line stays crisp (the colour only: sharpening the alpha rings at the edge).
  const big = await img.resize(DRAWN_SIZE, DRAWN_SIZE, { kernel: 'lanczos3' }).raw().toBuffer()
  const fmt = (channels: 1 | 3 | 4) => ({ raw: { width: DRAWN_SIZE, height: DRAWN_SIZE, channels } })
  // Separate pipelines: sharp runs its operations in its own order, so removeAlpha and joinChannel can't share one.
  const alpha = await sharp(big, fmt(4)).extractChannel(3).raw().toBuffer()
  const colour = await sharp(big, fmt(4)).removeAlpha().sharpen({ sigma: 0.7 }).raw().toBuffer()
  return sharp(colour, fmt(3)).joinChannel(alpha, fmt(1)).png().toBuffer()
}

/**
 * Whether a redrawn prop still has the shape of Blender's: about the same proportions, and the outlines overlap once
 * both are scaled to one box. A model sometimes draws the character in the prop's cell instead.
 */
export async function shapeMatch(drawn: Buffer, blender: string): Promise<{ ok: boolean; why?: string }> {
  const W = 40, H = 160
  const mask = async (input: Buffer | string) => {
    const t = await sharp(input).ensureAlpha().trim({ threshold: 1 }).toBuffer({ resolveWithObject: true })
    const a = await sharp(t.data).ensureAlpha().resize(W, H, { fit: 'fill' }).extractChannel(3).raw().toBuffer()
    return { aspect: t.info.width / t.info.height, a }
  }
  const [d, b] = await Promise.all([mask(drawn), mask(blender)])
  const stretch = Math.max(d.aspect, b.aspect) / Math.min(d.aspect, b.aspect)
  if (stretch > 1.35) return { ok: false, why: `proportions ${d.aspect.toFixed(2)} against ${b.aspect.toFixed(2)}` }
  let both = 0, either = 0
  for (let i = 0; i < W * H; i++) { const x = d.a[i] > 100, y = b.a[i] > 100; if (x && y) both++; if (x || y) either++ }
  const iou = either ? both / either : 0
  return iou >= 0.6 ? { ok: true } : { ok: false, why: `outline overlap ${iou.toFixed(2)}` }
}

/** A returned grid picture as flat RGB, ready for findCells and cutCell. */
export async function readGrid(file: string) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { rgb: data, w: info.width, h: info.height }
}

const CELL_NAME = ['top-left', 'top-middle', 'top-right', 'bottom-left', 'bottom-middle', 'bottom-right']

/**
 * The words for one grid. `anchored`: the anchor cell shows a finished drawing of the character from the first grid,
 * which every frame in this grid is drawn to match.
 */
export function redrawPrompt(o: { character: string; items: GridItem[]; prop: string; anchored: boolean; light?: string }) {
  const frames = o.items.filter(i => i.kind === 'frame').length
  const propAt = o.items.findIndex(i => i.kind === 'prop')
  const anchorAt = o.anchored ? o.items.findIndex(i => i.kind === 'anchor') : -1
  const empty = o.items.flatMap((it, i) => it.kind === 'empty' || (it.kind === 'anchor' && anchorAt < 0) ? [CELL_NAME[i]] : [])
  const list = (xs: string[]) => xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]
  const count = `${frames} frame${frames === 1 ? '' : 's'}`
  const parts = [
    anchorAt >= 0
      ? `The image is a ${GRID.cols}x${GRID.rows} grid. The ${CELL_NAME[anchorAt]} cell is a FINISHED drawing of the character: keep that cell exactly as it is. The grid also holds ${count} from the same animation, rendered by a 3D toon renderer.`
      : `The image is a ${GRID.cols}x${GRID.rows} grid of ${count} from one animation of the same character, rendered by a 3D toon renderer.`,
    `The character: ${o.character.trim().replace(/[.!?]*$/, '.')}`,
    `${anchorAt >= 0 ? 'Redraw each frame' : 'Redraw every frame'} as polished Japanese TV anime key animation: clean confident ink lines with varied weight and every outline closed, refined anatomy and muscle shapes, an attractive anime face with large detailed eyes, hair drawn as layered locks that flow with the motion, crisp two-tone cel shading with a cool shadow colour and a small hair highlight, ${o.light ?? 'light from the left'}.`,
    'Keep each frame’s exact pose, limb angles, body position, size and framing inside its cell; keep the same colours; keep the identical character in every cell.',
  ]
  if (propAt >= 0) parts.push(`The ${CELL_NAME[propAt]} cell is the ${o.prop}, not a frame: redraw it in the same anime style, same shape, size and place.`)
  if (empty.length) parts.push(`Leave the ${list(empty)} cell${empty.length > 1 ? 's' : ''} plain grey and empty.`)
  if (anchorAt >= 0) parts.push(`Draw every frame to match the finished drawing exactly: the same face, hair, proportions, line weight, colours and shading. Only the poses differ: each frame keeps its own pose.`)
  parts.push(`Keep the ${GRID.cols}x${GRID.rows} grid layout, the white gutters and the plain flat light-grey background in every cell: no floor, no shadows on the ground, no text, no extra props, no effects.`)
  return parts.join(' ')
}
