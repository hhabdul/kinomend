import 'server-only'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ff } from './films/ff'
import { DATA_DIR } from './store'

/** Widths a picture can be asked for as a thumbnail (grids ask for these instead of full-size originals). */
export const THUMB_WIDTHS = [320, 480, 960] as const

const pending = new Map<string, Promise<string | null>>()

/**
 * A JPEG copy of an image at most `width` wide, made once and kept in data/thumbs. Null when the
 * file can't be read as a picture (the caller then serves the original).
 */
export function thumbnail(file: string, width: number): Promise<string | null> {
  const key = createHash('sha1').update(`${file}:${width}`).digest('hex')
  const out = path.join(DATA_DIR, 'thumbs', `${key}.jpg`)
  const running = pending.get(out)
  if (running) return running
  const p = (async () => {
    const [src, made] = await Promise.all([fs.stat(file), fs.stat(out).catch(() => null)])
    if (made && made.mtimeMs >= src.mtimeMs) return out
    await fs.mkdir(path.dirname(out), { recursive: true })
    const tmp = `${out}.${process.pid}.tmp.jpg`
    try {
      await ff(['-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2:flags=lanczos`, '-q:v', '3', tmp], { timeoutMs: 30_000 })
      await fs.rename(tmp, out)
      return out
    } catch {
      await fs.rm(tmp, { force: true })
      return null
    }
  })().finally(() => pending.delete(out))
  pending.set(out, p)
  return p
}
