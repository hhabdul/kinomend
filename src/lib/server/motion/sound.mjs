// Event-driven sound for a shot: every sound is placed on a picture event (frame), never on a guess.
// Samples are Kenney CC0 SFX (assets/sfx); whoosh, sub, breath and room tone are synthesised here (seeded, deterministic).
// The mix is written as 48 kHz stereo and loudness-normalised to -14 LUFS integrated, -1 dBTP (two-pass loudnorm).
import { execFileSync, spawnSync } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SR = 48000

function decode(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 26 })
  if (r.error) throw new Error(`ffmpeg couldn’t be started to read the sound ${path.basename(file)}: ${r.error.message}`)
  if (r.status !== 0 || !r.stdout?.length) throw new Error(`Couldn’t read the sound ${path.basename(file)}.`)
  const out = r.stdout
  return new Float32Array(out.buffer, out.byteOffset, out.length / 4)
}
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1 }
const db = v => Math.pow(10, v / 20)
/** loudnorm prints its JSON block in the middle of ffmpeg's stderr; take the block that has input_i. */
function loudJson(r) {
  if (r.error) throw new Error(`ffmpeg couldn’t be started to measure loudness: ${r.error.message}`)
  const stderr = r.stderr ?? ''
  const m = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/)
  if (!m) throw new Error('loudnorm did not report loudness:\n' + stderr.slice(-400))
  return JSON.parse(m[0])
}

/** Rising whoosh: noise through a resonant band-pass whose centre sweeps up, ending sharply at the hit. */
function whoosh(sec, seed = 7) {
  const n = Math.round(sec * SR), out = new Float32Array(n), r = rng(seed)
  let y1 = 0, y2 = 0
  for (let i = 0; i < n; i++) {
    const t = i / n, f = 300 + 2600 * t * t, q = 2.5
    const w = 2 * Math.PI * f / SR, a = Math.sin(w) / (2 * q), b0 = a, a0 = 1 + a, a1 = -2 * Math.cos(w), a2 = 1 - a
    const x = r(), y = (b0 * x - a1 * y1 - a2 * y2) / a0 // simplified band-pass (b1=0, b2=-b0 folded into noise)
    y2 = y1; y1 = y
    const env = Math.pow(t, 1.6) * (t > 0.96 ? (1 - t) / 0.04 : 1)
    out[i] = y * env * 0.9
  }
  return out
}
/** Sub thump: a falling sine (60 -> 38 Hz) with a fast attack and ~0.5 s decay. */
function sub(sec = 0.7) {
  const n = Math.round(sec * SR), out = new Float32Array(n)
  let ph = 0
  for (let i = 0; i < n; i++) { const t = i / SR, f = 38 + 22 * Math.exp(-t * 8); ph += 2 * Math.PI * f / SR; out[i] = Math.sin(ph) * Math.min(1, t * 400) * Math.exp(-t * 6) }
  return out
}
/** Breath: low-passed noise with a soft swell, for an exhale. */
function breath(sec = 0.6, seed = 3) {
  const n = Math.round(sec * SR), out = new Float32Array(n), r = rng(seed)
  let y = 0
  for (let i = 0; i < n; i++) { const t = i / n; y += (r() - y) * 0.08; out[i] = y * Math.sin(Math.PI * Math.pow(t, 0.6)) * 0.8 }
  return out
}
/** Room tone: very low wind bed so silence never reads as dead air. */
function room(sec, seed = 11) {
  const n = Math.round(sec * SR), out = new Float32Array(n), r = rng(seed)
  let y = 0, lfo = 0
  for (let i = 0; i < n; i++) { y += (r() - y) * 0.01; lfo = 0.7 + 0.3 * Math.sin(i / SR * 0.8); out[i] = y * lfo }
  return out
}

/**
 * @param events [{ frame, kind }] kinds: scuff, whoosh (frame = the hit; starts `lead` frames before), impact,
 *   chain, creak, exhale
 * @param frames total frames, fps frame rate, outWav path, sfxDir the folder of samples. Returns loudness stats.
 */
export function mixSound(events, frames, fps, outWav, sfxDir) {
  const SFX = sfxDir
  const n = Math.round(frames / fps * SR) + SR / 2
  const L = new Float32Array(n), R = new Float32Array(n)
  const put = (buf, atSec, gainDb, pan = 0) => {
    const g = db(gainDb), gl = g * Math.cos((pan + 1) * Math.PI / 4), gr = g * Math.sin((pan + 1) * Math.PI / 4)
    const at = Math.round(atSec * SR)
    for (let i = 0; i < buf.length && at + i < n; i++) if (at + i >= 0) { L[at + i] += buf[i] * gl; R[at + i] += buf[i] * gr }
  }
  const t = f => f / fps
  put(room(n / SR), 0, -30)
  for (const e of events) {
    if (e.kind === 'scuff') put(decode(path.join(SFX, 'footstep_concrete_002.ogg')), t(e.frame), -8, -0.3)
    if (e.kind === 'whoosh') { const lead = e.lead ?? 5; put(whoosh(lead / fps + 0.02), t(e.frame - lead), -6, 0.1) }
    if (e.kind === 'impact') {
      put(decode(path.join(SFX, 'impactPunch_heavy_002.ogg')), t(e.frame), 0, 0.15)
      put(decode(path.join(SFX, 'impactSoft_heavy_001.ogg')), t(e.frame), -4, 0.2)
      put(sub(), t(e.frame), -3)
    }
    if (e.kind === 'chain') put(decode(path.join(SFX, 'impactMetal_light_002.ogg')), t(e.frame), -16, 0.5)
    if (e.kind === 'creak') put(decode(path.join(SFX, 'impactMetal_light_003.ogg')), t(e.frame), -24, 0.5)
    if (e.kind === 'exhale') put(breath(), t(e.frame), -14, -0.1)
  }
  const raw = Buffer.alloc(n * 8)
  for (let i = 0; i < n; i++) { raw.writeFloatLE(L[i], i * 8); raw.writeFloatLE(R[i], i * 8 + 4) }
  const tmp = outWav + '.f32'
  writeFileSync(tmp, raw)
  const inArgs = ['-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', tmp]
  // A punchy mix is peak-limited before it is loud enough; tame the impact transient first (fast compressor
  // then a limiter), so loudnorm can reach -14 LUFS without breaking the -1 dBTP ceiling.
  const pre = 'acompressor=threshold=-20dB:ratio=4:attack=3:release=150:makeup=4,alimiter=limit=0.7:attack=1:release=60'
  const meas = spawnSync('ffmpeg', ['-hide_banner', ...inArgs, '-af', `${pre},loudnorm=I=-14:TP=-1:LRA=11:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' })
  const m = loudJson(meas)
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inArgs, '-af', `${pre},loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`, '-t', String(frames / fps), outWav])
  unlinkSync(tmp)
  const check = spawnSync('ffmpeg', ['-hide_banner', '-i', outWav, '-af', 'loudnorm=I=-14:TP=-1:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' })
  const c = loudJson(check)
  return { lufs: +c.input_i, truePeak: +c.input_tp }
}
