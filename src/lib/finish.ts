/**
 * "Finish": put the real dish back on top of a generated video, and draw the name and price with code.
 * The same maths runs in the live preview (browser) and in the export (ffmpeg on this Mac), so what
 * you line up is exactly what you get.
 */

/** The endpoint id finished videos are saved under (no provider, no cost). */
export const FINISH_ENDPOINT = 'take-one/finish'

export type LockWhen = 'all' | 'start' | 'end'
export type TextWhen = 'all' | 'end'

export type FinishLock = {
  /** The dish photo, a library /api/media URL. */
  photo: string
  when: LockWhen
  /** Seconds the real dish shows at the start or the end (ignored for "all"). */
  hold: number
  /** 1 = the photo covers the frame exactly as a start frame would. */
  scale: number
  /** Nudges, as a share of the frame's width and height. */
  dx: number
  dy: number
}

export type FinishText = {
  name: string
  price: string
  line: string
  v: 'top' | 'bottom'
  h: 'left' | 'center' | 'right'
  size: 's' | 'm' | 'l'
  tone: 'light' | 'dark'
  when: TextWhen
  hold: number
}

export type FinishSettings = { lock: FinishLock | null; text: FinishText | null }

/** Fade length, seconds, wherever the dish or the text comes in or goes out. */
export const FADE = 0.4

export const DEFAULT_LOCK: Omit<FinishLock, 'photo'> = { when: 'all', hold: 2, scale: 1, dx: 0, dy: 0 }
export const DEFAULT_TEXT: FinishText = { name: '', price: '', line: '', v: 'bottom', h: 'left', size: 'm', tone: 'light', when: 'all', hold: 3 }

const clamp = (n: unknown, lo: number, hi: number, fallback: number) => {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback
  return Math.min(hi, Math.max(lo, v))
}
const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list as readonly string[]).includes(v as string) ? v as T : fallback

/** Cleans settings from a request or from storage. */
export function cleanSettings(raw: unknown): FinishSettings {
  const r = (raw ?? {}) as { lock?: Partial<FinishLock> | null; text?: Partial<FinishText> | null }
  const l = r.lock
  const t = r.text
  const str = (s: unknown, max: number) => typeof s === 'string' ? s.slice(0, max) : ''
  return {
    lock: l && typeof l.photo === 'string' && l.photo ? {
      photo: l.photo,
      when: oneOf(l.when, ['all', 'start', 'end'] as const, 'all'),
      hold: clamp(l.hold, 0.5, 30, DEFAULT_LOCK.hold),
      scale: clamp(l.scale, 0.5, 2, 1),
      dx: clamp(l.dx, -0.5, 0.5, 0),
      dy: clamp(l.dy, -0.5, 0.5, 0),
    } : null,
    text: t && (str(t.name, 80).trim() || str(t.price, 24).trim() || str(t.line, 120).trim()) ? {
      name: str(t.name, 80), price: str(t.price, 24), line: str(t.line, 120),
      v: oneOf(t.v, ['top', 'bottom'] as const, 'bottom'),
      h: oneOf(t.h, ['left', 'center', 'right'] as const, 'left'),
      size: oneOf(t.size, ['s', 'm', 'l'] as const, 'm'),
      tone: oneOf(t.tone, ['light', 'dark'] as const, 'light'),
      when: oneOf(t.when, ['all', 'end'] as const, 'all'),
      hold: clamp(t.hold, 1, 30, DEFAULT_TEXT.hold),
    } : null,
  }
}

/**
 * Where the cutout sits on a W×H frame: scaled to cover the frame (the way a start frame fills a
 * video of the same shape), then the person's size and nudges on top. Whole pixels, like ffmpeg.
 */
export function placeCutout(W: number, H: number, cw: number, ch: number, lock: Pick<FinishLock, 'scale' | 'dx' | 'dy'>) {
  const s = Math.max(W / cw, H / ch) * lock.scale
  const w = Math.max(2, Math.round(cw * s))
  const h = Math.max(2, Math.round(ch * s))
  return { w, h, x: Math.round((W - w) / 2 + lock.dx * W), y: Math.round((H - h) / 2 + lock.dy * H) }
}

/** When a layer is visible: fully from `on` to `off`, fading over FADE at whichever edge isn't the clip's own. */
export function shownBetween(when: LockWhen | TextWhen, hold: number, duration: number): { on: number; off: number } {
  if (when === 'start') return { on: 0, off: Math.min(duration, hold) }
  if (when === 'end') return { on: Math.max(0, duration - hold), off: duration }
  return { on: 0, off: duration }
}

/** Opacity at time t (preview only; the export uses ffmpeg's fade filter with the same window). */
export function opacityAt(t: number, when: LockWhen | TextWhen, hold: number, duration: number) {
  const { on, off } = shownBetween(when, hold, duration)
  if (when === 'start') return t <= off ? 1 : Math.max(0, 1 - (t - off) / FADE)
  if (when === 'end') return t >= on + FADE ? 1 : Math.max(0, (t - on) / FADE)
  return 1
}

/** Text sizes, as a share of the frame height. */
const TEXT_UNIT = { s: 0.045, m: 0.06, l: 0.08 } as const

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (cur && ctx.measureText(next).width > max) { lines.push(cur); cur = w } else cur = next
  }
  if (cur) lines.push(cur)
  return lines.slice(0, 3)
}

/**
 * Draws the name, line and price onto a W×H transparent canvas. The browser does the typesetting,
 * so the export uses the exact pixels the preview shows.
 */
export function drawText(canvas: HTMLCanvasElement, W: number, H: number, t: FinishText, fontFamily: string) {
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, W, H)
  const u = H * TEXT_UNIT[t.size]
  const marginX = Math.max(W * 0.05, H * 0.06)
  const marginY = H * 0.07
  const maxW = W * (t.h === 'center' ? 0.8 : 0.55)
  const rows: { text: string; px: number; weight: number; gap: number }[] = []
  const add = (text: string, px: number, weight: number, gap: number) => {
    ctx.font = `${weight} ${px}px ${fontFamily}`
    for (const line of wrap(ctx, text, maxW)) rows.push({ text: line, px, weight, gap })
  }
  if (t.name.trim()) add(t.name, u, 700, u * 0.2)
  if (t.line.trim()) add(t.line, u * 0.55, 450, u * 0.25)
  if (t.price.trim()) add(t.price, u * 1.25, 800, u * 0.3)
  if (!rows.length) return
  const height = rows.reduce((n, r, i) => n + r.px * 1.12 + (i ? r.gap : 0), 0)
  let y = t.v === 'top' ? marginY : H - marginY - height
  const x = t.h === 'left' ? marginX : t.h === 'right' ? W - marginX : W / 2
  ctx.textAlign = t.h
  ctx.textBaseline = 'top'
  ctx.fillStyle = t.tone === 'light' ? '#ffffff' : '#111111'
  ctx.shadowColor = t.tone === 'light' ? 'rgba(0,0,0,.5)' : 'rgba(255,255,255,.45)'
  ctx.shadowBlur = u * 0.35
  ctx.shadowOffsetY = u * 0.04
  rows.forEach((r, i) => {
    if (i) y += r.gap
    ctx.font = `${r.weight} ${r.px}px ${fontFamily}`
    ctx.fillText(r.text, x, y)
    y += r.px * 1.12
  })
}
