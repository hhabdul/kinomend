import 'server-only'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { codexEnv } from './rpc'

/**
 * Renders a motion video from keyframes on this Mac with ffmpeg: each shot gets an eased camera
 * move over its still (rendered from a 3× source so the move is smooth, not jittery), shots are
 * joined with the transitions Codex chose, and a silent stereo track is added so the clip drops
 * straight into the editor. H.264 High, yuv420p, faststart.
 */

const run = promisify(execFile)

export const MOVES = ['push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'drift', 'crash_zoom', 'static'] as const
export type Move = typeof MOVES[number]
export const TRANSITIONS = ['fade', 'dissolve', 'fadeblack', 'smoothleft', 'smoothright', 'slideleft', 'circleopen', 'zoomin', 'wipeleft', 'cut'] as const
export type Transition = typeof TRANSITIONS[number]

export type Shot = { image: string; move: Move; seconds: number; transition: Transition }

export const ASPECTS: Record<string, [number, number]> = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5], '3:2': [3, 2], '2:3': [2, 3], '4:3': [4, 3], '3:4': [3, 4], '21:9': [21, 9] }
const SHORT: Record<string, number> = { '720p': 720, '1080p': 1080 }

/** Output size for an aspect and quality; the short side is the quality, both sides even. */
export function frameSize(aspect: string, resolution: string): [number, number] {
  const [a, b] = ASPECTS[aspect] ?? ASPECTS['16:9']
  const short = SHORT[resolution] ?? 1080
  const even = (n: number) => Math.round(n / 2) * 2
  return a >= b ? [even(short * a / b), short] : [short, even(short * b / a)]
}

const FPS = 30
const XFADE = 0.6

/** The zoom (z) and top-left (x, y) over time for one move, as zoompan expressions. `on` is the frame number. */
export function moveExpr(move: Move, frames: number): { z: string; x: string; y: string } {
  const p = `(on/${Math.max(1, frames - 1)})`
  // Smoothstep easing: starts and lands gently, like a real dolly.
  const e = `(${p}*${p}*(3-2*${p}))`
  const cx = 'iw/2-(iw/zoom/2)', cy = 'ih/2-(ih/zoom/2)'
  switch (move) {
    case 'push_in': return { z: `1+0.22*${e}`, x: cx, y: cy }
    case 'pull_out': return { z: `1.22-0.22*${e}`, x: cx, y: cy }
    case 'pan_left': return { z: '1.18', x: `(iw-iw/zoom)*(1-${e})`, y: cy }
    case 'pan_right': return { z: '1.18', x: `(iw-iw/zoom)*${e}`, y: cy }
    case 'tilt_up': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*(1-${e})` }
    case 'tilt_down': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*${e}` }
    case 'drift': return { z: `1.06+0.12*${e}`, x: `(iw-iw/zoom)*(0.35+0.3*${e})`, y: `(ih-ih/zoom)*(0.55-0.2*${e})` }
    case 'crash_zoom': return { z: `1+0.75*pow(${p},2.6)`, x: cx, y: cy }
    default: return { z: `1+0.04*${e}`, x: cx, y: cy }
  }
}

/** Renders the shots into `out` (an .mp4). Throws with ffmpeg's last lines if it fails. */
export async function renderMotion(shots: Shot[], out: string, opts: { aspect: string; resolution: string; loop?: boolean; signal?: AbortSignal }) {
  if (!shots.length) throw new Error('No keyframes to animate.')
  const [W, H] = frameSize(opts.aspect, opts.resolution)
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error']
  for (const s of shots) args.push('-loop', '1', '-framerate', String(FPS), '-t', s.seconds.toFixed(3), '-i', s.image)
  const parts: string[] = []
  shots.forEach((s, i) => {
    const frames = Math.max(2, Math.round(s.seconds * FPS))
    const m = moveExpr(s.move, frames)
    // Cover the frame first (no bars), at 3× so sub-pixel moves stay smooth, then move and settle at the output size.
    parts.push(`[${i}:v]scale=${W * 3}:${H * 3}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 3}:${H * 3},` +
      `zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=1:s=${W}x${H}:fps=${FPS},trim=end_frame=${frames},setsar=1,format=yuv420p[v${i}]`)
  })
  let last = 'v0'
  let offset = shots[0].seconds
  for (let i = 1; i < shots.length; i++) {
    // A cut is a one-frame fade: mixing concat with xfade breaks the frame timing libx264 needs.
    const cut = shots[i].transition === 'cut'
    const dur = cut ? 1 / FPS : XFADE
    const label = `x${i}`
    offset -= dur
    parts.push(`[${last}][v${i}]xfade=transition=${cut ? 'fade' : shots[i].transition}:duration=${dur.toFixed(4)}:offset=${offset.toFixed(4)}[${label}]`)
    offset += shots[i].seconds
    last = label
  }
  // A loop eases back into its first frame, so it repeats without a jump.
  if (opts.loop) {
    parts.push(`[${last}]split[lf][lb];[lb]reverse[rv];[lf][rv]concat=n=2:v=1:a=0[loop]`)
    last = 'loop'
  }
  const total = opts.loop ? offset * 2 : offset
  // Inputs first (the stills, then the silent track), then the graph and what goes out.
  args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
  args.push('-filter_complex', parts.join(';'), '-map', `[${last}]`)
  args.push('-map', `${shots.length}:a`, '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out)
  try {
    await run('ffmpeg', args, { env: codexEnv(), timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024, signal: opts.signal })
  } catch (e) {
    const err = e as Error & { stderr?: string }
    if (opts.signal?.aborted) throw new Error('Canceled.')
    throw new Error(`ffmpeg couldn’t render the video: ${(err.stderr || err.message).trim().split('\n').slice(-3).join(' ')}`)
  }
}

/** A GIF from the image tool, as an MP4 that plays for about `seconds` (whole loops). */
export async function gifToMp4(gif: string, out: string, seconds: number, aspect: string, resolution: string, signal?: AbortSignal) {
  const [W, H] = frameSize(aspect, resolution)
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-stream_loop', '-1', '-i', gif,
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-t', String(seconds),
    '-filter_complex', `[0:v]fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,format=yuv420p[v]`,
    '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-profile:v', 'high', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out]
  await run('ffmpeg', args, { env: codexEnv(), timeout: 5 * 60_000, signal })
}

/** Whether a file is a video ffprobe can read, with a real length. */
export async function isPlayableVideo(file: string): Promise<boolean> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'csv=p=0', file], { env: codexEnv(), timeout: 30_000 })
    const duration = Number(stdout.trim().split(/\s+/).pop()?.split(',').pop())
    return /video/.test(stdout) && duration > 0.1
  } catch { return false }
}

/** Crops an image to an exact aspect from the centre (the image tool makes a few fixed sizes). */
export async function cropToAspect(file: string, out: string, aspect: string): Promise<boolean> {
  const ratio = ASPECTS[aspect]
  if (!ratio) return false
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { env: codexEnv(), timeout: 30_000 })
  const [w, h] = stdout.trim().split(',').map(Number)
  if (!w || !h) return false
  const want = ratio[0] / ratio[1]
  if (Math.abs(w / h - want) / want < 0.02) return false
  const [cw, ch] = w / h > want ? [Math.round(h * want / 2) * 2, h] : [w, Math.round(w / want / 2) * 2]
  await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `crop=${cw}:${ch}`, '-frames:v', '1', out], { env: codexEnv(), timeout: 60_000 })
  return true
}
