/**
 * The music maker and sound effects: a small synthesizer that writes beats, basslines, chords, melodies
 * and effects as plain samples. It's pure, so the browser plays exactly what the server saves, and the
 * same settings always give the same sound.
 */

export const STEPS = 16
export const DRUM_PARTS = [
  { id: 'kick', label: 'Kick' },
  { id: 'snare', label: 'Snare' },
  { id: 'clap', label: 'Clap' },
  { id: 'hat', label: 'Hi-hat' },
  { id: 'open', label: 'Open hat' },
] as const
export type DrumPart = (typeof DRUM_PARTS)[number]['id']
export type Drums = Record<DrumPart, boolean[]>

export const KEYS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const
export const CHORD_SOUNDS = [
  { id: 'keys', label: 'Keys' },
  { id: 'pad', label: 'Pad' },
  { id: 'pluck', label: 'Pluck' },
] as const
export type ChordSound = (typeof CHORD_SOUNDS)[number]['id']
export type Kit = 'boom' | 'punch' | 'soft'

/** Four chords, one a bar, as steps of the scale (0 is the key's own chord). */
export const PROGRESSIONS = [
  { id: 'rising', label: 'Rising', degrees: [0, 5, 2, 6] },
  { id: 'pop', label: 'Pop', degrees: [0, 4, 5, 3] },
  { id: 'bittersweet', label: 'Bittersweet', degrees: [5, 3, 0, 4] },
  { id: 'dark', label: 'Dark', degrees: [0, 3, 4, 0] },
  { id: 'jazzy', label: 'Jazzy', degrees: [1, 4, 0, 5] },
  { id: 'vamp', label: 'Two chords', degrees: [0, 3, 0, 3] },
] as const
export type ProgressionId = (typeof PROGRESSIONS)[number]['id']

export type Parts = { drums: boolean; bass: boolean; chords: boolean; melody: boolean }
export const PART_NAMES: Record<keyof Parts, string> = { drums: 'Drums', bass: 'Bass', chords: 'Chords', melody: 'Melody' }

export type BeatSpec = {
  style: StyleId
  /** Beats a minute. */
  bpm: number
  /** The key's note, 0 = C to 11 = B. */
  root: number
  minor: boolean
  progression: ProgressionId
  drums: Drums
  parts: Parts
  chordSound: ChordSound
  kit: Kit
  /** 0 straight to 1 a full shuffle. */
  swing: number
  /** Warm, dusty tape sound. */
  lofi: boolean
  /** Picks the melody; the same number always gives the same tune. */
  seed: number
}

export const BPM_MIN = 60
export const BPM_MAX = 180

/** A row of 16 steps from a string like "x...x...": x is a hit. */
const row = (s: string) => Array.from({ length: STEPS }, (_, i) => s[i] === 'x')
const kit = (k: string, s: string, c: string, h: string, o: string): Drums => ({ kick: row(k), snare: row(s), clap: row(c), hat: row(h), open: row(o) })

/** A starting point for each kind of music; everything in it can be changed. */
export const STYLES = [
  { id: 'lofi', label: 'Lo-fi', spec: { bpm: 78, root: 9, minor: true, progression: 'jazzy', chordSound: 'keys', kit: 'soft', swing: 0.55, lofi: true, parts: { drums: true, bass: true, chords: true, melody: true },
    drums: kit('x.....x...x.....', '....x.......x...', '................', 'x.x.x.x.x.x.x.x.', '................') } },
  { id: 'hiphop', label: 'Hip hop', spec: { bpm: 90, root: 2, minor: true, progression: 'dark', chordSound: 'keys', kit: 'punch', swing: 0.35, lofi: false, parts: { drums: true, bass: true, chords: true, melody: false },
    drums: kit('x......xx.x.....', '....x.......x...', '................', 'x.x.x.x.x.x.x.xx', '..............x.') } },
  { id: 'trap', label: 'Trap', spec: { bpm: 140, root: 4, minor: true, progression: 'rising', chordSound: 'pad', kit: 'boom', swing: 0, lofi: false, parts: { drums: true, bass: true, chords: true, melody: true },
    drums: kit('x......x..x.....', '........x.......', '........x.......', 'x.xxx.x.x.xxx.xx', '................') } },
  { id: 'house', label: 'House', spec: { bpm: 124, root: 5, minor: true, progression: 'vamp', chordSound: 'pluck', kit: 'punch', swing: 0.1, lofi: false, parts: { drums: true, bass: true, chords: true, melody: false },
    drums: kit('x...x...x...x...', '................', '....x.......x...', '..x...x...x...x.', '..x...x...x...x.') } },
  { id: 'pop', label: 'Pop', spec: { bpm: 108, root: 0, minor: false, progression: 'pop', chordSound: 'pluck', kit: 'punch', swing: 0, lofi: false, parts: { drums: true, bass: true, chords: true, melody: true },
    drums: kit('x.....x.x.......', '....x.......x...', '....x.......x...', 'x.x.x.x.x.x.x.x.', '................') } },
  { id: 'cinematic', label: 'Cinematic', spec: { bpm: 84, root: 2, minor: true, progression: 'rising', chordSound: 'pad', kit: 'boom', swing: 0, lofi: false, parts: { drums: true, bass: true, chords: true, melody: true },
    drums: kit('x.........x.....', '................', '........x.......', '................', '................') } },
  { id: 'synthwave', label: 'Synthwave', spec: { bpm: 100, root: 11, minor: true, progression: 'bittersweet', chordSound: 'pad', kit: 'punch', swing: 0, lofi: false, parts: { drums: true, bass: true, chords: true, melody: true },
    drums: kit('x.......x.......', '....x.......x...', '................', 'x.x.x.x.x.x.x.x.', '................') } },
  { id: 'chill', label: 'Calm', spec: { bpm: 70, root: 7, minor: false, progression: 'bittersweet', chordSound: 'keys', kit: 'soft', swing: 0.2, lofi: true, parts: { drums: false, bass: true, chords: true, melody: true },
    drums: kit('x.......x.......', '....x.......x...', '................', '..x...x...x...x.', '................') } },
] as const
export type StyleId = (typeof STYLES)[number]['id']

const copyDrums = (d: Readonly<Record<DrumPart, readonly boolean[]>>): Drums => ({ kick: [...d.kick], snare: [...d.snare], clap: [...d.clap], hat: [...d.hat], open: [...d.open] })

/** The settings a style starts from. */
export function styleSpec(id: StyleId, seed = 1): BeatSpec {
  const s = (STYLES.find(x => x.id === id) ?? STYLES[0])
  return { style: s.id, ...s.spec, parts: { ...s.spec.parts }, drums: copyDrums(s.spec.drums), seed }
}

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Any settings (from the browser, Claude or a saved file) made safe: unknown values fall back to the style's. */
export function cleanSpec(raw: unknown): BeatSpec {
  const r = isObj(raw) ? raw : {}
  const style = STYLES.some(s => s.id === r.style) ? (r.style as StyleId) : 'lofi'
  const base = styleSpec(style)
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
  const drums = copyDrums(base.drums)
  if (isObj(r.drums)) {
    for (const { id } of DRUM_PARTS) {
      const steps = r.drums[id]
      if (Array.isArray(steps)) drums[id] = Array.from({ length: STEPS }, (_, i) => steps[i] === true)
    }
  }
  const parts = { ...base.parts }
  if (isObj(r.parts)) for (const k of Object.keys(parts) as (keyof Parts)[]) if (typeof r.parts[k] === 'boolean') parts[k] = r.parts[k] as boolean
  return {
    style,
    bpm: Math.round(clamp(num(r.bpm, base.bpm), BPM_MIN, BPM_MAX)),
    root: Math.round(clamp(num(r.root, base.root), 0, 11)),
    minor: typeof r.minor === 'boolean' ? r.minor : base.minor,
    progression: PROGRESSIONS.some(p => p.id === r.progression) ? (r.progression as ProgressionId) : base.progression,
    drums,
    parts,
    chordSound: CHORD_SOUNDS.some(c => c.id === r.chordSound) ? (r.chordSound as ChordSound) : base.chordSound,
    kit: r.kit === 'boom' || r.kit === 'punch' || r.kit === 'soft' ? r.kit : base.kit,
    swing: Math.round(clamp(num(r.swing, base.swing), 0, 1) * 100) / 100,
    lofi: typeof r.lofi === 'boolean' ? r.lofi : base.lofi,
    seed: Math.round(clamp(num(r.seed, 1), 1, 1e9)),
  }
}

/** True when something would be heard. */
export const hasSound = (s: BeatSpec) =>
  (s.parts.drums && DRUM_PARTS.some(p => s.drums[p.id].some(Boolean))) || s.parts.bass || s.parts.chords || s.parts.melody

export const barSeconds = (bpm: number) => (4 * 60) / bpm

/** "Lo-fi, 78 BPM, A minor": what a beat is called in the library. */
export function beatTitle(s: BeatSpec): string {
  const style = STYLES.find(x => x.id === s.style)?.label ?? 'Beat'
  return `${style} beat, ${s.bpm} BPM, ${KEYS[s.root]} ${s.minor ? 'minor' : 'major'}`
}

// ---------------------------------------------------------------- notes and chords

const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const MINOR = [0, 2, 3, 5, 7, 8, 10]

/** The MIDI note of scale step `degree` (any integer) in the key, counted from `base` (the key's note). */
export function scaleNote(root: number, minor: boolean, degree: number, base = 48): number {
  const scale = minor ? MINOR : MAJOR
  const oct = Math.floor(degree / 7)
  return base + root + scale[((degree % 7) + 7) % 7] + 12 * oct
}

/** The notes of the chord on a scale step: a triad, or a seventh chord when `seventh`. */
export function chordNotes(root: number, minor: boolean, degree: number, seventh: boolean, base = 48): number[] {
  const steps = seventh ? [0, 2, 4, 6] : [0, 2, 4]
  return steps.map(s => scaleNote(root, minor, degree + s, base))
}

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12)

// ---------------------------------------------------------------- building blocks

/** A small, fast, seeded random number source (mulberry32). */
export function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A two-pole filter (the usual audio cookbook one). */
class Filter {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0
  constructor(private sr: number, private type: 'low' | 'high' | 'band', freq: number, private q = 0.707) { this.set(freq) }
  set(freq: number) {
    const w = (2 * Math.PI * clamp(freq, 10, this.sr * 0.45)) / this.sr
    const cos = Math.cos(w), alpha = Math.sin(w) / (2 * this.q)
    let b0: number, b1: number, b2: number
    if (this.type === 'low') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0 }
    else if (this.type === 'high') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0 }
    else { b0 = alpha; b1 = 0; b2 = -alpha }
    const a0 = 1 + alpha
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = (-2 * cos) / a0; this.a2 = (1 - alpha) / a0
  }
  run(x: number) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y
    return y
  }
}

/** A stereo buffer being written. */
type Bus = { l: Float32Array; r: Float32Array }
const bus = (n: number): Bus => ({ l: new Float32Array(n), r: new Float32Array(n) })

/** Adds a mono sound at sample `at`, panned (−1 left to 1 right). */
function put(b: Bus, at: number, sound: Float32Array, gain: number, pan = 0) {
  const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4), gr = gain * Math.sin(((pan + 1) * Math.PI) / 4)
  const n = Math.min(sound.length, b.l.length - at)
  for (let i = Math.max(0, -at); i < n; i++) { b.l[at + i] += sound[i] * gl; b.r[at + i] += sound[i] * gr }
}

// ---------------------------------------------------------------- drums

function kick(sr: number, k: Kit): Float32Array {
  const len = k === 'boom' ? 0.9 : k === 'soft' ? 0.35 : 0.42
  const out = new Float32Array(Math.round(len * sr))
  const f0 = k === 'boom' ? 160 : 150, f1 = k === 'boom' ? 42 : 48
  const drop = k === 'boom' ? 18 : 30, decay = k === 'boom' ? 0.42 : k === 'soft' ? 0.13 : 0.16
  const rnd = random(7)
  let ph = 0
  for (let i = 0; i < out.length; i++) {
    const t = i / sr
    ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t * drop))) / sr
    const body = Math.sin(ph) * Math.exp(-t / decay)
    const click = t < 0.004 ? (rnd() * 2 - 1) * (1 - t / 0.004) * (k === 'soft' ? 0.15 : 0.4) : 0
    out[i] = Math.tanh((body + click) * (k === 'boom' ? 1.8 : 1.3)) * Math.min(1, t * 2000)
  }
  return out
}

function snare(sr: number, k: Kit): Float32Array {
  const out = new Float32Array(Math.round(0.3 * sr))
  const hp = new Filter(sr, 'high', k === 'soft' ? 900 : 1300)
  const lp = new Filter(sr, 'low', k === 'soft' ? 5000 : 9000)
  const rnd = random(11)
  const nd = k === 'soft' ? 0.09 : 0.12
  for (let i = 0; i < out.length; i++) {
    const t = i / sr
    const tone = (Math.sin(2 * Math.PI * 185 * t) + 0.5 * Math.sin(2 * Math.PI * 330 * t)) * Math.exp(-t / 0.045)
    const noise = lp.run(hp.run(rnd() * 2 - 1)) * Math.exp(-t / nd)
    out[i] = (0.45 * tone + 0.9 * noise) * Math.min(1, t * 3000)
  }
  return out
}

function clap(sr: number): Float32Array {
  const out = new Float32Array(Math.round(0.35 * sr))
  const bp = new Filter(sr, 'band', 1150, 1.1)
  const rnd = random(13)
  for (let i = 0; i < out.length; i++) {
    const t = i / sr
    let env = 0
    for (const s of [0, 0.011, 0.022]) if (t >= s) env = Math.max(env, Math.exp(-(t - s) / 0.007))
    if (t >= 0.03) env = Math.max(env, 0.6 * Math.exp(-(t - 0.03) / 0.11))
    out[i] = bp.run(rnd() * 2 - 1) * env * 2.2
  }
  return out
}

function hat(sr: number, open: boolean): Float32Array {
  const len = open ? 0.38 : 0.07
  const out = new Float32Array(Math.round(len * sr))
  const hp = new Filter(sr, 'high', 7200)
  const rnd = random(open ? 17 : 19)
  const decay = open ? 0.14 : 0.022
  for (let i = 0; i < out.length; i++) {
    const t = i / sr
    // A little metal: square waves at odd ratios under the noise.
    let metal = 0
    for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) metal += Math.sin(2 * Math.PI * f * 8 * t) > 0 ? 1 : -1
    out[i] = hp.run((rnd() * 2 - 1) * 0.7 + metal * 0.06) * Math.exp(-t / decay)
  }
  return out
}

// ---------------------------------------------------------------- tones

/** A pitched voice for `dur` seconds plus its release. */
function voice(sr: number, kind: 'keys' | 'pad' | 'pluck' | 'bass' | 'sub' | 'lead', midi: number, dur: number, rnd: () => number): Float32Array {
  const rel = kind === 'pad' ? 0.6 : kind === 'keys' ? 0.35 : kind === 'sub' ? 0.08 : kind === 'lead' ? 0.12 : 0.06
  const n = Math.round((dur + rel) * sr)
  const out = new Float32Array(n)
  const f = hz(midi)
  const lp = new Filter(sr, 'low', kind === 'pad' ? 1700 : kind === 'bass' ? 420 : kind === 'pluck' ? 3200 : 5000, kind === 'pluck' ? 1.2 : 0.8)
  const phase = [rnd(), rnd(), rnd()].map(x => x * 2 * Math.PI)
  const detune = [1, Math.pow(2, 7 / 1200), Math.pow(2, -7 / 1200)]
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const gate = t < dur ? 1 : Math.exp(-(t - dur) / (rel / 4))
    let x = 0
    let env = 1
    switch (kind) {
      case 'keys': {
        // An electric piano: a soft tone, a bell on the attack, a slow wobble.
        env = Math.min(1, t / 0.004) * (0.35 + 0.65 * Math.exp(-t / 0.9))
        x = Math.sin(2 * Math.PI * f * t) + 0.22 * Math.sin(4 * Math.PI * f * t) + 0.18 * Math.sin(2 * Math.PI * f * 7 * t) * Math.exp(-t / 0.05)
        x *= 1 + 0.12 * Math.sin(2 * Math.PI * 4.6 * t)
        break
      }
      case 'pad': {
        env = Math.min(1, t / 0.35)
        for (let v = 0; v < 3; v++) { const p = ((f * detune[v] * t + phase[v] / (2 * Math.PI)) % 1); x += (2 * p - 1) / 3 }
        if ((i & 63) === 0) lp.set(1100 + 700 * Math.sin(2 * Math.PI * 0.15 * t))
        break
      }
      case 'pluck': {
        env = Math.min(1, t / 0.002) * Math.exp(-t / 0.28)
        const p = (f * t) % 1
        x = 2 * p - 1
        if ((i & 31) === 0) lp.set(400 + 3600 * Math.exp(-t / 0.09))
        break
      }
      case 'bass': {
        env = Math.min(1, t / 0.005) * (0.6 + 0.4 * Math.exp(-t / 0.25))
        const p = (f * t) % 1
        x = Math.sin(2 * Math.PI * f * t) + 0.35 * (2 * p - 1)
        break
      }
      case 'sub': {
        // An 808: a sine with a little growl, held as long as the note.
        env = Math.min(1, t / 0.004) * Math.exp(-t / Math.max(0.4, dur))
        x = Math.tanh(1.6 * Math.sin(2 * Math.PI * f * t))
        break
      }
      case 'lead': {
        env = Math.min(1, t / 0.01) * (0.55 + 0.45 * Math.exp(-t / 0.3))
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t / 0.3)
        const p = (f * vib * t) % 1
        x = 1 - 4 * Math.abs(p - 0.5) // triangle
        break
      }
    }
    out[i] = lp.run(x) * env * gate
  }
  return out
}

// ---------------------------------------------------------------- effects

/** A simple room: four combs and two all-passes per side (the classic recipe), wet only. */
function reverb(src: Bus, sr: number, size = 0.82, damp = 0.35): Bus {
  const n = src.l.length
  const out = bus(n)
  const scale = sr / 44100
  const side = (input: Float32Array, output: Float32Array, spread: number) => {
    const combs = [1116, 1188, 1277, 1356].map(d => ({ buf: new Float32Array(Math.round((d + spread) * scale)), i: 0, store: 0 }))
    const alls = [556, 441].map(d => ({ buf: new Float32Array(Math.round((d + spread) * scale)), i: 0 }))
    for (let s = 0; s < n; s++) {
      const x = input[s] * 0.015
      let y = 0
      for (const c of combs) {
        const o = c.buf[c.i]
        c.store = o * (1 - damp) + c.store * damp
        c.buf[c.i] = x + c.store * size
        c.i = (c.i + 1) % c.buf.length
        y += o
      }
      for (const a of alls) {
        const o = a.buf[a.i]
        a.buf[a.i] = y + o * 0.5
        a.i = (a.i + 1) % a.buf.length
        y = o - y
      }
      output[s] = y
    }
  }
  side(src.l, out.l, 0)
  side(src.r, out.r, 23)
  return out
}

/** An echo that bounces between the sides. */
function echo(src: Bus, sr: number, seconds: number, feedback: number): Bus {
  const n = src.l.length
  const d = Math.max(1, Math.round(seconds * sr))
  const out = bus(n)
  for (let i = 0; i < n; i++) {
    const back = i - d
    out.l[i] = (back >= 0 ? (src.r[back] + out.r[back] * feedback) : 0)
    out.r[i] = (back >= 0 ? (src.l[back] + out.l[back] * feedback) : 0)
  }
  return out
}

function mixInto(dst: Bus, src: Bus, gain: number) {
  for (let i = 0; i < dst.l.length; i++) { dst.l[i] += src.l[i] * gain; dst.r[i] += src.r[i] * gain }
}

/** The loudest moment set just under full scale; the hits keep their punch. */
function finish(b: Bus, peak = 0.89) {
  let max = 0
  for (let i = 0; i < b.l.length; i++) max = Math.max(max, Math.abs(b.l[i]), Math.abs(b.r[i]))
  if (max > 1e-6) { const g = peak / max; for (let i = 0; i < b.l.length; i++) { b.l[i] *= g; b.r[i] *= g } }
}

// ---------------------------------------------------------------- the beat

export type Rendered = { left: Float32Array; right: Float32Array; sampleRate: number; seconds: number }

/**
 * Writes `bars` bars of the beat. With `loop`, the echoes and reverb that run past the end come back in
 * at the start, so it repeats without a seam; otherwise the last two seconds fade out.
 */
export function renderBeat(raw: BeatSpec, bars: number, sampleRate: number, opts: { loop?: boolean; /** Skip the final level (for measuring parts). */ raw?: boolean } = {}): Rendered {
  const s = cleanSpec(raw)
  const sr = sampleRate
  bars = Math.max(1, Math.round(bars))
  const step = barSeconds(s.bpm) / STEPS
  const body = Math.round(bars * STEPS * step * sr)
  const tail = Math.round(3 * sr)
  const n = body + tail
  const rnd = random(s.seed * 7919 + 3)
  const prog = (PROGRESSIONS.find(p => p.id === s.progression) ?? PROGRESSIONS[0]).degrees
  const seventh = s.progression === 'jazzy' || s.chordSound === 'keys'
  /** Where a 16th lands, with the swing on the off ones. */
  const at = (bar: number, st: number) => Math.round(((bar * STEPS + st) * step + (st % 2 === 1 ? (s.swing * step) / 3 : 0)) * sr)

  const drums = bus(n), low = bus(n), keys = bus(n), lead = bus(n)
  const pump = new Float32Array(n).fill(1)

  if (s.parts.drums) {
    const sounds = { kick: kick(sr, s.kit), snare: snare(sr, s.kit), clap: clap(sr), hat: hat(sr, false), open: hat(sr, true) }
    for (let bar = 0; bar < bars; bar++) {
      for (let st = 0; st < STEPS; st++) {
        const i = at(bar, st)
        const accent = st % 4 === 0 ? 1 : st % 2 === 0 ? 0.8 : 0.62
        if (s.drums.kick[st]) {
          put(drums, i, sounds.kick, s.kit === 'soft' ? 1.2 : 1)
          // Everything else ducks a little under each kick, so the groove breathes.
          const depth = s.style === 'house' ? 0.5 : 0.22
          for (let j = 0; j < Math.round(0.25 * sr) && i + j < n; j++) pump[i + j] = Math.min(pump[i + j], 1 - depth * Math.exp(-j / (0.07 * sr)))
        }
        if (s.drums.snare[st]) put(drums, i, sounds.snare, 0.62, 0.05)
        if (s.drums.clap[st]) put(drums, i, sounds.clap, 0.5, -0.05)
        if (s.drums.hat[st] && !s.drums.open[st]) put(drums, i, sounds.hat, 0.32 * accent * (0.9 + 0.2 * rnd()), 0.3)
        if (s.drums.open[st]) put(drums, i, sounds.open, 0.3, 0.3)
      }
      // Trap rolls: the last hats of every fourth bar double up.
      if (s.style === 'trap' && bar % 4 === 3) for (let k = 0; k < 6; k++) put(drums, Math.round(((bar * STEPS + 12) * step + (k * step * 4) / 6) * sr), sounds.hat, 0.22, 0.3)
    }
  }

  for (let bar = 0; bar < bars; bar++) {
    const degree = prog[bar % prog.length]
    const chord = chordNotes(s.root, s.minor, degree, seventh, 55)

    if (s.parts.bass) {
      const root = scaleNote(s.root, s.minor, degree, 36)
      const kicks = s.parts.drums ? s.drums.kick.map((k, i) => (k ? i : -1)).filter(i => i >= 0) : []
      const hits = s.style === 'house' ? [2, 6, 10, 14] : kicks.length ? kicks : [0, 8]
      const sub = s.kit === 'boom'
      hits.forEach((h, k) => {
        const next = k + 1 < hits.length ? hits[k + 1] : STEPS
        const len = Math.max(1, Math.min(next - h, s.style === 'house' ? 2 : 8)) * step * 0.92
        put(low, at(bar, h), voice(sr, sub ? 'sub' : 'bass', root, len, rnd), sub ? 0.6 : 0.4)
      })
    }

    if (s.parts.chords) {
      const rhythm: [number, number][] = s.chordSound === 'pad' ? [[0, 16]]
        : s.style === 'house' ? [[2, 1.5], [6, 1.5], [10, 1.5], [14, 1.5]]
        : s.chordSound === 'pluck' ? [[0, 2], [3, 2], [6, 2], [10, 2], [12, 2]]
        : [[0, 6], [6, 4], [10, 6]]
      const g = (s.chordSound === 'pad' ? 0.5 : s.chordSound === 'pluck' ? 0.4 : 0.5) / chord.length
      for (const [st, len] of rhythm) {
        chord.forEach((note, v) => put(keys, at(bar, st) + v * Math.round(0.006 * sr), voice(sr, s.chordSound, note, len * step, rnd), g, (v / (chord.length - 1) - 0.5) * 0.6))
      }
    }
  }

  if (s.parts.melody) {
    // A two-bar motif on the chord's notes, repeated, with a change on every fourth bar so it goes somewhere.
    const motif = Array.from({ length: 8 }, (_, i) => (i === 0 || rnd() < 0.55 ? { tone: Math.floor(rnd() * 5), len: rnd() < 0.3 ? 2 : 1 } : null))
    const motif2 = Array.from({ length: 8 }, (_, i) => (i === 0 || rnd() < 0.5 ? { tone: Math.floor(rnd() * 5), len: rnd() < 0.4 ? 2 : 1 } : null))
    for (let bar = 0; bar < bars; bar++) {
      const degree = prog[bar % prog.length]
      const tones = [0, 2, 4, 7, 9].map(o => scaleNote(s.root, s.minor, degree + o, 60))
      const m = bar % 4 === 3 ? motif2 : motif
      for (let e = 0; e < 8; e++) {
        const note = m[e]
        if (!note) continue
        put(lead, at(bar, e * 2), voice(sr, 'lead', tones[note.tone], note.len * 2 * step * 0.9, rnd), 0.22, 0.1)
      }
    }
  }

  // The mix: drums dry, the music through a room, the melody with an echo, everything breathing with the kick.
  const out = bus(n)
  mixInto(out, drums, 0.95)
  for (let i = 0; i < n; i++) { low.l[i] *= pump[i]; low.r[i] *= pump[i]; keys.l[i] *= pump[i]; keys.r[i] *= pump[i] }
  mixInto(out, low, 1)
  mixInto(out, keys, 1)
  mixInto(out, lead, 1)
  const wetSend = bus(n)
  mixInto(wetSend, keys, 1)
  mixInto(wetSend, lead, 0.8)
  mixInto(out, reverb(wetSend, sr, s.chordSound === 'pad' ? 0.86 : 0.8), s.lofi ? 0.9 : 1.1)
  if (s.parts.melody) mixInto(out, echo(lead, sr, step * 3, 0.38), 0.32)

  if (s.lofi) {
    // Tape warmth and a little crackle.
    const crackle = random(s.seed + 99)
    const lpL = new Filter(sr, 'low', 4200), lpR = new Filter(sr, 'low', 4200)
    for (let i = 0; i < n; i++) {
      const c = crackle() < 0.0006 ? (crackle() * 2 - 1) * 0.12 : 0
      const hiss = (crackle() * 2 - 1) * 0.004
      out.l[i] = lpL.run(out.l[i]) + c + hiss
      out.r[i] = lpR.run(out.r[i]) + c * 0.8 + hiss
    }
  }

  const left = new Float32Array(body), right = new Float32Array(body)
  left.set(out.l.subarray(0, body)); right.set(out.r.subarray(0, body))
  if (opts.loop) {
    for (let i = 0; i < tail && i < body; i++) { left[i] += out.l[body + i]; right[i] += out.r[body + i] }
  } else {
    const fade = Math.min(body, Math.round(2 * sr))
    for (let i = 0; i < fade; i++) { const g = 1 - i / fade; left[body - fade + i] *= g * g; right[body - fade + i] *= g * g }
  }
  if (!opts.raw) finish({ l: left, r: right })
  return { left, right, sampleRate: sr, seconds: body / sr }
}

/** How many bars fill `seconds` (at least 2, at most `maxBars`). */
export const barsFor = (bpm: number, seconds: number, maxBars = 400) => clamp(Math.ceil(seconds / barSeconds(bpm)), 2, maxBars)

// ---------------------------------------------------------------- sound effects

export const SOUND_EFFECTS = [
  { id: 'whoosh', label: 'Whoosh', hint: 'Something flies past' },
  { id: 'riser', label: 'Riser', hint: 'Builds up to a moment' },
  { id: 'boom', label: 'Boom', hint: 'A deep cinematic hit' },
  { id: 'punch', label: 'Punch', hint: 'A short, hard hit' },
  { id: 'drop', label: 'Sub drop', hint: 'The floor falls away' },
  { id: 'pop', label: 'Pop', hint: 'Words or a picture appear' },
  { id: 'ding', label: 'Ding', hint: 'A bright bell' },
  { id: 'glitch', label: 'Glitch', hint: 'Digital stutter' },
] as const
export type SoundEffectId = (typeof SOUND_EFFECTS)[number]['id']
export const isSoundEffect = (v: unknown): v is SoundEffectId => SOUND_EFFECTS.some(x => x.id === v)

export function renderEffect(id: SoundEffectId, sampleRate: number): Rendered {
  const sr = sampleRate
  const len = { whoosh: 1.1, riser: 3.4, boom: 2.6, punch: 0.7, drop: 1.6, pop: 0.25, ding: 1.8, glitch: 0.6 }[id]
  const n = Math.round(len * sr)
  const b = bus(n)
  const rnd = random(31)
  switch (id) {
    case 'whoosh': {
      const bp = new Filter(sr, 'band', 400, 1.4)
      for (let i = 0; i < n; i++) {
        const t = i / n
        bp.set(300 + 2600 * Math.sin(Math.PI * t))
        const x = bp.run(rnd() * 2 - 1) * Math.pow(Math.sin(Math.PI * t), 2) * 2.4
        const pan = t * 2 - 1
        b.l[i] = x * Math.cos(((pan + 1) * Math.PI) / 4); b.r[i] = x * Math.sin(((pan + 1) * Math.PI) / 4)
      }
      break
    }
    case 'riser': {
      const bp = new Filter(sr, 'band', 300, 2)
      let ph = 0
      for (let i = 0; i < n; i++) {
        const t = i / n
        const f = 180 * Math.pow(12, t)
        bp.set(f * 2)
        ph += (2 * Math.PI * f) / sr
        const tone = (((ph / (2 * Math.PI)) % 1) * 2 - 1) * 0.25
        const x = (bp.run(rnd() * 2 - 1) * 1.6 + tone) * Math.pow(t, 2.2) * (t > 0.985 ? (1 - t) / 0.015 : 1)
        b.l[i] = x; b.r[i] = x * (0.9 + 0.1 * Math.sin(40 * t))
      }
      break
    }
    case 'boom':
    case 'punch':
    case 'drop': {
      const big = id === 'boom', drop = id === 'drop'
      const lp = new Filter(sr, 'low', big ? 900 : 2500)
      let ph = 0
      for (let i = 0; i < n; i++) {
        const t = i / sr
        const f = drop ? 30 + 90 * Math.exp(-t * 2.2) : (big ? 32 : 50) + (big ? 110 : 160) * Math.exp(-t * (big ? 9 : 22))
        ph += (2 * Math.PI * f) / sr
        const body = Math.sin(ph) * Math.exp(-t / (drop ? 0.7 : big ? 0.85 : 0.16))
        const crack = lp.run(rnd() * 2 - 1) * Math.exp(-t / (big ? 0.25 : 0.05)) * (drop ? 0 : 0.6)
        const x = Math.tanh((body * 1.2 + crack) * 1.5) * Math.min(1, t * 1500)
        b.l[i] = x; b.r[i] = x
      }
      if (!drop) mixInto(b, reverb(b, sr, 0.88, 0.5), big ? 2.5 : 1.2)
      break
    }
    case 'pop': {
      for (let i = 0; i < n; i++) {
        const t = i / sr
        const f = 520 + 900 * Math.min(1, t / 0.03)
        const x = Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.045) * Math.min(1, t * 4000)
        b.l[i] = x; b.r[i] = x
      }
      break
    }
    case 'ding': {
      for (let i = 0; i < n; i++) {
        const t = i / sr
        const x = (Math.sin(2 * Math.PI * 1318.5 * t) + 0.45 * Math.sin(2 * Math.PI * 2637 * t) * Math.exp(-t / 0.3) + 0.25 * Math.sin(2 * Math.PI * 3954 * 1.01 * t) * Math.exp(-t / 0.12)) * Math.exp(-t / 0.55) * Math.min(1, t * 3000)
        b.l[i] = x; b.r[i] = x
      }
      mixInto(b, reverb(b, sr, 0.8, 0.3), 0.8)
      break
    }
    case 'glitch': {
      let i = 0
      while (i < n) {
        const chunk = Math.round((0.015 + rnd() * 0.05) * sr)
        const f = 80 + rnd() * 1800
        const on = rnd() < 0.75
        const pan = rnd() * 2 - 1
        for (let j = 0; j < chunk && i < n; j++, i++) {
          if (!on) continue
          const x = (Math.sin(2 * Math.PI * f * (j / sr)) > 0 ? 0.5 : -0.5) * (1 - j / chunk) * (1 - i / n)
          b.l[i] = x * (1 - pan) * 0.7; b.r[i] = x * (1 + pan) * 0.7
        }
      }
      break
    }
  }
  finish(b, 0.89)
  return { left: b.l, right: b.r, sampleRate: sr, seconds: n / sr }
}

// ---------------------------------------------------------------- files

/** 16-bit stereo PCM WAV bytes. */
export function wavBytes(r: Pick<Rendered, 'left' | 'right' | 'sampleRate'>): Uint8Array {
  const n = r.left.length
  const data = n * 4
  const buf = new ArrayBuffer(44 + data)
  const v = new DataView(buf)
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE')
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true)
  v.setUint32(24, r.sampleRate, true); v.setUint32(28, r.sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, data, true)
  let o = 44
  for (let i = 0; i < n; i++) {
    v.setInt16(o, Math.round(clamp(r.left[i], -1, 1) * 32767), true)
    v.setInt16(o + 2, Math.round(clamp(r.right[i], -1, 1) * 32767), true)
    o += 4
  }
  return new Uint8Array(buf)
}
