import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { barsFor, renderBeat, renderEffect, SOUND_EFFECTS, STYLES, styleSpec, wavBytes, type SoundEffectId, type StyleId } from '@/lib/audio/synth'
import { codexEnv } from '../codex/rpc'
import { ff, probe } from '../films/ff'
import { LOUDNESS, measure } from '../films/render'

/**
 * The material side of motion design: footage and pictures made ready for the kit, the sound (voice, music ducked
 * under it, effects on the cuts) and the checks on the finished file.
 */

const runFile = promisify(execFile)
export const RATE = 48_000

export type Spec = { width: number; height: number; fps: number; seconds: number }
export type Asset = { name: string; kind: 'video' | 'image'; file: string; w: number; h: number; frames?: number; seconds?: number; thumb: string; source: string }
export type Line = { text: string; start: number; file?: string; seconds?: number }
export type Cue = { t: number; what: string; sound?: string }

/** The longest clip the kit gets: a design piece uses seconds of a clip, never minutes. */
const MAX_CLIP_SECONDS = 60

/**
 * Footage and pictures, ready for Blender: clips at the piece's frame rate (Blender plays a clip one frame per frame),
 * big enough to fill the frame, as MJPEG so any frame can be read at once; pictures upright as PNG. A small JPEG of
 * each is kept for the writer to look at.
 */
export async function prepareAssets(files: { file: string; name: string }[], dir: string, spec: Spec, signal?: AbortSignal): Promise<Asset[]> {
  await fs.mkdir(dir, { recursive: true })
  // Room to trim into a clip, but never minutes of MJPEG on disk for a few seconds on screen.
  const clipSeconds = Math.min(MAX_CLIP_SECONDS, Math.ceil(spec.seconds * 2 + 4))
  const out: Asset[] = []
  for (const { file, name } of files) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(name)) throw new Error(`Asset names are short lowercase words, got ${name}.`)
    const info = await probe(file).catch(() => null)
    const isVideo = !!info?.video && info.seconds > 0.2 && !/\.(png|jpe?g|webp|gif)$/i.test(file)
    const thumb = path.join(dir, `${name}.thumb.jpg`)
    if (isVideo) {
      const target = path.join(dir, `${name}.mov`)
      // Just big enough to cover the frame (no bars later), even sizes; no longer than the piece can use.
      const vf = `fps=${spec.fps},scale=w='trunc(max(${spec.width},${spec.height}*a)/2)*2':h='trunc(max(${spec.height},${spec.width}/a)/2)*2':flags=lanczos,setsar=1`
      await ff(['-loglevel', 'error', '-i', file, '-t', String(clipSeconds), '-vf', vf, '-an', '-c:v', 'mjpeg', '-q:v', '3', target], { signal, timeoutMs: 10 * 60_000 })
      const p = await probe(target)
      const seconds = Math.min(p.seconds, clipSeconds)
      await ff(['-loglevel', 'error', '-ss', String(Math.min(seconds / 2, 2)), '-i', target, '-frames:v', '1', '-vf', 'scale=512:-2', thumb], { signal, timeoutMs: 60_000 })
      out.push({ name, kind: 'video', file: target, w: p.width ?? spec.width, h: p.height ?? spec.height, frames: Math.max(1, Math.floor(seconds * spec.fps)), seconds: Math.round(seconds * 100) / 100, thumb, source: file })
    } else {
      const target = path.join(dir, `${name}.png`)
      const img = sharp(file, { failOn: 'none' }).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      const meta = await img.png().toFile(target).catch(() => { throw new Error(`${path.basename(file)} isn’t a picture or a clip the studio can read.`) })
      await sharp(target).flatten({ background: '#808080' }).resize({ width: 512, height: 512, fit: 'inside' }).jpeg({ quality: 80 }).toFile(thumb)
      out.push({ name, kind: 'image', file: target, w: meta.width, h: meta.height, thumb, source: file })
    }
  }
  return out
}

/** What the writer is told about the footage and pictures it can use. */
export function describeAssets(assets: Asset[]): string {
  if (!assets.length) return 'No footage or pictures were given: draw everything with the kit.'
  return assets.map(a => a.kind === 'video'
    ? `- ${a.name}: a clip, ${a.w}x${a.h}, ${a.seconds} s long (its picture is attached)`
    : `- ${a.name}: a picture, ${a.w}x${a.h}${a.name === 'logo' ? ', the brand’s logo or icon: show it exactly, never redraw it' : ''} (attached)`).join('\n')
}

// ---------- Sound ----------

const MUSIC: StyleId[] = STYLES.map(s => s.id)
export const isMusic = (v: unknown): v is StyleId => typeof v === 'string' && (MUSIC as string[]).includes(v)
export const isEffect = (v: unknown): v is SoundEffectId => SOUND_EFFECTS.some(x => x.id === v)

/** The sound each kit moment gets when the script didn't put one near it. */
const DEFAULT_SOUND: Record<string, SoundEffectId> = { check: 'pop', flip: 'whoosh', reveal: 'whoosh' }

/** Explicit sounds plus a default on every check, flip and reveal that has none within a quarter second. */
export function soundCues(cues: Cue[], seconds: number): { t: number; sound: SoundEffectId }[] {
  const explicit = cues.filter(c => c.what === 'sound' && isEffect(c.sound)).map(c => ({ t: c.t, sound: c.sound as SoundEffectId }))
  const auto = cues.filter(c => DEFAULT_SOUND[c.what] && !explicit.some(e => Math.abs(e.t - c.t) < 0.25)).map(c => ({ t: c.t, sound: DEFAULT_SOUND[c.what] }))
  // The same sound twice within a tenth of a second is one sound.
  const all = [...explicit, ...auto].filter(c => c.t >= 0 && c.t < seconds).sort((a, b) => a.t - b.t)
  return all.filter((c, i) => !all.slice(0, i).some(p => p.sound === c.sound && c.t - p.t < 0.1)).slice(0, 40)
}

/**
 * Fits the spoken lines into their places: a line that runs into the next is sped up a little (at most 1.2 times),
 * and if it still doesn't fit, the lines after it move later. Returns the lines with their real starts and lengths,
 * and the tempo each needs.
 */
export function fitLines(lines: { start: number; seconds: number }[], total: number, gap = 0.15): { start: number; seconds: number; tempo: number }[] {
  const out: { start: number; seconds: number; tempo: number }[] = []
  let free = 0
  for (let i = 0; i < lines.length; i++) {
    const start = Math.max(lines[i].start, free)
    const next = i + 1 < lines.length ? lines[i + 1].start : total - 0.3
    const room = Math.max(0.3, next - gap - start)
    const tempo = lines[i].seconds > room ? Math.min(1.2, lines[i].seconds / room) : 1
    const seconds = lines[i].seconds / tempo
    out.push({ start: Math.round(start * 1000) / 1000, seconds, tempo })
    free = start + seconds + gap
  }
  return out
}

const writeWav = (file: string, r: { left: Float32Array; right: Float32Array; sampleRate: number }) => fs.writeFile(file, wavBytes(r))

/**
 * The finished sound: voice lines where they belong, music under them (ducked about 12 dB while someone speaks, faded
 * out at the end), effects on their cues, levelled to the studio's loudness and exactly `seconds` long.
 */
export async function mixSound(o: { dir: string; seconds: number; lines: { file: string; start: number; tempo: number }[]; music: StyleId | 'none'; seed: number; cues: { t: number; sound: SoundEffectId }[]; signal?: AbortSignal }): Promise<string> {
  const { dir, seconds, signal } = o
  await fs.mkdir(dir, { recursive: true })
  const inputs: string[] = []
  const graph: string[] = []
  const add = (file: string) => { inputs.push('-i', file); return inputs.length / 2 - 1 }
  const voiceLabels: string[] = []
  for (const [i, l] of o.lines.entries()) {
    const n = add(l.file)
    const tempo = l.tempo > 1.001 ? `atempo=${l.tempo.toFixed(4)},` : ''
    graph.push(`[${n}:a]${tempo}aresample=${RATE},adelay=${Math.round(l.start * 1000)}:all=1[v${i}]`)
    voiceLabels.push(`[v${i}]`)
  }
  const fxLabels: string[] = []
  const made = new Map<string, string>()
  for (const [i, c] of o.cues.entries()) {
    let file = made.get(c.sound)
    if (!file) {
      file = path.join(dir, `fx-${c.sound}.wav`)
      await writeWav(file, renderEffect(c.sound, RATE))
      made.set(c.sound, file)
    }
    const n = add(file)
    graph.push(`[${n}:a]adelay=${Math.round(c.t * 1000)}:all=1,volume=0.7[f${i}]`)
    fxLabels.push(`[f${i}]`)
  }
  let musicLabel = ''
  if (o.music !== 'none') {
    const spec = styleSpec(o.music, o.seed)
    const file = path.join(dir, 'music.wav')
    await writeWav(file, renderBeat(spec, barsFor(spec.bpm, seconds + 1), RATE))
    const n = add(file)
    const fade = Math.min(1.5, seconds * 0.12)
    graph.push(`[${n}:a]atrim=0:${seconds.toFixed(3)},afade=t=out:st=${(seconds - fade).toFixed(3)}:d=${fade.toFixed(3)},volume=0.55[m]`)
    musicLabel = '[m]'
  }
  const parts: string[] = []
  if (voiceLabels.length) {
    graph.push(`${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:duration=longest:normalize=0[voice]`)
    if (musicLabel) {
      graph.push('[voice]asplit=2[vo][key]')
      graph.push(`${musicLabel}[key]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=400:makeup=1[bed]`)
      parts.push('[vo]', '[bed]')
    } else parts.push('[voice]')
  } else if (musicLabel) parts.push(musicLabel)
  if (fxLabels.length) {
    graph.push(`${fxLabels.join('')}amix=inputs=${fxLabels.length}:duration=longest:normalize=0[fx]`)
    parts.push('[fx]')
  }
  const raw = path.join(dir, 'mix-raw.wav')
  if (!parts.length) {
    await ff(['-loglevel', 'error', '-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`, '-t', seconds.toFixed(3), '-c:a', 'pcm_s16le', raw], { signal })
    return raw
  }
  graph.push(`${parts.join('')}amix=inputs=${parts.length}:duration=longest:normalize=0,apad,atrim=0:${seconds.toFixed(3)},aresample=${RATE}[out]`)
  await ff(['-loglevel', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[out]', '-ac', '2', '-c:a', 'pcm_f32le', raw], { signal, timeoutMs: 10 * 60_000 })
  // Level to the studio's loudness, with a true-peak limit.
  const m = await measure(raw, signal)
  // Voice, music or effects went in, so a silent mix means a step failed: say so rather than deliver silence.
  if (!(Number.isFinite(m.I) && m.I > -70)) throw new Error(`The mixed sound came out silent (${m.I} LUFS).`)
  const gain = Math.max(-20, Math.min(20, LOUDNESS.I - m.I))
  const out = path.join(dir, 'mix.wav')
  await ff(['-loglevel', 'error', '-i', raw, '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=${Math.pow(10, LOUDNESS.TP / 20).toFixed(4)}:level=0:attack=2:release=60`, '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', out], { signal, timeoutMs: 5 * 60_000 })
  return out
}

// ---------- Encoding and checks ----------

/** Numbered PNG frames plus the sound into one MP4: H.264 High, yuv420p, AAC, fast start, exactly `frames` frames. */
export async function encode(o: { framesDir: string; sound: string; spec: Spec; out: string; signal?: AbortSignal }) {
  const { spec } = o
  const frames = Math.round(spec.seconds * spec.fps)
  // Every frame a plain file inside the render folder: Blender ran sandboxed, this ffmpeg doesn't, so a link left in
  // the folder must never lead it to a file elsewhere.
  const root = await fs.realpath(o.framesDir)
  for (let i = 0; i < frames; i++) {
    const f = path.join(root, `frame_${String(i).padStart(4, '0')}.png`)
    const st = await fs.lstat(f).catch(() => null)
    if (!st?.isFile()) throw new Error(`Frame ${i} of the render is missing or isn’t a plain file.`)
  }
  await ff(['-loglevel', 'error', '-framerate', String(spec.fps), '-start_number', '0', '-i', path.join(root, 'frame_%04d.png'), '-i', o.sound,
    '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    '-r', String(spec.fps), '-c:a', 'aac', '-b:a', '256k', '-ar', String(RATE), '-t', spec.seconds.toFixed(3), '-movflags', '+faststart', o.out],
  { signal: o.signal, timeoutMs: 30 * 60_000 })
}

export type VideoCheck = { name: string; ok: boolean; detail: string }

/**
 * Decodes the finished file the way a delivered ad is checked: picture and sound both the planned length, every
 * frame there and evenly spaced at the planned rate, the planned size.
 */
export async function checkVideo(file: string, spec: Spec): Promise<VideoCheck[]> {
  const { stdout } = await runFile('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,width,height,r_frame_rate,nb_read_frames,duration:format=duration', '-of', 'json', file], { env: codexEnv(), timeout: 5 * 60_000 })
  type S = { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; nb_read_frames?: string; duration?: string }
  const j = JSON.parse(stdout) as { streams?: S[] }
  const v = j.streams?.find(s => s.codec_type === 'video')
  const a = j.streams?.find(s => s.codec_type === 'audio')
  const want = Math.round(spec.seconds * spec.fps)
  const [num, den] = (v?.r_frame_rate ?? '0/1').split('/').map(Number)
  const rate = den ? num / den : 0
  const vs = Number(v?.duration), as = Number(a?.duration)
  const { stdout: ts } = await runFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { env: codexEnv(), timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024 })
  // Blank lines are skipped before converting: Number('') is 0, which would add a frame at 0 s that isn't there.
  const times = ts.split('\n').map(s => s.trim()).filter(Boolean).map(Number).filter(Number.isFinite).sort((x, y) => x - y)
  const step = 1 / spec.fps
  const uneven = times.slice(1).filter((t, i) => Math.abs(t - times[i] - step) > step * 0.25).length
  return [
    { name: 'Size', ok: v?.width === spec.width && v?.height === spec.height, detail: `${v?.width}×${v?.height}` },
    { name: 'Frame rate', ok: Math.abs(rate - spec.fps) < 0.01, detail: `${rate.toFixed(3)} fps` },
    { name: 'Every frame', ok: Number(v?.nb_read_frames) === want, detail: `${v?.nb_read_frames} of ${want} frames` },
    { name: 'Evenly spaced', ok: times.length > 1 && uneven === 0, detail: uneven ? `${uneven} uneven gaps` : 'Yes' },
    { name: 'Picture length', ok: Math.abs(vs - spec.seconds) < 1.5 / spec.fps, detail: `${vs.toFixed(3)} s` },
    { name: 'Sound length', ok: !!a && Math.abs(as - spec.seconds) < 0.05, detail: a ? `${as.toFixed(3)} s` : 'No sound' },
  ]
}
