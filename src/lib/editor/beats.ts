/**
 * Finds the beat of a piece of music from its samples, with no model to download:
 *   1. how strongly new sound starts in each moment (spectral flux of log magnitudes);
 *   2. the tempo, from how that strength repeats (autocorrelation, leaning towards 120 BPM);
 *   3. the beats themselves, by dynamic programming: the strongest onsets that are also evenly spaced;
 *   4. which way round they go: beats sit on the kick drum, not on the hi-hats between them.
 * After D. P. W. Ellis, "Beat Tracking by Dynamic Programming", Journal of New Music Research, 2007.
 */

const FRAME = 512
const HOP = 128
/** Slowest and fastest tempo looked for. */
const MIN_BPM = 50
const MAX_BPM = 210
/** How much evenly spaced beats matter against strong onsets. */
const TIGHTNESS = 100

/** In-place radix-2 FFT of re/im (length a power of two). */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

/** Below this, sound is the kick drum and bass. */
const LOW_HZ = 200

/** Onset strength per hop: how much louder each frequency got than in the frame before, and the same for the lows only. */
export function onsetStrength(samples: Float32Array, rate: number): { all: Float64Array; low: Float64Array } {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1)
  const out = new Float64Array(frames)
  const low = new Float64Array(frames)
  const lowBins = Math.max(2, Math.round(LOW_HZ / (rate / FRAME)))
  const win = new Float64Array(FRAME).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FRAME))
  const re = new Float64Array(FRAME)
  const im = new Float64Array(FRAME)
  let prev = new Float64Array(FRAME / 2)
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < FRAME; i++) { re[i] = samples[f * HOP + i] * win[i]; im[i] = 0 }
    fft(re, im)
    const mag = new Float64Array(FRAME / 2)
    let flux = 0
    let lowFlux = 0
    for (let k = 1; k < FRAME / 2; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]))
      if (f > 0) {
        const d = Math.max(0, mag[k] - prev[k])
        flux += d
        if (k <= lowBins) lowFlux += d
      }
    }
    out[f] = flux
    low[f] = lowFlux
    prev = mag
  }
  return { all: out, low }
}

/** The strongest value within a couple of hops of i (an onset is a few hops wide). */
const near = (o: Float64Array, i: number) => {
  let m = 0
  for (let k = Math.max(0, i - 2); k <= Math.min(o.length - 1, i + 2); k++) m = Math.max(m, o[k])
  return m
}

/** The onset strength with its slow swell removed and scaled to unit spread. */
function normalise(o: Float64Array, perSecond: number): Float64Array {
  const half = Math.max(1, Math.round(perSecond * 0.25))
  const out = new Float64Array(o.length)
  let sum = 0
  // A running mean over half a second.
  const pre = new Float64Array(o.length + 1)
  for (let i = 0; i < o.length; i++) pre[i + 1] = pre[i] + o[i]
  for (let i = 0; i < o.length; i++) {
    const a = Math.max(0, i - half)
    const b = Math.min(o.length, i + half + 1)
    out[i] = Math.max(0, o[i] - (pre[b] - pre[a]) / (b - a))
    sum += out[i] * out[i]
  }
  const sd = Math.sqrt(sum / Math.max(1, o.length))
  if (sd > 0) for (let i = 0; i < out.length; i++) out[i] /= sd
  return out
}

/** The beat period in hops, from the autocorrelation of the onsets weighted towards 120 BPM. */
function period(o: Float64Array, perSecond: number): number {
  const minLag = Math.floor(perSecond * 60 / MAX_BPM)
  const maxLag = Math.ceil(perSecond * 60 / MIN_BPM)
  let best = 0
  let bestLag = Math.round(perSecond * 0.5)
  const ac = (lag: number) => { let s = 0; for (let i = lag; i < o.length; i++) s += o[i] * o[i - lag]; return s / (o.length - lag) }
  const vals = new Map<number, number>()
  for (let lag = minLag; lag <= Math.min(maxLag, o.length - 1); lag++) {
    const bpm = perSecond * 60 / lag
    const w = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2)
    const v = ac(lag)
    vals.set(lag, v)
    if (v * w > best) { best = v * w; bestLag = lag }
  }
  // A fraction of a hop more exact, from the peak's neighbours.
  const a = vals.get(bestLag - 1)
  const b = vals.get(bestLag)!
  const c = vals.get(bestLag + 1)
  if (a !== undefined && c !== undefined && a - 2 * b + c < 0) return bestLag + 0.5 * (a - c) / (a - 2 * b + c)
  return bestLag
}

/**
 * The beats of a piece of mono music at `rate` samples a second: seconds from its start, and the tempo.
 * Silence, or sound with no beat to speak of, gives no beats.
 */
export function listenForBeats(samples: Float32Array, rate: number): { bpm?: number; beats: number[] } {
  const perSecond = rate / HOP
  if (samples.length < rate * 2) return { beats: [] }
  let energy = 0
  for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i]
  if (Math.sqrt(energy / samples.length) < 1e-4) return { beats: [] }

  const strength = onsetStrength(samples, rate)
  const o = normalise(strength.all, perSecond)
  const P = period(o, perSecond)
  const n = o.length
  const score = new Float64Array(n)
  const back = new Int32Array(n).fill(-1)
  const lo = Math.round(P / 2)
  const hi = Math.round(P * 2)
  for (let t = 0; t < n; t++) {
    let best = -Infinity
    let from = -1
    for (let prev = t - hi; prev <= t - lo; prev++) {
      if (prev < 0) continue
      const v = score[prev] - TIGHTNESS * Math.log((t - prev) / P) ** 2
      if (v > best) { best = v; from = prev }
    }
    score[t] = o[t] + (from >= 0 ? Math.max(0, best) : 0)
    back[t] = from >= 0 && best > 0 ? from : -1
  }
  // The best place to end, within the last beat.
  let end = n - 1
  for (let t = Math.max(0, n - Math.ceil(P)); t < n; t++) if (score[t] > score[end]) end = t
  const hops: number[] = []
  for (let t = end; t >= 0; t = back[t]) { hops.push(t); if (back[t] < 0) break }
  hops.reverse()
  if (hops.length < 4) return { beats: [] }
  // Hi-hats between the beats can pull the beats half a beat out: the kick drum says where they belong.
  const lowO = normalise(strength.low, perSecond)
  let on = 0
  let off = 0
  for (let i = 0; i < hops.length - 1; i++) { on += near(lowO, hops[i]); off += near(lowO, Math.round((hops[i] + hops[i + 1]) / 2)) }
  const half = Math.round((hops[1] - hops[0]) / 2)
  const placed = off > on * 1.5 ? [...(hops[0] - half >= 0 ? [hops[0] - half] : []), ...hops.slice(0, -1).map((h, i) => Math.round((h + hops[i + 1]) / 2))] : hops
  // The flux of a sound is largest once it reaches the middle of the frame.
  const beats = placed.map(h => Math.round(((h * HOP + FRAME / 2) / rate) * 1000) / 1000)
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).sort((x, y) => x - y)
  const bpm = Math.round(600 / gaps[Math.floor(gaps.length / 2)]) / 10
  return { bpm, beats }
}
