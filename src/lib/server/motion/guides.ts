import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import type { CelLook } from '@/lib/motion'

const run = promisify(execFile)

/** One action key (rig.py reads these; frames between keys are interpolated by Blender). */
export type ActionKey = { frame: number; hips?: number[]; [k: string]: unknown }
export type ActionSpec = { fps: number; frames: number; resolution: [number, number]; camera?: unknown; keys: ActionKey[] }

/** Joint positions per frame in shot pixels, as rig.py writes them to guide.json. */
export type GuideJoints = Record<string, Record<string, number[] | Record<string, number>>>

/** The square crop shared by every guide frame of a shot (the union of the silhouettes, padded 8%). */
export type Crop = { left: number; top: number; size: number }

/**
 * Everything the compositor needs from the guides, so a shot made without Blender can use the preset's saved copy.
 * All values are shot pixels (1080x1920).
 */
export type Layout = {
  width: number
  height: number
  pxPerM: number
  floorY: number
  /** Standing figure height at frame 0 (sizes the cels when there are no guides to register them on). */
  figureH: number
  crop: Crop
  /** Per guide frame: hip x (camera tracking), the near (rear) toe (dust), the planted front shoe (foot lock). */
  hipsX: number[]
  rearToe: [number, number][]
  front: { toe: number; heel: number; sole: number }[]
}

const RIG = path.join(process.cwd(), 'src/lib/server/motion/rig.py')
export const frameName = (f: number) => `${String(f).padStart(4, '0')}.png`

/** Blender draws the character too (cel mode): which frames, how it looks, and whether to draw the prop. */
export type CelRender = { frames: number[]; look: CelLook; prop: boolean }

/**
 * Blender builds the ground around the character (ground.py): one sun read from the painted background, the floor as a
 * shadow catcher, and (with `bag`) the bag's stand where the contact fist lands. It renders the character's shadow for
 * each drawing frame, the stand, and the set's own shadows.
 */
export type SetRender = {
  sun: { azimuth: number; elevation: number }
  frames: number[]
  contact: number
  bag: boolean
  /** Where the toon key light comes from, so Blender's drawings agree with the background: -1 left, 1 right. */
  keySide: -1 | 1
  /** The background the sun was read from: a set cast for another background is never reused. */
  plate: string
}

/** What ground.py writes next to the guides (all paths relative to the guide folder). */
export const GROUND_FILES = { set: 'set.json', stand: 'stand.png', standCast: 'stand_cast.png', standContact: 'stand_contact.png', bagCast: 'bag_cast.png' } as const
export const castFile = (f: number) => path.join('cast', frameName(f))
export const contactFile = (f: number) => path.join('contact', frameName(f))

/** Written next to the guides when Blender couldn't build the set: the shot keeps a simple 2D shadow (see engine.ts). */
export const GROUND_FAILED = 'ground-failed.json'

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
const point = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(finite)

/**
 * True when a guide folder holds a usable ground for these frames: every file Blender writes, and a set.json that
 * parses, has the shape the compositor reads (a damaged one is rebuilt, never retried as is) and, given `plate`, was
 * cast from that background's sun.
 */
export async function groundReady(dir: string, frames: number[], bag: boolean, plate?: string) {
  const need = [...frames.flatMap(f => [castFile(f), contactFile(f)])]
  if (bag) need.push(GROUND_FILES.stand, GROUND_FILES.standCast, GROUND_FILES.standContact, GROUND_FILES.bagCast)
  if (!(await Promise.all(need.map(f => fs.access(path.join(dir, f)).then(() => true, () => false)))).every(Boolean)) return false
  let set: Record<string, unknown>
  try { set = JSON.parse(await fs.readFile(path.join(dir, GROUND_FILES.set), 'utf8')) } catch { return false }
  if (!set || typeof set !== 'object' || !finite(set.scale) || !Array.isArray(set.frames)) return false
  if (plate !== undefined && set.plate !== plate) return false
  if (!bag) return true
  const b = set.bag as Record<string, unknown> | undefined
  return !!b && ['centre', 'hook', 'top'].every(k => point(b[k])) && finite(b.pxPerM) && (b.pxPerM as number) > 0 && finite(b.shadowPxPerM)
}

/**
 * Renders the pose guides (guide/ and id/ passes plus guide.json) with Blender in the background. With `cel`, the
 * same run also draws the toon character for those frames (cel/) and the prop (prop.png); with `set`, it builds the
 * ground and renders the shadows (see SetRender).
 */
export async function renderGuides(blender: string, spec: ActionSpec, dir: string, signal?: AbortSignal, extras: { cel?: CelRender; set?: SetRender } = {}): Promise<{ setFailed?: string }> {
  const { cel, set } = extras
  await fs.mkdir(dir, { recursive: true })
  const actionFile = path.join(dir, 'action.json')
  await fs.writeFile(actionFile, JSON.stringify(spec))
  // --python-exit-code: a Python error in the script ends Blender with an error (it would otherwise exit 0).
  const args = ['-b', '--factory-startup', '--python-exit-code', '1', '-P', RIG, '--', actionFile, dir]
  if (cel || set) {
    const extraFile = path.join(dir, 'cel.json')
    await fs.writeFile(extraFile, JSON.stringify({ ...(cel ?? {}), ...(set ? { set } : {}) }))
    args.push(extraFile)
  }
  const work = cel ? 'draw the shot' : 'make the pose guides'
  /** Blender's own words for what went wrong (logged in full, the last lines for the user). */
  const why = (out: string, err: string) => {
    const lines = `${err}\n${out}`.split('\n').filter(l => /Error|Traceback|Exception/.test(l))
    // Always logged: a crash (a signal, out of memory) prints no traceback but its last lines still say where.
    console.error(`[motion] Blender couldn’t ${work}:\n${(err || out).slice(-4000)}`)
    return lines.slice(-2).join(' ').slice(0, 300)
  }
  let stdout = '', stderr = ''
  try {
    ({ stdout, stderr } = await run(blender, args, { timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024, signal }))
  } catch (e) {
    if (signal?.aborted) throw new Error('Canceled.')
    const err = e as Error & { stdout?: string; stderr?: string; code?: string | number; killed?: boolean }
    if (err.code === 'ENOENT' || err.code === 'EACCES') throw new Error(cel ? 'Blender couldn’t be started. Install it again, then press Try again.' : 'Blender couldn’t be started. Install it again, or make the shot with pose guides off.')
    if (err.killed) throw new Error(`Blender took more than 10 minutes to ${work} and was stopped. Press Try again.`)
    const tail = why(err.stdout ?? '', err.stderr ?? '')
    // A Python error happens the same way every time, so Try again won't help: say what Blender said.
    throw new Error(`Blender couldn’t ${work}${tail ? `: ${tail}` : '.'}`)
  }
  const stopped = (what: string) => {
    const tail = why(stdout, stderr)
    return new Error(tail ? `Blender stopped before ${what}: ${tail}` : `Blender stopped before ${what}. Press Try again.`)
  }
  if (!stdout.includes('PREVIS_DONE')) throw stopped('the guides were finished')
  const files = (await fs.readdir(path.join(dir, 'guide'))).filter(f => f.endsWith('.png'))
  if (files.length !== spec.frames) throw new Error(`Blender made ${files.length} of ${spec.frames} guide frames.`)
  if (cel) {
    if (!stdout.includes('CELS_DONE')) throw stopped('it finished drawing the character')
    const cels = new Set((await fs.readdir(path.join(dir, 'cel'))).filter(f => f.endsWith('.png')))
    const missing = cel.frames.filter(f => !cels.has(frameName(f)))
    if (missing.length) throw new Error(`Blender drew ${cel.frames.length - missing.length} of ${cel.frames.length} frames. Press Try again.`)
    if (cel.prop && !(stdout.includes('PROP_DONE') && await fs.access(path.join(dir, 'prop.png')).then(() => true, () => false))) throw stopped('it drew the prop')
  }
  if (set && !(stdout.includes('SET_DONE') && await groundReady(dir, set.frames, set.bag, set.plate))) {
    // The guides and drawings are fine; only the set failed. Say why and let the shot carry on with a 2D shadow.
    const failed = stdout.split('\n').find(l => l.startsWith('SET_FAILED'))
    if (failed) {
      console.error(`[motion] Blender couldn’t build the set:\n${stderr.slice(-4000)}`)
      return { setFailed: failed.slice('SET_FAILED'.length).trim() || 'no reason given' }
    }
    throw stopped('it finished the shadows')
  }
  return {}
}

/**
 * Blender's own drawings cut to the shot's square crop at full size (no scaling: they are already final), so the
 * compositor places them exactly where the guides are.
 */
export async function celSquares(dir: string, crop: Crop, outDir: string) {
  await fs.mkdir(outDir, { recursive: true })
  const files = (await fs.readdir(path.join(dir, 'cel'))).filter(f => f.endsWith('.png')).sort()
  for (const f of files) {
    const src = sharp(path.join(dir, 'cel', f)).ensureAlpha()
    const { width: W = 0, height: H = 0 } = await src.metadata()
    const ext = { left: Math.max(0, -crop.left), top: Math.max(0, -crop.top), right: Math.max(0, crop.left + crop.size - W), bottom: Math.max(0, crop.top + crop.size - H), background: { r: 0, g: 0, b: 0, alpha: 0 } }
    const padded = await src.extend(ext).png().toBuffer()
    await sharp(padded).extract({ left: Math.max(0, crop.left), top: Math.max(0, crop.top), width: crop.size, height: crop.size }).png().toFile(path.join(outDir, f))
  }
  return files
}

/** Alpha channel of an image as a flat array. */
export async function alphaOf(input: string | Buffer) {
  const { data, info } = await sharp(input).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true })
  return { a: data, w: info.width, h: info.height }
}

/**
 * The square crop of a guide folder, and its 1024x1024 guide crops on flat grey (what the drawing model sees). With
 * Blender's own drawings (cel/), the crop also holds them: hair and clothes reach past the mannequin.
 */
export async function cropGuides(dir: string, sqDir: string): Promise<Crop> {
  const files = (await fs.readdir(path.join(dir, 'guide'))).filter(f => f.endsWith('.png')).sort()
  const cels = await fs.readdir(path.join(dir, 'cel')).then(l => l.filter(f => f.endsWith('.png')).map(f => path.join(dir, 'cel', f)), () => [] as string[])
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, W = 0, H = 0
  for (const file of [...files.map(f => path.join(dir, 'guide', f)), ...cels]) {
    const { a, w, h } = await alphaOf(file)
    W = w; H = h
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  }
  if (x1 < 0) throw new Error('The pose guides came out empty.')
  const size = Math.round(Math.max(x1 - x0, y1 - y0) * 1.08)
  const crop = { left: Math.round((x0 + x1) / 2 - size / 2), top: Math.round((y0 + y1) / 2 - size / 2), size }
  await fs.mkdir(sqDir, { recursive: true })
  const ext = { left: Math.max(0, -crop.left), top: Math.max(0, -crop.top), right: Math.max(0, crop.left + size - W), bottom: Math.max(0, crop.top + size - H), background: { r: 0, g: 0, b: 0, alpha: 0 } }
  for (const f of files) {
    const padded = await sharp(path.join(dir, 'guide', f)).ensureAlpha().extend(ext).png().toBuffer()
    const cut = await sharp(padded).extract({ left: Math.max(0, crop.left), top: Math.max(0, crop.top), width: size, height: size }).resize(1024, 1024).png().toBuffer()
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#8c8c8c' } }).composite([{ input: cut }]).png().toFile(path.join(sqDir, f))
  }
  return crop
}

/** Lowest opaque row and the extent of a mask. */
export function bounds(m: { a: Uint8Array | Buffer; w: number; h: number }, thr = 100) {
  let x0 = m.w, x1 = -1, y0 = m.h, y1 = -1
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (m.a[y * m.w + x] > thr) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  return { x0, x1, y0, y1 }
}

/** The guide's planted front shoe from the colour-ID pass: rig.py's foot_far colour, written as sRGB (2, 170, 109). */
export async function frontShoeFromId(idFile: string) {
  const { data, info } = await sharp(idFile).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let toe = -1, heel = 1e9, sole = -1
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const p = (y * info.width + x) * 4
    if (data[p + 3] > 100 && data[p] < 30 && Math.abs(data[p + 1] - 170) < 20 && Math.abs(data[p + 2] - 109) < 20) { if (x > toe) toe = x; if (x < heel) heel = x; if (y > sole) sole = y }
  }
  if (toe < 0) throw new Error(`Guide ${path.basename(idFile)} has no front shoe.`)
  return { toe, heel, sole }
}

/** Reads a rendered guide folder into the compositor's layout. `hipsZ0` is the hip height (m) at frame 0 of the action. */
export async function layoutFromGuides(dir: string, hipsZ0: number, crop: Crop): Promise<Layout> {
  const G = JSON.parse(await fs.readFile(path.join(dir, 'guide.json'), 'utf8')) as { size: [number, number]; frames: number; joints: Record<string, Record<string, number[]>> }
  const j0 = G.joints['0']
  const pxPerM = (j0['foot_near.h'][1] - j0['hips.h'][1]) / (hipsZ0 - 0.08)
  const b0 = bounds(await alphaOf(path.join(dir, 'guide', frameName(0))))
  const front = []
  for (let f = 0; f < G.frames; f++) front.push(await frontShoeFromId(path.join(dir, 'id', frameName(f))))
  return {
    width: G.size[0], height: G.size[1], pxPerM, floorY: b0.y1, figureH: b0.y1 - b0.y0, crop,
    hipsX: Array.from({ length: G.frames }, (_, f) => G.joints[String(f)]['hips.h'][0]),
    rearToe: Array.from({ length: G.frames }, (_, f) => G.joints[String(f)]['foot_near.t'] as [number, number]),
    front,
  }
}
