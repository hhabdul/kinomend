import 'server-only'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { codexEnv } from '../codex/rpc'
import type { Layout } from './guides'

const WORKER = path.join(process.cwd(), 'src/lib/server/motion/compositor.mjs')
export const SFX_DIR = path.join(process.cwd(), 'assets/sfx')

/** The preset's beats and timing, as the compositor reads them. */
export type ShotTiming = {
  hitstop: number
  /** Degrees the prop swings away after the hit. */
  bagKick: number
  strikeFrom?: number
  pushOff?: [number, number]
  whooshFrom?: number
  exhaleAt?: number
}

/** [drawing, first guide frame, last guide frame]: which drawing is on screen for which frames of the action. */
export type Exposure = [number, number, number][]

export type CompositeJob = {
  out: string
  layout: Layout
  /** Per drawing (by guide frame): the cel file and, with guides, where registration placed it. */
  cels: Record<string, { file: string; place?: { left: number; top: number; width: number } }>
  placement: 'guide' | 'feet'
  /** The drawing whose size sets the shot's scale without guides (the first key drawing). */
  sizeFrom?: number
  contact: number
  exposure: Exposure
  shot: ShotTiming
  background: string
  prop: string
  fps?: number
  /** The cels are already lit (Blender's toon render): a lighter grade and glow. */
  lit?: boolean
  /**
   * The guide folder holding the ground Blender built (see SetRender in guides.ts): the character's shadows per
   * drawing, the bag's stand and the set's shadows. Without it the shadows are drawn from the cels in 2D.
   */
  ground?: string
  bare?: boolean
  keepFrames?: string
}

export type CompositeReport = { out: string; frames: number; seconds: number; renderSecPerFrame: number; sound: { lufs: number; truePeak: number } | null; [k: string]: unknown }

/** The worker's last plain-language error (it throws `Error: <words>`); a bug (TypeError and the like) gets plain words instead. */
export function workerError(stderr: string): string | null {
  const line = stderr.split('\n').map(l => l.trim()).findLast(l => /^\w*Error:/.test(l))
  if (!line) return null
  if (!line.startsWith('Error:')) return 'the renderer hit a problem of its own. Press Try again; if it happens again, make the shot again.'
  return line.replace(/^Error:\s*/, '')
}

/**
 * Renders a shot in its own Node process (the per-pixel work would otherwise stall the studio's server for
 * minutes). Reports frames as they are written. The worker's files (job, sound, picture, report) go next to
 * `job.out`, and the worker ends itself if the studio's server goes away mid-render.
 */
export async function composite(job: CompositeJob, opts: { signal?: AbortSignal; onFrame?: (done: number, total: number) => void } = {}): Promise<CompositeReport> {
  const jobFile = job.out.replace(/\.mp4$/, '.job.json')
  await fs.mkdir(path.dirname(job.out), { recursive: true })
  await fs.writeFile(jobFile, JSON.stringify({ ...job, sfxDir: SFX_DIR }))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, jobFile], { env: codexEnv(), cwd: process.cwd(), signal: opts.signal, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    let report: CompositeReport | null = null, err = '', buf = '', timedOut = false, settled = false
    const done = (e: Error | null, r?: CompositeReport) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (e) reject(e); else resolve(r!)
    }
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 30 * 60_000)
    const { stdout, stderr } = child
    if (!stdout || !stderr) { child.kill(); return done(new Error('The renderer couldn’t start: no output pipes.')) }
    stdout.setEncoding('utf8')
    stderr.setEncoding('utf8')
    stdout.on('data', (d: string) => {
      buf += d
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
        const m = /^FRAME (\d+) (\d+)$/.exec(line)
        try {
          if (m) opts.onFrame?.(Number(m[1]), Number(m[2]))
          else if (line.startsWith('REPORT ')) report = JSON.parse(line.slice(7)) as CompositeReport
        } catch (e) {
          // A bad line or a failed progress note must not take the server down; the exit code still decides.
          console.error('[motion] compositor output:', e)
        }
      }
    })
    stderr.on('data', (d: string) => { err = (err + d).slice(-8000) })
    child.on('error', e => done(opts.signal?.aborted ? new Error('Canceled.') : new Error(`The renderer couldn’t start: ${e.message}`)))
    child.on('close', (code, sig) => {
      if (opts.signal?.aborted) return done(new Error('Canceled.'))
      if (code === 0 && report) return done(null, report)
      if (err) console.error('[motion] compositor stderr:', err)
      if (timedOut) return done(new Error('The shot took more than 30 minutes to film and was stopped. Press Try again.'))
      const msg = workerError(err)
      if (msg) return done(new Error(`The shot couldn’t be finished: ${msg}`))
      done(new Error(`The shot couldn’t be finished (the renderer stopped ${sig ? `by ${sig}, perhaps out of memory` : code === 0 ? 'without a report' : `with code ${code}`}).`))
    })
  })
}
