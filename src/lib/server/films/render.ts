import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FilmCheck, ShotMove } from '@/lib/films'
import { frameSize } from '../codex/motion'
import { ff, FPS, probe, RATE, SAMPLES_PER_FRAME } from './ff'

/**
 * Turns shots into film.
 *
 * Every shot is rendered on its own into two files of exactly the same length: a video-only H.264
 * piece (identical settings for every piece) and a PCM WAV cut to the sample (1600 samples per
 * frame). Pieces are then joined without re-encoding, and sound is joined as raw PCM, so a three
 * hour film stays in sync to the frame: no AAC priming gaps, no rounding that adds up.
 */

export type Size = { W: number; H: number }
export const filmSize = (aspect: string): Size => { const [W, H] = frameSize(aspect, '1080p'); return { W, H } }

/** How many frames a shot gets: its words plus breathing room, or its planned length when silent. */
export function framesFor(o: { voiceSeconds?: number; planned: number; lead: number; tail: number; min?: number }) {
  const s = o.voiceSeconds ? o.lead + o.voiceSeconds + o.tail : o.planned
  return Math.max(Math.round((o.min ?? 1.5) * FPS), Math.ceil(s * FPS))
}

// x264 settings shared by every piece, to YouTube's upload spec: High profile, 2 B-frames, closed GOP
// of half the frame rate, BT.709. Identical settings on every piece is what lets them be joined by copying.
const X264 = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p',
  '-r', String(FPS), '-g', String(FPS / 2), '-keyint_min', String(FPS / 2), '-sc_threshold', '0', '-bf', '2', '-flags', '+cgop',
  '-x264-params', 'open-gop=0:aq-mode=3',
  '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
  '-video_track_timescale', String(FPS * 1000), '-an', '-movflags', '+faststart']
// ffmpeg 8 only writes the colour tags when the frames carry them too.
const TAGS = 'format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709'

export type PieceIn = {
  frames: number
  size: Size
  /** A still to move over, or a video clip to fit. */
  still?: string
  move?: ShotMove
  clip?: string
  /** Full ease in and out (a scene's first or last shot); otherwise the move is still travelling at the cut. */
  settle?: boolean
  /** Seconds of black to fade from at the start, and to at the end (scene changes, film start and end). */
  fadeIn?: number
  fadeOut?: number
}

type Path = { z0: number; z1: number; c0: [number, number]; c1: [number, number] }

/**
 * Where the camera starts and ends over a still, as zoom and the frame's centre (0-1). The total move
 * scales with the shot's length (about 2% a second, 5-15% in all), so short shots don't lurch and long
 * ones don't crawl; pans travel at most about 3% of the frame a second.
 */
function cameraPath(move: ShotMove, secs: number): Path {
  const k = Math.max(0.05, Math.min(0.15, 0.02 * secs))
  const z = 1 + k
  const room = (1 - 1 / z) / 2 * 0.95
  const c: [number, number] = [0.5, 0.5]
  switch (move) {
    case 'push_in': return { z0: 1, z1: z, c0: c, c1: [0.5, 0.46] }
    case 'pull_out': return { z0: z, z1: 1, c0: [0.5, 0.46], c1: c }
    case 'pan_left': return { z0: z, z1: z, c0: [0.5 + room, 0.5], c1: [0.5 - room, 0.5] }
    case 'pan_right': return { z0: z, z1: z, c0: [0.5 - room, 0.5], c1: [0.5 + room, 0.5] }
    case 'tilt_up': return { z0: z, z1: z, c0: [0.5, 0.5 + room], c1: [0.5, 0.5 - room] }
    case 'tilt_down': return { z0: z, z1: z, c0: [0.5, 0.5 - room], c1: [0.5, 0.5 + room] }
    case 'static': return { z0: 1, z1: 1 + k / 4, c0: c, c1: c }
    default: return { z0: 1 + k / 3, z1: z, c0: [0.5 - room / 2, 0.5 + room / 3], c1: [0.5 + room / 2, 0.5 - room / 3] }
  }
}

/**
 * A camera move as a `perspective` filter: sub-pixel sampling, so the picture glides instead of
 * stepping a whole pixel at a time the way zoompan does (much smoother). Zoom is
 * logarithmic for a constant felt speed; the easing is soft-linear so cuts land mid-move like a real
 * operator's, with a full ease only where a scene starts or ends.
 */
function kenBurns(path: Path, frames: number, settle: boolean) {
  const ease = settle ? 1 : 0.3
  const p = `(in/${Math.max(1, frames - 1)})`
  const e = `(${1 - ease}*${p}+${ease}*${p}*${p}*(3-2*${p}))`
  // Never below 1×: rounding at the end of a pull-back would otherwise ask for pixels past the picture's edge.
  const Z = `max(1,${path.z0}*exp(log(${path.z1 / path.z0})*${e}))`
  const cx = `(${path.c0[0]}+(${(path.c1[0] - path.c0[0]).toFixed(6)})*${e})`
  const cy = `(${path.c0[1]}+(${(path.c1[1] - path.c0[1]).toFixed(6)})*${e})`
  const X = `clip(${cx}*W-W/${Z}/2,0,W-W/${Z})`, Y = `clip(${cy}*H-H/${Z}/2,0,H-H/${Z})`
  const R = `(${X}+W/${Z})`, B = `(${Y}+H/${Z})`
  return `perspective=interpolation=linear:sense=source:eval=frame:x0='${X}':y0='${Y}':x1='${R}':y1='${Y}':x2='${X}':y2='${B}':x3='${R}':y3='${B}'`
}

/** Renders one picture piece: exactly `frames` frames at 30 fps, video only. */
export async function renderPicture(p: PieceIn, out: string, signal?: AbortSignal) {
  const { W, H } = p.size
  const secs = p.frames / FPS
  const fades = [
    p.fadeIn ? `fade=t=in:st=0:d=${p.fadeIn.toFixed(3)}` : '',
    p.fadeOut ? `fade=t=out:st=${Math.max(0, secs - p.fadeOut).toFixed(3)}:d=${p.fadeOut.toFixed(3)}` : '',
  ].filter(Boolean)
  let input: string[]
  let chain: string
  let source: string | undefined
  if (p.clip) {
    const len = (await probe(p.clip)).seconds || secs
    // A clip a little short is slowed (up to 25%), then its last frame held; a long one is trimmed.
    const slow = len < secs ? Math.min(1.25, secs / len) : 1
    input = ['-i', p.clip]
    chain = [
      slow > 1.001 ? `setpts=${slow.toFixed(4)}*PTS` : '',
      `fps=${FPS}`,
      `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${W}:${H}`, 'setsar=1',
      `tpad=stop_mode=clone:stop_duration=${(secs + 1).toFixed(3)}`,
      `trim=end_frame=${p.frames}`, 'setpts=PTS-STARTPTS',
    ].filter(Boolean).join(',')
  } else if (p.still) {
    // The still is fitted once to a frame 4/3 of the output (2560 wide for 1080p): enough pixels for
    // a 15% move without upscaling the move itself, small enough to render near real time.
    source = `${out}.src.png`
    const sw = Math.round(W * 4 / 3 / 2) * 2, sh = Math.round(H * 4 / 3 / 2) * 2
    await ff(['-loglevel', 'error', '-i', p.still, '-vf', `scale=${sw}:${sh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${sw}:${sh},setsar=1`, '-frames:v', '1', source], { signal, timeoutMs: 2 * 60_000 })
    input = ['-loop', '1', '-framerate', String(FPS), '-i', source]
    chain = ['format=gbrp', kenBurns(cameraPath(p.move ?? 'drift', secs), p.frames, !!p.settle), `scale=${W}:${H}:flags=lanczos`, 'setsar=1'].join(',')
  } else {
    input = ['-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS}`]
    chain = 'setsar=1'
  }
  const vf = [chain, ...fades, TAGS].join(',')
  try {
    await ff(['-loglevel', 'error', ...input, '-filter:v', vf, '-frames:v', String(p.frames), ...X264, out], { signal, timeoutMs: 30 * 60_000 })
  } finally {
    if (source) await fs.rm(source, { force: true })
  }
}

/** Renders one sound piece: the voice after `lead` seconds of quiet, padded to exactly `frames` frames. */
export async function renderSound(o: { frames: number; voice?: string; lead: number }, out: string, signal?: AbortSignal) {
  const samples = o.frames * SAMPLES_PER_FRAME
  const input = o.voice ? ['-i', o.voice] : ['-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=stereo`]
  const delay = Math.round(o.lead * 1000)
  const af = [o.voice && delay ? `adelay=delays=${delay}:all=1` : '', 'apad', `atrim=end_sample=${samples}`, 'asetpts=N/SR/TB'].filter(Boolean).join(',')
  await ff(['-loglevel', 'error', ...input, '-af', af, '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', out], { signal, timeoutMs: 5 * 60_000 })
}

// ---------- Assembly ----------

export type Mix = {
  /** Music under the film, looped to length. */
  music?: string
  /** Whether the film has a narrator (music ducks under the voice). */
  narrated: boolean
}

/**
 * Music at least `seconds` long: the track as it is when it's long enough, else copies of it joined
 * with 4-second crossfades (no audible seam where it repeats).
 */
export async function loopMusic(file: string, seconds: number, out: string, signal?: AbortSignal): Promise<string> {
  const len = (await probe(file)).seconds
  if (!len || len >= seconds) return file
  const fade = Math.min(4, len / 4)
  const copies = Math.min(60, Math.ceil((seconds - len) / (len - fade)) + 1)
  const inputs = Array.from({ length: copies }, () => ['-i', file]).flat()
  const steps: string[] = []
  let last = '0:a'
  for (let i = 1; i < copies; i++) {
    steps.push(`[${last}][${i}:a]acrossfade=d=${fade.toFixed(2)}:c1=tri:c2=tri[x${i}]`)
    last = `x${i}`
  }
  await ff(['-loglevel', 'error', ...inputs, '-filter_complex', steps.join(';'), '-map', `[${last}]`, '-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_s16le', '-rf64', 'auto', out], { signal, timeoutMs: 30 * 60_000 })
  return out
}

/** Loudness the finished film is set to: the level YouTube and TikTok play at, with true-peak headroom for AAC. */
export const LOUDNESS = { I: -14, TP: -1.5 }
/** Narration is levelled to this before mixing, and music sits here in the gaps (so it ducks about 19 dB under speech). */
export const VOICE_LUFS = -16
const BED_LUFS = -22, MUSIC_ONLY_LUFS = -16

const listLine = (f: string) => `file '${f.replace(/'/g, `'\\''`)}'`

/** Integrated loudness and true peak of a file (EBU R128). */
export async function measure(file: string, signal?: AbortSignal): Promise<{ I: number; TP: number }> {
  const log = await ff(['-loglevel', 'info', '-nostats', '-i', file, '-map', '0:a', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { signal, timeoutMs: 60 * 60_000 })
  const sum = log.slice(log.lastIndexOf('Summary:'))
  return { I: Number(sum.match(/I:\s*(-?[\d.]+)\s*LUFS/)?.[1]), TP: Number(sum.match(/Peak:\s*(-?[\d.]+)\s*dBFS/)?.[1]) }
}

/**
 * Joins the pieces into the finished film: pictures by copying, sound as one continuous PCM track,
 * music ducked under the voice, loudness set and true-peak limited, AAC 384k encoded once, soft
 * subtitles when there are any, no edit list, fast start.
 */
export async function assemble(o: { pictures: string[]; sounds: string[]; dir: string; out: string; mix: Mix; subtitles?: string; title: string; signal?: AbortSignal; onStep?: (s: string) => void }) {
  const { dir, signal } = o
  await fs.mkdir(dir, { recursive: true })
  const vList = path.join(dir, 'pictures.txt'), aList = path.join(dir, 'sounds.txt')
  await fs.writeFile(vList, o.pictures.map(listLine).join('\n') + '\n')
  await fs.writeFile(aList, o.sounds.map(listLine).join('\n') + '\n')
  const video = path.join(dir, 'video.mp4'), voice = path.join(dir, 'voice.wav'), mixed = path.join(dir, 'mix.wav'), level = path.join(dir, 'level.wav')

  o.onStep?.('Joining the shots')
  await ff(['-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', vList, '-c', 'copy', '-movflags', '+faststart', video], { signal, timeoutMs: 60 * 60_000 })
  await ff(['-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', aList, '-c', 'copy', '-rf64', 'auto', voice], { signal, timeoutMs: 30 * 60_000 })
  const total = (await probe(video)).seconds

  o.onStep?.('Mixing the sound')
  const pcm = ['-ar', String(RATE), '-ac', '2', '-c:a', 'pcm_f32le', '-rf64', 'auto']
  if (o.mix.music) {
    const m = await measure(o.mix.music, signal)
    const gain = (Number.isFinite(m.I) ? (o.mix.narrated ? BED_LUFS : MUSIC_ONLY_LUFS) - m.I : -8).toFixed(2)
    const fadeOut = Math.min(4, total / 4)
    const music = `[1:a]aformat=sample_fmts=fltp:sample_rates=${RATE}:channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=N/SR/TB,afade=t=in:d=2,afade=t=out:st=${(total - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}:curve=qsin,volume=${gain}dB`
    const graph = o.mix.narrated
      // The key is the voice 120 ms early, so the music is already down when a word starts; a 900 ms
      // release holds it down through sentence gaps and lets it swell in real pauses.
      ? `${music}[bed];[0:a]aformat=sample_fmts=fltp:sample_rates=${RATE}:channel_layouts=stereo,asplit[v][k0];[k0]atrim=start=0.12,asetpts=PTS-STARTPTS,apad[key];` +
        `[bed][key]sidechaincompress=threshold=0.1:ratio=4:attack=15:release=900:knee=4:detection=rms:link=maximum[duck];[v][duck]amix=inputs=2:duration=first:normalize=0[out]`
      : `${music}[bed];[0:a][bed]amix=inputs=2:duration=first:normalize=0[out]`
    await ff(['-loglevel', 'error', '-i', voice, '-stream_loop', '-1', '-i', o.mix.music, '-filter_complex', graph, '-map', '[out]', ...pcm, mixed], { signal, timeoutMs: 60 * 60_000 })
  } else if (o.mix.narrated) {
    // Without music, a whisper of room tone (about -66 dBFS) instead of dead digital silence between lines.
    const graph = `[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo[v];anoisesrc=color=brown:amplitude=0.0005:r=${RATE},aformat=channel_layouts=stereo[n];[v][n]amix=inputs=2:duration=first:normalize=0[out]`
    await ff(['-loglevel', 'error', '-i', voice, '-filter_complex', graph, '-map', '[out]', ...pcm, mixed], { signal, timeoutMs: 60 * 60_000 })
  } else {
    await fs.rename(voice, mixed)
  }

  o.onStep?.('Setting the loudness')
  if (!o.mix.music && !o.mix.narrated) await fs.copyFile(mixed, level)
  else await normalize(mixed, level, signal)

  o.onStep?.('Writing the film')
  const args = ['-loglevel', 'error', '-i', video, '-i', level]
  if (o.subtitles) args.push('-i', o.subtitles)
  args.push('-map', '0:v', '-map', '1:a')
  if (o.subtitles) args.push('-map', '2:s', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng')
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '384k', '-ar', String(RATE), '-metadata', `title=${o.title}`, '-use_editlist', '0', '-movflags', '+faststart+negative_cts_offsets', o.out)
  await ff(args, { signal, timeoutMs: 60 * 60_000 })
  await Promise.all([video, voice, mixed, level, vList, aList].map(f => fs.rm(f, { force: true })))
  return total
}

/**
 * Sets loudness the way a mastering engineer would: measure, apply one fixed gain, then a true-peak
 * limiter at 4× oversampling. (loudnorm's second pass silently switches to dynamic mode whenever the
 * gain would clip, flattening the film's dynamics, so it isn't used.)
 */
async function normalize(input: string, out: string, signal?: AbortSignal) {
  const m = await measure(input, signal)
  const gain = Number.isFinite(m.I) && m.I > -70 ? LOUDNESS.I - m.I : 0
  const af = `volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=${LOUDNESS.TP - 0.5}dB:level=0:attack=1:release=60:latency=1,aresample=${RATE}`
  await ff(['-loglevel', 'error', '-i', input, '-af', af, '-ar', String(RATE), '-c:a', 'pcm_s24le', '-rf64', 'auto', out], { signal, timeoutMs: 60 * 60_000 })
}

// ---------- Subtitles ----------

export type Cue = { start: number; end: number; text: string }

/** Splits each line into readable cues (at most two lines of 42 characters, 1 to 7 seconds each). */
export function cues(lines: { start: number; seconds: number; text: string }[]): Cue[] {
  const out: Cue[] = []
  for (const l of lines) {
    const words = l.text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
    if (!words.length || l.seconds <= 0) continue
    const chunks: string[][] = [[]]
    for (const w of words) {
      const cur = chunks[chunks.length - 1]
      if ([...cur, w].join(' ').length > 84 || (cur.length && /[.!?]$/.test(cur[cur.length - 1]) && cur.join(' ').length > 30)) chunks.push([w])
      else cur.push(w)
    }
    const total = words.join(' ').length
    let t = l.start
    for (const c of chunks) {
      const text = c.join(' ')
      const d = l.seconds * text.length / total
      out.push({ start: t, end: t + d, text: wrap(text) })
      t += d
    }
  }
  return out
}

function wrap(s: string) {
  if (s.length <= 42) return s
  const mid = s.length / 2
  let best = -1
  for (let i = 0; i < s.length; i++) if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i
  return best < 0 ? s : `${s.slice(0, best)}\n${s.slice(best + 1)}`
}

const stamp = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000))
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

export const srt = (c: Cue[]) => c.map((x, i) => `${i + 1}\n${stamp(x.start)} --> ${stamp(x.end)}\n${x.text}\n`).join('\n')

// ---------- Checks ----------

/**
 * Looks at the finished film the way an editor would before handing it over: right length, sound and
 * picture the same length, no long black or frozen stretches, no long silences in a narrated film,
 * loudness on target.
 */
export async function inspect(file: string, o: { expected: number; narrated: boolean; signal?: AbortSignal }): Promise<FilmCheck[]> {
  const checks: FilmCheck[] = []
  const info = await probe(file)
  const off = Math.abs(info.seconds - o.expected)
  checks.push({ name: 'Length', ok: off < 0.25, detail: `${fmt(info.seconds)} (planned ${fmt(o.expected)})` })
  checks.push({ name: 'Picture and sound', ok: info.video && info.audio, detail: info.video && info.audio ? 'Both present' : info.video ? 'No sound track' : 'No picture' })

  const log = await ff(['-loglevel', 'info', '-i', file,
    '-filter_complex', `[0:v]blackdetect=d=2:pix_th=0.08,freezedetect=n=0.0008:d=8[v];[0:a]silencedetect=n=-45dB:d=${o.narrated ? 4 : 30},ebur128=peak=true[a]`,
    '-map', '[v]', '-map', '[a]', '-f', 'null', '-'], { signal: o.signal, timeoutMs: 90 * 60_000 })
  const black = [...log.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].filter(m => Number(m[1]) > 1 && Number(m[2]) < info.seconds - 1.5)
  checks.push({ name: 'No black gaps', ok: !black.length, detail: black.length ? `Black at ${black.slice(0, 3).map(m => fmt(Number(m[1]))).join(', ')}` : 'None' })
  const frozen = [...log.matchAll(/freeze_start: ([\d.]+)/g)]
  checks.push({ name: 'No frozen picture', ok: !frozen.length, detail: frozen.length ? `Still for 8 s or more at ${frozen.slice(0, 3).map(m => fmt(Number(m[1]))).join(', ')}` : 'None' })
  const quiet = [...log.matchAll(/silence_start: ([\d.]+)/g)].filter(m => Number(m[1]) < info.seconds - 3)
  checks.push({ name: o.narrated ? 'No long silences' : 'Has sound', ok: !quiet.length, detail: quiet.length ? `Quiet from ${quiet.slice(0, 3).map(m => fmt(Number(m[1]))).join(', ')}` : 'None' })
  const I = Number(log.match(/Integrated loudness:\s*I:\s*(-?[\d.]+)/)?.[1])
  const peak = Number(log.match(/True peak:\s*Peak:\s*(-?[\d.]+)/)?.[1])
  if (Number.isFinite(I)) checks.push({ name: 'Loudness', ok: Math.abs(I - LOUDNESS.I) <= 0.6 && !(peak > -1.0), detail: `${I.toFixed(1)} LUFS, peak ${Number.isFinite(peak) ? peak.toFixed(1) : '?'} dBTP` })
  return checks
}

export const fmt = (s: number) => {
  const t = Math.round(s)
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`
}
