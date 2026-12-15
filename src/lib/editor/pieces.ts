/**
 * Pieces: videos and pictures placed anywhere on the frame, over the main video lane. Everything here
 * is pure and shared by the preview, the export and Claude, so what you see is what renders.
 *
 * A piece has a box (where it sits, in canvas pixels), the picture inside the box (fill or fit, a focus
 * point and a zoom), a shape (corners, circle, soft edges, border), how it mixes with what's behind it,
 * and optional motion: keys that move, scale, turn and fade it over time, relative to its box.
 */
import type { Source } from './model'

export type Box = { x: number; y: number; w: number; h: number }
/** How a piece mixes with what's behind it. Screen drops dark backgrounds; multiply drops white ones. */
export type Blend = 'normal' | 'screen' | 'multiply' | 'overlay' | 'add'
export type Ease = 'linear' | 'smooth' | 'in' | 'out'
export type Edges = { l: number; r: number; t: number; b: number }

/** One moment of motion, relative to the piece's start: an offset from the box, a scale, a turn and a fade. */
export type Key = { t: number; dx: number; dy: number; scale: number; rotation: number; opacity: number; ease: Ease }

/** A soft shadow under the piece's shape: offset and blur in canvas pixels. */
export type Shadow = { x: number; y: number; blur: number; color: string; opacity: number }

/**
 * Words drawn by the Mac's own type engine into a picture the size they need (in canvas pixels), so the
 * preview and the export show exactly the same letters. A background turns it into a tag or a price.
 */
export type TextSpec = {
  text: string
  font: string
  weight: number
  /** Letter height in canvas pixels. */
  size: number
  color: string
  align: 'left' | 'center' | 'right'
  /** Line height as a multiple of the size. */
  line: number
  /** Extra space between letters, in pixels. */
  tracking: number
  /** Wraps at this width (canvas pixels); 0 = one line per line you typed. */
  width: number
  caps: boolean
  bg?: { color: string; padX: number; padY: number; radius: number }
  stroke?: { width: number; color: string }
}

/** A plain colour or a two-colour gradient that fills the piece's box. */
export type FillSpec = { color: string; color2?: string; angle: number }

export type Piece = {
  id: string
  name?: string
  source: Source
  /** Seconds into the file it plays (a still ignores these). */
  in: number
  out: number
  /** When it appears on the timeline, and for how long. */
  start: number
  length: number
  /** Plays in–out again and again for as long as it's on screen. */
  loop: boolean
  box: Box
  rotation: number
  opacity: number
  /** The picture inside the box: cover it (fill) or show it whole (fit), where to centre it (0–1), and a zoom. */
  fit: 'fill' | 'fit'
  focus: { x: number; y: number }
  zoom: number
  shape: 'rect' | 'circle'
  radius: number
  feather: Edges
  border: { width: number; color: string }
  blend: Blend
  /** 0 is silent, 1 as recorded. */
  volume: number
  keys?: Key[]
  hidden?: boolean
  /** Can't be picked or moved on the frame (still editable from its row and the panel). */
  locked?: boolean
  /** Pieces with the same group move and get selected together, like a dish and its price. */
  group?: string
  shadow?: Shadow
  /** Shown whole (fit), with a blurred, darker copy of itself filling the rest of the box. */
  backdrop?: boolean
  /** This piece is words (its picture is drawn from this). */
  text?: TextSpec
  /** This piece is a colour or gradient. */
  fill?: FillSpec
}

/** The macOS type families offered for words (each one is on every Mac). */
export const FONTS: { id: string; label: string }[] = [
  { id: 'SF Pro', label: 'SF Pro' },
  { id: 'SF Pro Rounded', label: 'SF Rounded' },
  { id: 'New York', label: 'New York' },
  { id: 'Avenir Next', label: 'Avenir Next' },
  { id: 'Avenir Next Condensed', label: 'Avenir Condensed' },
  { id: 'Futura', label: 'Futura' },
  { id: 'Helvetica Neue', label: 'Helvetica Neue' },
  { id: 'Gill Sans', label: 'Gill Sans' },
  { id: 'Didot', label: 'Didot' },
  { id: 'Georgia', label: 'Georgia' },
  { id: 'Rockwell', label: 'Rockwell' },
  { id: 'Snell Roundhand', label: 'Snell Roundhand' },
  { id: 'Marker Felt', label: 'Marker Felt' },
  { id: 'Geeza Pro', label: 'Geeza Pro (Arabic)' },
]
export const WEIGHTS: { id: number; label: string }[] = [
  { id: 300, label: 'Light' }, { id: 400, label: 'Regular' }, { id: 500, label: 'Medium' },
  { id: 600, label: 'Semibold' }, { id: 700, label: 'Bold' }, { id: 800, label: 'Heavy' }, { id: 900, label: 'Black' },
]

/** Brand colours and fonts, used for new words and offered beside every colour picker. */
export type Brand = { colors: string[]; heading: string; body: string; logo?: string }
export const DEFAULT_BRAND: Brand = { colors: ['#e8c27a', '#14110f', '#f4ede3'], heading: 'SF Pro', body: 'SF Pro' }

export type TextStyle = 'heading' | 'body' | 'price' | 'label'
export const TEXT_STYLES: { id: TextStyle; label: string; sample: string }[] = [
  { id: 'heading', label: 'Heading', sample: 'Today’s menu' },
  { id: 'body', label: 'Line of text', sample: 'Made fresh, served hot' },
  { id: 'price', label: 'Price tag', sample: '£4.50' },
  { id: 'label', label: 'Label', sample: 'New' },
]

/** New words in a style, sized for the canvas, in the brand's fonts and colours. */
export function textStyle(style: TextStyle, canvas: { width: number; height: number }, brand: Brand = DEFAULT_BRAND, text?: string): TextSpec {
  const u = Math.min(canvas.width, canvas.height) / 100
  const [accent = '#e8c27a', dark = '#14110f', light = '#ffffff'] = brand.colors
  const base: TextSpec = { text: text ?? TEXT_STYLES.find(s => s.id === style)!.sample, font: brand.body, weight: 400, size: Math.round(u * 4), color: light, align: 'left', line: 1.2, tracking: 0, width: 0, caps: false }
  switch (style) {
    case 'heading': return { ...base, font: brand.heading, weight: 700, size: Math.round(u * 8), line: 1.1 }
    case 'body': return base
    case 'price': return { ...base, font: brand.heading, weight: 800, size: Math.round(u * 6), color: dark, align: 'center', bg: { color: accent, padX: Math.round(u * 2.4), padY: Math.round(u * 1.1), radius: Math.round(u * 6) } }
    case 'label': return { ...base, weight: 700, size: Math.round(u * 2.8), color: dark, caps: true, tracking: Math.round(u * 0.3), align: 'center', bg: { color: light, padX: Math.round(u * 1.6), padY: Math.round(u * 0.7), radius: Math.round(u * 1) } }
  }
}

/** The CSS for a shadow, matching the export (CSS blur is twice the Gaussian sigma). */
export function shadowCss(s: Shadow | undefined): string | undefined {
  if (!s || s.opacity <= 0) return undefined
  const a = Math.round(Math.max(0, Math.min(1, s.opacity)) * 255).toString(16).padStart(2, '0')
  return `drop-shadow(${s.x}px ${s.y}px ${s.blur}px ${s.color}${a})`
}
/** How the blurred fill behind a picture shown whole looks (the preview and the export share these). */
export const BACKDROP_DIM = 0.6
export const backdropBlur = (box: { w: number; h: number }) => Math.max(4, Math.round(Math.min(box.w, box.h) / 20))

export const DEFAULT_SHADOW: Shadow = { x: 0, y: 24, blur: 48, color: '#000000', opacity: 0.55 }

export const BLENDS: { id: Blend; label: string; hint: string }[] = [
  { id: 'normal', label: 'Normal', hint: 'Covers what’s behind it.' },
  { id: 'screen', label: 'Light only', hint: 'Black disappears, so glows, sparks and steam shine over what’s behind.' },
  { id: 'multiply', label: 'Dark only', hint: 'White disappears, like ink on paper.' },
  { id: 'overlay', label: 'Overlay', hint: 'Adds contrast and colour to what’s behind.' },
  { id: 'add', label: 'Glow', hint: 'Adds its light to what’s behind: brighter than Light only.' },
]

export const EASES: { id: Ease; label: string }[] = [
  { id: 'smooth', label: 'Smooth' },
  { id: 'linear', label: 'Steady' },
  { id: 'in', label: 'Speed up' },
  { id: 'out', label: 'Slow down' },
]

export const NO_EDGES: Edges = { l: 0, r: 0, t: 0, b: 0 }

/** Where a piece's picture sits inside its box (box pixels): its size and its top-left. */
export function contentRect(p: Pick<Piece, 'box' | 'fit' | 'focus' | 'zoom' | 'source'>) {
  const { w, h } = p.box
  const sw = Math.max(1, p.source.width)
  const sh = Math.max(1, p.source.height)
  const k = (p.fit === 'fill' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh)) * Math.max(1, p.zoom)
  const cw = sw * k
  const ch = sh * k
  return { w: cw, h: ch, x: (w - cw) * p.focus.x, y: (h - ch) * p.focus.y }
}

const ease = (e: Ease, p: number) => e === 'linear' ? p : e === 'in' ? p * p : e === 'out' ? 1 - (1 - p) * (1 - p) : p * p * (3 - 2 * p)
const lerp = (a: number, b: number, p: number) => a + (b - a) * p

export type Pose = { dx: number; dy: number; scale: number; rotation: number; opacity: number }

/** The still pose: no motion. */
export const restPose = (p: Pick<Piece, 'rotation' | 'opacity'>): Pose => ({ dx: 0, dy: 0, scale: 1, rotation: p.rotation, opacity: p.opacity })

/** The pose at `local` seconds into the piece. Before the first key it holds the first; after the last, the last. */
export function poseAt(p: Pick<Piece, 'keys' | 'rotation' | 'opacity'>, local: number): Pose {
  const keys = p.keys
  if (!keys?.length) return restPose(p)
  if (local <= keys[0].t) return pick(keys[0])
  const last = keys[keys.length - 1]
  if (local >= last.t) return pick(last)
  let i = 0
  while (i < keys.length - 2 && local >= keys[i + 1].t) i++
  const a = keys[i]
  const b = keys[i + 1]
  const q = ease(a.ease, (local - a.t) / Math.max(1e-6, b.t - a.t))
  return { dx: lerp(a.dx, b.dx, q), dy: lerp(a.dy, b.dy, q), scale: lerp(a.scale, b.scale, q), rotation: lerp(a.rotation, b.rotation, q), opacity: lerp(a.opacity, b.opacity, q) }
}
const pick = (k: Key): Pose => ({ dx: k.dx, dy: k.dy, scale: k.scale, rotation: k.rotation, opacity: k.opacity })

export const pieceEnd = (p: Pick<Piece, 'start' | 'length'>) => p.start + p.length
export const onScreen = (p: Pick<Piece, 'start' | 'length' | 'hidden'>, t: number) => !p.hidden && t >= p.start - 1e-6 && t < p.start + p.length - 1e-6

/** The second of the file a piece shows at timeline time t. */
export function pieceSourceTime(p: Pick<Piece, 'source' | 'in' | 'out' | 'start' | 'loop' | 'length'>, t: number): number {
  if (p.source.kind !== 'video') return 0
  const span = Math.max(0.001, p.out - p.in)
  const local = Math.max(0, Math.min(p.length, t - p.start))
  return p.in + (p.loop ? local % span : Math.min(local, span - 0.001))
}

/** Where a piece is drawn at time t (canvas pixels): its box moved by the pose, and the pose itself. */
export function placeAt(p: Piece, t: number): { box: Box; pose: Pose } {
  return { box: p.box, pose: poseAt(p, t - p.start) }
}

/** The four corners of a piece as drawn (canvas pixels), for hit tests and snapping. */
export function corners(box: Box, pose: Pose) {
  const cx = box.x + box.w / 2 + pose.dx
  const cy = box.y + box.h / 2 + pose.dy
  const a = (pose.rotation * Math.PI) / 180
  const hw = (box.w * pose.scale) / 2
  const hh = (box.h * pose.scale) / 2
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => ({ x: cx + x * Math.cos(a) - y * Math.sin(a), y: cy + x * Math.sin(a) + y * Math.cos(a) }))
}

/** The upright rectangle around a piece as drawn. */
export function bounds(box: Box, pose: Pose): Box {
  const c = corners(box, pose)
  const xs = c.map(p => p.x)
  const ys = c.map(p => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

// ---------- Motion presets ----------
export type Preset = 'slide-left' | 'slide-right' | 'slide-up' | 'pop' | 'price-pop' | 'wipe' | 'fade' | 'push' | 'across' | 'float' | 'still'

export const PRESETS: { id: Preset; label: string; hint: string }[] = [
  { id: 'across', label: 'Move across', hint: 'Travels from where it is to the other side of the frame.' },
  { id: 'slide-left', label: 'Slide in from the left', hint: 'Comes in from off the left edge.' },
  { id: 'slide-right', label: 'Slide in from the right', hint: 'Comes in from off the right edge.' },
  { id: 'slide-up', label: 'Rise in', hint: 'Comes up from below the frame.' },
  { id: 'pop', label: 'Pop', hint: 'Grows in with a little bounce.' },
  { id: 'price-pop', label: 'Price pop', hint: 'Bounces in with a little tilt, made for prices and labels.' },
  { id: 'wipe', label: 'Wipe in', hint: 'Slides in from just beside where it sits while it fades in.' },
  { id: 'fade', label: 'Fade in and out', hint: 'Fades in at the start and out at the end.' },
  { id: 'push', label: 'Slow push in', hint: 'Grows slowly the whole time, like a camera moving closer.' },
  { id: 'float', label: 'Float', hint: 'Drifts gently up and down.' },
  { id: 'still', label: 'No motion', hint: 'Stays where you put it.' },
]

/** Keys for a preset, for a piece of this size, place and length on this canvas. */
export function presetKeys(preset: Preset, p: Pick<Piece, 'box' | 'length' | 'rotation' | 'opacity'>, canvas: { width: number; height: number }, delay = 0): Key[] | undefined {
  return presetAt(preset, p, canvas, Math.max(0, Math.min(delay, p.length - 0.2)))
}

/** A preset that starts `delay` seconds into the piece, holding its first pose until then. */
function presetAt(preset: Preset, p: Pick<Piece, 'box' | 'length' | 'rotation' | 'opacity'>, canvas: { width: number; height: number }, delay: number): Key[] | undefined {
  const raw = presetRaw(preset, { ...p, length: p.length - delay }, canvas)
  if (!raw || delay <= 0) return raw
  return [{ ...raw[0], t: 0 }, ...raw.map(x => ({ ...x, t: round3(x.t + delay) }))]
}

function presetRaw(preset: Preset, p: Pick<Piece, 'box' | 'length' | 'rotation' | 'opacity'>, canvas: { width: number; height: number }): Key[] | undefined {
  const L = p.length
  const k = (t: number, o: Partial<Key> = {}): Key => ({ t: round3(Math.max(0, Math.min(L, t))), dx: 0, dy: 0, scale: 1, rotation: p.rotation, opacity: p.opacity, ease: 'smooth', ...o })
  const inT = Math.min(0.8, L / 3)
  const { x, y, w, h } = p.box
  switch (preset) {
    case 'still': return undefined
    case 'across': return [k(0, { ease: 'linear' }), k(L, { dx: round3(canvas.width - w - 2 * x) })]
    case 'slide-left': return [k(0, { dx: -(x + w) - 20 }), k(inT)]
    case 'slide-right': return [k(0, { dx: canvas.width - x + 20 }), k(inT)]
    case 'slide-up': return [k(0, { dy: canvas.height - y + 20 }), k(inT)]
    case 'pop': return [k(0, { scale: 0.6, opacity: 0, ease: 'out' }), k(inT * 0.7, { scale: 1.06, ease: 'smooth' }), k(inT)]
    case 'price-pop': return [k(0, { scale: 0.3, opacity: 0, rotation: p.rotation - 12, ease: 'out' }), k(inT * 0.55, { scale: 1.15, rotation: p.rotation + 4 }), k(inT * 0.8, { scale: 0.96, rotation: p.rotation - 1 }), k(inT)]
    case 'wipe': return [k(0, { dx: -Math.round(Math.max(40, w * 0.25)), opacity: 0, ease: 'out' }), k(inT)]
    case 'fade': return L > 1 ? [k(0, { opacity: 0 }), k(Math.min(0.6, L / 4)), k(L - Math.min(0.6, L / 4)), k(L, { opacity: 0 })] : [k(0, { opacity: 0 }), k(L)]
    case 'push': return [k(0, { ease: 'linear' }), k(L, { scale: 1.12 })]
    case 'float': {
      const keys: Key[] = []
      const amp = Math.max(6, Math.round(h * 0.04))
      for (let t = 0, i = 0; t <= L + 1e-6; t += 1.5, i++) keys.push(k(t, { dy: i % 2 ? -amp : 0 }))
      return keys
    }
  }
}

// ---------- Layouts ----------
export type Layout = 'side' | 'stack' | 'three' | 'centre' | 'hero' | 'grid' | 'corner' | 'full'

export const LAYOUTS: { id: Layout; label: string; count: string }[] = [
  { id: 'centre', label: 'Wide middle, sides', count: '3' },
  { id: 'three', label: 'Three across', count: '3' },
  { id: 'side', label: 'Side by side', count: '2' },
  { id: 'stack', label: 'Stacked', count: '2' },
  { id: 'hero', label: 'Big one and two', count: '3' },
  { id: 'grid', label: 'Grid', count: '4+' },
  { id: 'corner', label: 'Picture in picture', count: '2' },
  { id: 'full', label: 'Fill the frame', count: '1' },
]

/** Boxes for n pieces in a layout, with a gap between them and a margin round the edge (canvas pixels). */
export function layoutBoxes(layout: Layout, n: number, canvas: { width: number; height: number }, gap = 24, margin = 0): Box[] {
  const W = canvas.width - 2 * margin
  const H = canvas.height - 2 * margin
  const at = (x: number, y: number, w: number, h: number): Box => ({ x: Math.round(margin + x), y: Math.round(margin + y), w: Math.max(8, Math.round(w)), h: Math.max(8, Math.round(h)) })
  const cols = (count: number, weights?: number[]) => {
    const ws = weights ?? Array(count).fill(1)
    const total = ws.reduce((a, b) => a + b, 0)
    const free = W - gap * (count - 1)
    let x = 0
    // Edges are rounded, not widths, so the pieces meet the frame's edge exactly.
    return ws.map(wt => { const w = (free * wt) / total; const a = Math.round(x); const b = at(a, 0, Math.round(x + w) - a, H); x += w + gap; return b })
  }
  const out: Box[] = []
  switch (layout) {
    case 'full': for (let i = 0; i < n; i++) out.push(at(0, 0, W, H)); break
    case 'side': out.push(...cols(Math.max(2, n))); break
    case 'three': out.push(...cols(Math.max(3, n))); break
    case 'centre': {
      // A wide middle with the rest shared between the sides, left to right.
      if (n <= 1) { out.push(cols(3, [1, 2.2, 1])[1]); break }
      const side = n - 1
      const left = Math.ceil(side / 2)
      out.push(...cols(n, [...Array(left).fill(1), 2.2, ...Array(side - left).fill(1)]))
      break
    }
    case 'stack': {
      const count = Math.max(2, n)
      const h = (H - gap * (count - 1)) / count
      for (let i = 0; i < count; i++) out.push(at(0, i * (h + gap), W, h))
      break
    }
    case 'hero': {
      const big = (W - gap) * 0.62
      out.push(at(0, 0, big, H))
      const rest = Math.max(1, n - 1)
      const h = (H - gap * (rest - 1)) / rest
      for (let i = 0; i < rest; i++) out.push(at(big + gap, i * (h + gap), W - big - gap, h))
      break
    }
    case 'grid': {
      const count = Math.max(1, n)
      const c = Math.ceil(Math.sqrt(count * (W / H) / 1.5)) || 1
      const cc = Math.max(1, Math.min(count, c))
      const r = Math.ceil(count / cc)
      const w = (W - gap * (cc - 1)) / cc
      const h = (H - gap * (r - 1)) / r
      for (let i = 0; i < count; i++) out.push(at((i % cc) * (w + gap), Math.floor(i / cc) * (h + gap), w, h))
      break
    }
    case 'corner': {
      // The first fills the frame; the rest stack up the right-hand corner, small enough to fit.
      out.push(at(0, 0, W, H))
      const m = Math.max(1, n - 1)
      const h = Math.min(H * 0.3, (H - gap * (m + 1)) / m)
      const w = W * (h / H)
      for (let i = 1; i <= m; i++) out.push(at(W - w - gap, H - i * (h + gap), w, h))
      break
    }
  }
  return out.slice(0, Math.max(n, 1))
}

// ---------- Shape mask (the same maths in the preview and the export) ----------
/** CSS for a piece's soft edges: one gradient per side, multiplied together. */
export function featherMask(f: Edges, w: number, h: number): string | undefined {
  if (!f.l && !f.r && !f.t && !f.b) return undefined
  const c = (n: number, of: number) => `${Math.min(n, of / 2).toFixed(2)}px`
  return `linear-gradient(to right, transparent, #000 ${c(f.l, w)}, #000 calc(100% - ${c(f.r, w)}), transparent), linear-gradient(to bottom, transparent, #000 ${c(f.t, h)}, #000 calc(100% - ${c(f.b, h)}), transparent)`
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** A default name for a piece: its file's title. */
export const pieceName = (p: Pick<Piece, 'name' | 'source'>) => p.name || p.source.title

/**
 * Motion by hand: sets part of the pose at `local` seconds into the piece. An existing key within half a
 * frame is changed; otherwise a new key is added there, starting from the pose the piece has at that moment.
 */
export function setKey(p: Pick<Piece, 'keys' | 'rotation' | 'opacity' | 'length'>, local: number, change: Partial<Pose>, fps: number): Key[] {
  const t = Math.max(0, Math.min(p.length, Math.round(local * fps) / fps))
  const keys = (p.keys ?? []).map(k => ({ ...k }))
  const near = keys.find(k => Math.abs(k.t - t) < 0.5 / fps)
  if (near) { Object.assign(near, change); return keys }
  const pose = poseAt(p, t)
  const before = [...keys].reverse().find(k => k.t < t)
  keys.push({ t: Math.round(t * 1000) / 1000, ...pose, ...change, ease: before?.ease ?? 'smooth' })
  return keys.sort((a, b) => a.t - b.t)
}

/** Whether a point (canvas pixels) is on a piece as drawn. */
export function hits(box: Box, pose: Pose, x: number, y: number): boolean {
  const c = corners(box, pose)
  let inside = false
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    if ((c[i].y > y) !== (c[j].y > y) && x < ((c[j].x - c[i].x) * (y - c[i].y)) / (c[j].y - c[i].y) + c[i].x) inside = !inside
  }
  return inside
}

// ---------- Arranging several pieces ----------
export type AlignHow = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom' | 'across' | 'down'
export const ALIGNS: { id: AlignHow; label: string; icon: string }[] = [
  { id: 'left', label: 'Line up left edges', icon: 'align-left' },
  { id: 'centre', label: 'Line up centres across', icon: 'align-centre' },
  { id: 'right', label: 'Line up right edges', icon: 'align-right' },
  { id: 'top', label: 'Line up top edges', icon: 'align-top' },
  { id: 'middle', label: 'Line up middles', icon: 'align-middle' },
  { id: 'bottom', label: 'Line up bottom edges', icon: 'align-bottom' },
  { id: 'across', label: 'Space evenly across', icon: 'spread-x' },
  { id: 'down', label: 'Space evenly down', icon: 'spread-y' },
]

/**
 * Lines boxes up with each other (or, for one box, with the frame), or spaces them evenly with equal
 * gaps. Returns the new boxes in the same order.
 */
export function alignBoxes(boxes: Box[], how: AlignHow, canvas: { width: number; height: number }): Box[] {
  const frame = boxes.length === 1
  const L = frame ? 0 : Math.min(...boxes.map(b => b.x))
  const R = frame ? canvas.width : Math.max(...boxes.map(b => b.x + b.w))
  const T = frame ? 0 : Math.min(...boxes.map(b => b.y))
  const B = frame ? canvas.height : Math.max(...boxes.map(b => b.y + b.h))
  const out = boxes.map(b => ({ ...b }))
  const spread = (axis: 'x' | 'y') => {
    const size = axis === 'x' ? 'w' : 'h'
    const order = out.map((b, i) => i).sort((a, c) => out[a][axis] - out[c][axis])
    if (order.length < 3 && !frame) return
    const lo = axis === 'x' ? L : T
    const hi = axis === 'x' ? R : B
    const used = order.reduce((s, i) => s + out[i][size], 0)
    const gap = frame ? 0 : (hi - lo - used) / (order.length - 1)
    let at = frame ? lo + (hi - lo - used) / 2 : lo
    for (const i of order) { out[i][axis] = Math.round(at); at += out[i][size] + gap }
  }
  for (const b of out) {
    if (how === 'left') b.x = L
    if (how === 'right') b.x = R - b.w
    if (how === 'centre') b.x = Math.round((L + R) / 2 - b.w / 2)
    if (how === 'top') b.y = T
    if (how === 'bottom') b.y = B - b.h
    if (how === 'middle') b.y = Math.round((T + B) / 2 - b.h / 2)
  }
  if (how === 'across') spread('x')
  if (how === 'down') spread('y')
  return out.map(b => ({ ...b, x: Math.round(b.x), y: Math.round(b.y) }))
}

/** A saved arrangement: boxes as fractions of the frame, so it fits any size. */
export type SavedLayout = { id: string; name: string; boxes: Box[] }

/** A saved layout's boxes on this canvas, in the same order they were saved. */
export const savedBoxes = (boxes: Box[], canvas: { width: number; height: number }): Box[] =>
  boxes.map(b => ({ x: Math.round(b.x * canvas.width), y: Math.round(b.y * canvas.height), w: Math.max(8, Math.round(b.w * canvas.width)), h: Math.max(8, Math.round(b.h * canvas.height)) }))
