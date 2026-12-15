import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { MEDIA_DIR, mediaFile } from './store'
import { missingProgram } from './platform'

const run = promisify(execFile)

/** The LED wall sizes the studio exports to. */
export const LED_SIZES = { '3840x1160': [3840, 1160], '2080x624': [2080, 624] } as const
export type LedSize = keyof typeof LED_SIZES
export type LedFit = 'fill' | 'fit'

const g = globalThis as unknown as { __led?: Map<string, Promise<string>> }
const busy = (g.__led ??= new Map())

/**
 * Re-encodes a finished video to what LED controllers play reliably: H.264 Main profile, 8-bit
 * 4:2:0 (yuv420p), moov atom up front (faststart), exact panel size. 10-bit or 4:4:4 files are what
 * show up as a green screen on many players. `fill` crops to the panel's shape; `fit` letterboxes in black.
 * Returns the saved file's media URL; the same export is reused until the source changes.
 */
export async function ledExport(jobId: string, fileName: string, size: LedSize, fit: LedFit): Promise<{ url: string; fileName: string }> {
  const src = await mediaFile([jobId, fileName])
  if (!src) throw Object.assign(new Error('That video isn’t in the library any more.'), { status: 404 })
  const [w, h] = LED_SIZES[size]
  const outName = `led-${size}-${fit}-${path.parse(fileName).name}.mp4`
  const out = path.join(MEDIA_DIR, jobId, outName)
  const key = out
  if (!busy.has(key)) {
    busy.set(key, (async () => {
      const [s, o] = await Promise.all([fs.stat(src), fs.stat(out).catch(() => null)])
      if (o && o.mtimeMs >= s.mtimeMs && o.size > 0) return outName
      const frame = fit === 'fill'
        ? `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h}`
        : `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`
      const tmp = `${out}.part.mp4`
      try {
        await run('ffmpeg', [
          '-hide_banner', '-loglevel', 'error', '-y', '-i', src,
          '-map', '0:v:0', '-map', '0:a:0?',
          '-vf', `${frame},setsar=1,format=yuv420p`,
          '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-preset', 'slow', '-crf', '18',
          '-movflags', '+faststart', '-tag:v', 'avc1',
          '-c:a', 'aac', '-b:a', '192k',
          tmp,
        ], { timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024 })
        await fs.rename(tmp, out)
      } catch (e) {
        await fs.rm(tmp, { force: true })
        const err = e as NodeJS.ErrnoException & { stderr?: string }
        if (err.code === 'ENOENT') throw Object.assign(new Error(missingProgram('ffmpeg')), { status: 500 })
        throw Object.assign(new Error(`ffmpeg couldn’t convert this video: ${(err.stderr || err.message).trim().split('\n').pop()}`), { status: 500 })
      }
      return outName
    })().finally(() => busy.delete(key)))
  }
  const name = await busy.get(key)!
  return { url: `/api/media/${jobId}/${name}`, fileName: name }
}
