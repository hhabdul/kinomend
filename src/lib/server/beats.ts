import 'server-only'
import { listenForBeats } from '../editor/beats'
import { missingProgram, startProgram } from './platform'

/**
 * Finds the beats in a sound file on this computer: ffmpeg decodes it to mono samples, then the pure
 * listener in editor/beats.ts finds the tempo and where each beat falls. Results are kept per file.
 */
const RATE = 11025
/** Long enough for any song; a longer file is listened to only this far. */
const MAX_SECONDS = 15 * 60

type Beats = { bpm?: number; beats: number[] }
type G = { __beats?: Map<string, Promise<Beats>> }
const g = globalThis as G
const fail = (message: string, status = 422) => Object.assign(new Error(message), { status })

/** The file as mono float samples at RATE. */
function decode(file: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let err = ''
    const child = startProgram('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-t', String(MAX_SECONDS), '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'])
    const timer = setTimeout(() => child.kill(), 120_000)
    child.stdout.on('data', (b: Buffer) => { chunks.push(b); size += b.length })
    child.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-500) })
    child.on('error', e => { clearTimeout(timer); reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? fail(missingProgram('ffmpeg'), 500) : e) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code !== 0) return reject(fail(`That sound file couldn’t be read${err.trim() ? `: ${err.trim().split('\n').pop()}` : '.'}`))
      const all = Buffer.concat(chunks, size)
      // Copied into its own memory so the samples are aligned for Float32Array.
      const samples = new Float32Array(Math.floor(all.length / 4))
      for (let i = 0; i < samples.length; i++) samples[i] = all.readFloatLE(i * 4)
      resolve(samples)
    })
  })
}

export function beatsOf(file: string, mtime: number): Promise<Beats> {
  const cache = (g.__beats ??= new Map())
  const key = `${file}:${mtime}`
  if (!cache.has(key)) {
    cache.set(key, decode(file).then(s => listenForBeats(s, RATE)))
    cache.get(key)!.catch(() => cache.delete(key))
    // A few dozen songs at most stay in memory.
    if (cache.size > 64) cache.delete(cache.keys().next().value!)
  }
  return cache.get(key)!
}
