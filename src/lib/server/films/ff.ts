import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Job } from '@/lib/types'
import { codexEnv } from '../codex/rpc'
import { refreshJob } from '../jobs'
import { getJob, mediaFile } from '../store'

/** Small shared tools for the film engine: ffmpeg runs, file lengths, and waiting on library runs. */

const runFile = promisify(execFile)

export const FPS = 30
export const RATE = 48_000
/** Audio samples in one video frame (48000 / 30): every piece is cut on this, so sound never drifts. */
export const SAMPLES_PER_FRAME = RATE / FPS

export async function ff(args: string[], opts: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  try {
    const r = await runFile('ffmpeg', ['-y', '-hide_banner', '-nostdin', ...args], { env: codexEnv(), timeout: opts.timeoutMs ?? 20 * 60_000, maxBuffer: 64 * 1024 * 1024, signal: opts.signal })
    return r.stderr
  } catch (e) {
    if (opts.signal?.aborted) throw new Error('Canceled.')
    const err = e as Error & { stderr?: string }
    const tail = (err.stderr || err.message).trim().split('\n').filter(l => !/^\s*(frame=|size=)/.test(l)).slice(-4).join(' ')
    throw new Error(`ffmpeg failed: ${tail}`)
  }
}

export async function probe(file: string): Promise<{ seconds: number; width?: number; height?: number; video: boolean; audio: boolean }> {
  const { stdout } = await runFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { env: codexEnv(), timeout: 60_000 })
  const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number }[] }
  const v = j.streams?.find(s => s.codec_type === 'video')
  return { seconds: Number(j.format?.duration) || 0, width: v?.width, height: v?.height, video: !!v, audio: !!j.streams?.some(s => s.codec_type === 'audio') }
}

/** Runs a command that isn't ffmpeg (the Mac's voice). */
export async function sh(cmd: string, args: string[], signal?: AbortSignal, timeoutMs = 5 * 60_000, env: Record<string, string> = {}) {
  return runFile(cmd, args, { env: { ...codexEnv(), ...env }, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, signal })
}

/** The local file of a library creation's first (or nth) output. */
export async function jobFile(job: Job, index = 0): Promise<string | null> {
  const url = job.outputs[index]?.url
  if (!url?.startsWith('/api/media/')) return null
  return mediaFile(url.slice('/api/media/'.length).split('/').map(decodeURIComponent))
}

const terminal = (j: Job) => j.status === 'done' || j.status === 'failed' || j.status === 'canceled'

/** Waits for a library run to finish (polling it, as the library does). */
export async function waitJob(id: string, signal?: AbortSignal, timeoutMs = 45 * 60_000): Promise<Job> {
  const end = Date.now() + timeoutMs
  let delay = 2000
  for (;;) {
    if (signal?.aborted) throw new Error('Canceled.')
    const j = (await refreshJob(id)) ?? (await getJob(id))
    if (!j) throw new Error('The run was deleted from the library.')
    if (terminal(j)) return j
    if (Date.now() > end) throw new Error('The run took too long. It may still finish in the library.')
    await sleep(delay, signal)
    delay = Math.min(8000, delay + 1000)
  }
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Canceled.')) }, { once: true })
  })
}

/** Free space where the film is written, in bytes (null when the system can't say). */
export async function freeBytes(dir: string): Promise<number | null> {
  try {
    await fs.mkdir(dir, { recursive: true })
    const s = await fs.statfs(dir)
    return s.bavail * s.bsize
  } catch { return null }
}

export const rel = (...p: string[]) => path.join(...p)
