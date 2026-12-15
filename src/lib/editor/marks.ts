/**
 * Markers: named moments on the timeline (a chapter, a beat to land on, a note to come back to), and the
 * small time helpers that make an hours-long edit easy to move around in: reading a typed time, finding the
 * next marker, and turning markers into chapters for a video page.
 */

export const MARKER_COLORS = ['yellow', 'red', 'green', 'blue', 'purple'] as const
export type MarkerColor = (typeof MARKER_COLORS)[number]

export type Marker = {
  id: string
  /** Timeline seconds, on a frame. */
  t: number
  name: string
  color: MarkerColor
}

export const MAX_MARKERS = 500
export const MARKER_NAME_MAX = 60

export const newMarkerId = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
export const isMarkerId = (v: unknown): v is string => typeof v === 'string' && /^n[a-z0-9]{4,30}$/.test(v)
export const isMarkerColor = (v: unknown): v is MarkerColor => typeof v === 'string' && (MARKER_COLORS as readonly string[]).includes(v)

/** Markers in time order; a tie keeps the order they were added in. */
export const sortMarkers = (list: Marker[]) => [...list].sort((a, b) => a.t - b.t)

/** The marker before or after t (more than half a frame away), or null at either end. */
export function nearMarker(list: Marker[] | undefined, t: number, dir: 1 | -1, fps: number): Marker | null {
  const eps = 0.5 / Math.max(1, fps)
  const sorted = sortMarkers(list ?? [])
  if (dir > 0) return sorted.find(m => m.t > t + eps) ?? null
  return sorted.findLast(m => m.t < t - eps) ?? null
}

/** 1:02:03 for an hour or more, else 2:03: how a video page writes chapter times. */
export function clockTime(t: number): string {
  const s = Math.max(0, Math.floor(t + 1e-6))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export type Chapters = {
  text: string
  /** Why a video page won't show them as chapters yet, in plain words; null when they're fine. */
  problem: string | null
}

/**
 * The markers as chapters ("0:00 Intro" lines). Video pages want the first at 0:00, at least three, and each
 * at least ten seconds long; a missing 0:00 is added as "Start", and anything else is said, not hidden.
 */
export function chapters(list: Marker[] | undefined, length: number): Chapters {
  const sorted = sortMarkers(list ?? []).filter(m => m.t < length)
  const rows = sorted.map(m => ({ t: Math.floor(m.t + 1e-6), name: m.name.trim() || 'Chapter' }))
  if (!rows.length || rows[0].t > 0) rows.unshift({ t: 0, name: 'Start' })
  // Two markers in the same second would read as one: keep the first.
  const kept = rows.filter((r, i) => i === 0 || r.t !== rows[i - 1].t)
  const hours = length >= 3600
  const fmt = (t: number) => {
    const c = clockTime(t)
    return hours && c.split(':').length === 2 ? `0:${c.padStart(5, '0')}` : c
  }
  const text = kept.map(r => `${fmt(r.t)} ${r.name}`).join('\n')
  let problem: string | null = null
  if (kept.length < 3) problem = 'Add at least three markers to use them as chapters.'
  else {
    const ends = [...kept.slice(1).map(r => r.t), length]
    const short = kept.findIndex((r, i) => ends[i] - r.t < 10)
    if (short >= 0) problem = `“${kept[short].name}” is shorter than 10 seconds. Chapters need at least 10 each.`
  }
  return { text, problem }
}

/**
 * A time someone typed: "90" or "90.5" (seconds), "1:30", "1:30.12" (the number after the dot is a frame,
 * as the editor shows times), "1:02:03" or "1:02:03.05". Null when it can't be read.
 */
export function parseTime(raw: string, fps: number): number | null {
  const s = raw.trim().replace(',', '.')
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/)
  if (!m) return null
  const [h, mm, ss, ff] = [Number(m[1] ?? 0), Number(m[2]), Number(m[3]), m[4] === undefined ? 0 : Number(m[4])]
  if (ss >= 60 || (m[1] !== undefined && mm >= 60)) return null
  const rate = Math.max(1, Math.round(fps))
  if (ff >= rate) return null
  return h * 3600 + mm * 60 + ss + ff / rate
}

/** The widest the timeline may get, in pixels (browsers stop laying out past ~17 million). */
export const MAX_LANE_PX = 8_000_000

/** The zoom room for a timeline `width` pixels wide showing `length` seconds: whole video to a few frames. */
export function zoomRange(width: number, length: number, fps: number): { fit: number; max: number } {
  const room = Math.max(40, width - 48)
  const fit = room / Math.max(0.5, length)
  // At the closest, about six frames fill the view, but the whole lane stays under what a browser can lay out.
  const max = Math.max(fit, Math.min(room / Math.max(6 / Math.max(1, fps), 0.05), MAX_LANE_PX / Math.max(0.5, length)))
  return { fit, max }
}

/** The ruler's steps for this many pixels a second: labels at least ~72 px apart, on round numbers. */
export function rulerStep(pps: number, fps: number): { major: number; minor: number } {
  const frame = 1 / Math.max(1, fps)
  const frames = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15].filter(n => Math.round(fps) % n === 0 && n < fps).map(n => n * frame)
  const steps = [...frames, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400]
  const major = steps.find(s => s * pps >= 72) ?? 28800
  const minor = major < 1 ? frame : major === 1 ? (frame * pps >= 6 ? frame : 0.2) : major / (major >= 60 && major % 4 === 0 && major < 600 ? 4 : 5)
  return { major, minor }
}
