/**
 * The music lane: sound files under the video, the beats found in them, and how loud the video's own
 * sound is. Pure, like the rest of the model: the browser, the server and Claude all use it.
 */

/** A sound file on the music lane ("job:<id>#<n>" for a library creation, else its media URL). */
export type AudioSource = { ref: string; url: string; duration: number; title: string }

export type Track = {
  id: string
  name?: string
  source: AudioSource
  /** When it starts on the timeline, and which seconds of the file it plays. */
  start: number
  in: number
  out: number
  /** 1 is as recorded; 0 to 2. */
  volume: number
  /** Seconds of fade at each end. */
  fadeIn: number
  fadeOut: number
  /** Goes quieter while the video's own sound (talking) or a voice track plays. */
  duck: boolean
  /** A voiceover: never ducked itself, and ducking music drops under it. */
  voice?: boolean
  /** Found by listening to the file: beats are seconds into the file. */
  bpm?: number
  beats?: number[]
}

export type Sound = {
  tracks: Track[]
  /** The video's own sound: 1 is as recorded, 0 is silent. */
  clipVolume: number
}

export type TrackPatch = Partial<Pick<Track, 'name' | 'start' | 'in' | 'out' | 'volume' | 'fadeIn' | 'fadeOut' | 'duck'>>

export const MAX_TRACKS = 12
export const MAX_BEATS = 20000
/** Shortest stretch of a sound file a track can play, seconds. */
export const MIN_TRACK = 0.1

export const emptySound = (): Sound => ({ tracks: [], clipVolume: 1 })
export const copySound = (s: Sound): Sound => ({ ...s, tracks: s.tracks.map(t => ({ ...t, source: { ...t.source } })) })
export const trackLength = (t: Pick<Track, 'in' | 'out'>) => Math.max(0, t.out - t.in)
export const trackEnd = (t: Pick<Track, 'start' | 'in' | 'out'>) => t.start + trackLength(t)
export const newTrackId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

const round = (n: number) => Math.round(n * 1e6) / 1e6
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
const finite = (n: unknown, d: number) => (typeof n === 'number' && Number.isFinite(n) ? n : d)

/** The beats of a track as timeline seconds, keeping every `every`-th one (1 = every beat, 4 = every bar in 4/4). */
export function timelineBeats(t: Track, every = 1): number[] {
  const out: number[] = []
  const n = Math.max(1, Math.round(every))
  let k = 0
  for (const b of t.beats ?? []) {
    if (b < t.in - 1e-6 || b > t.out + 1e-6) continue
    if (k++ % n === 0) out.push(round(t.start + b - t.in))
  }
  return out
}

/** A track with every value in range: the same rules for people, Claude and the server. */
export function cleanTrack(t: Track): Track {
  const dur = Math.max(MIN_TRACK, finite(t.source.duration, MIN_TRACK))
  const a = round(clamp(finite(t.in, 0), 0, dur - MIN_TRACK))
  const b = round(clamp(finite(t.out, dur), a + MIN_TRACK, dur))
  const len = b - a
  const beats = Array.isArray(t.beats) ? t.beats.filter(x => Number.isFinite(x) && x >= 0 && x <= dur).slice(0, MAX_BEATS).map(round).sort((x, y) => x - y) : undefined
  return {
    ...t,
    name: t.name?.trim().slice(0, 80) || undefined,
    start: round(clamp(finite(t.start, 0), 0, 24 * 3600)),
    in: a,
    out: b,
    volume: round(clamp(finite(t.volume, 1), 0, 2)),
    fadeIn: round(clamp(finite(t.fadeIn, 0), 0, len / 2)),
    fadeOut: round(clamp(finite(t.fadeOut, 0), 0, len / 2)),
    duck: t.voice ? false : !!t.duck,
    voice: t.voice ? true : undefined,
    bpm: t.bpm && Number.isFinite(t.bpm) ? Math.round(clamp(t.bpm, 30, 300) * 10) / 10 : undefined,
    beats: beats?.length ? beats : undefined,
  }
}

/** How loud a track is `t` seconds into what it plays (0 to `volume`), with its fades. */
export function trackGain(tr: Pick<Track, 'in' | 'out' | 'volume' | 'fadeIn' | 'fadeOut'>, t: number): number {
  const len = trackLength(tr)
  if (t < 0 || t > len) return 0
  let g = tr.volume
  if (tr.fadeIn > 0 && t < tr.fadeIn) g *= t / tr.fadeIn
  if (tr.fadeOut > 0 && t > len - tr.fadeOut) g *= (len - t) / tr.fadeOut
  return Math.max(0, g)
}

/**
 * Re-times the main lane so every cut lands on a beat: each clip ends on the beat nearest to where it
 * ends now (at least 0.3 s long, and never longer than its file). A `fixed` clip (seconds being redone)
 * keeps its length. Returns the new out points by clip id.
 */
export function beatCuts(clips: { id: string; in: number; out: number; max: number; fixed?: boolean }[], beats: number[]): Map<string, number> {
  const out = new Map<string, number>()
  let at = 0
  for (const c of clips) {
    const len = Math.max(0, c.out - c.in)
    if (c.fixed) { at += len; continue }
    const room = c.max - c.in
    const want = at + len
    let pick: number | null = null
    for (const b of beats) {
      const l = b - at
      if (l < 0.3 || l > room + 1e-6) continue
      if (pick === null || Math.abs(b - want) < Math.abs(pick - want)) pick = b
    }
    if (pick === null) { at += len; continue }
    out.set(c.id, round(c.in + (pick - at)))
    at = pick
  }
  return out
}
