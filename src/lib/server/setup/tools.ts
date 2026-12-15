import 'server-only'
import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { toolEnv, which } from '../assistants/tools'
import { blenderStatus, forgetBlenderStatus, newerVersion } from '../motion/blender'
import { OS_NAME, startProgram } from '../platform'
import { getSettings, listJobs } from '../store'
import { blenderInstallState, installBlenderDownload } from './blender'
import { isOwnBlender, latestBlenderRelease } from './blenderGet'
import type { ToolId, ToolStatus } from '@/lib/types'

const run = promisify(execFile)
const DAY_QUARTER = 6 * 3600_000

type State = {
  /** The newest release; `ok` is false when the last lookup failed and `version` is from an earlier one (or null). */
  latest: Partial<Record<ToolId, { version: string | null; at: number; ok: boolean }>>
  busy: Partial<Record<ToolId, boolean>>
  line: Partial<Record<ToolId, string | null>>
  error: Partial<Record<ToolId, string | null>>
  /** The release an update last failed for, so automatic updates leave it alone for a day. */
  failed: Partial<Record<ToolId, { version: string | null; at: number }>>
  autoAt: number
}
const g = globalThis as unknown as { __toolUpdates?: State }
const state: State = g.__toolUpdates ??= { latest: {}, busy: {}, line: {}, error: {}, failed: {}, autoAt: 0 }
state.failed ??= {}

const NAMES: Record<ToolId, string> = { blender: 'Blender', ffmpeg: 'ffmpeg' }

/** On Linux, ffmpeg comes from the system's packages, and the system's own updates keep it current. */
const systemManaged = (id: ToolId) => OS_NAME === 'linux' && id === 'ffmpeg'

/**
 * The newest release, from public indexes (no account, nothing about this computer is sent): Homebrew's on a Mac,
 * blender.org for Blender elsewhere, and the Windows ffmpeg builds winget installs.
 */
async function newestRelease(id: ToolId): Promise<string | null> {
  const get = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res
  }
  if (OS_NAME === 'mac') {
    const body = await (await get(id === 'blender' ? 'https://formulae.brew.sh/api/cask/blender.json' : 'https://formulae.brew.sh/api/formula/ffmpeg.json')).json() as { version?: string; versions?: { stable?: string } }
    const version = (id === 'blender' ? body.version : body.versions?.stable)?.split(',')[0]
    if (!version) throw new Error('the answer had no version in it')
    return version
  }
  if (id === 'blender') return (await latestBlenderRelease())?.version ?? null
  const version = (await (await get('https://www.gyan.dev/ffmpeg/builds/release-version')).text()).trim()
  if (!/^\d+(\.\d+)*$/.test(version)) throw new Error('the answer had no version in it')
  return version
}

async function latestOf(id: ToolId, fresh = false): Promise<{ version: string | null; ok: boolean }> {
  if (systemManaged(id)) return { version: null, ok: true }
  const hit = state.latest[id]
  if (!fresh && hit && Date.now() - hit.at < DAY_QUARTER) return { version: hit.version, ok: hit.ok !== false }
  try {
    const version = await newestRelease(id)
    state.latest[id] = { version, at: Date.now(), ok: true }
    return { version, ok: true }
  } catch (e) {
    console.warn(`[tools] couldn’t check the newest ${NAMES[id]}:`, (e as Error).message)
    // Try again in 15 minutes; meanwhile the last known release still offers an update, but "up to date" isn't claimed.
    state.latest[id] = { version: hit?.version ?? null, at: Date.now() - DAY_QUARTER + 15 * 60_000, ok: false }
    return { version: hit?.version ?? null, ok: false }
  }
}

/** "ffmpeg version 8.1.1 Copyright…" to "8.1.1"; null for builds without a plain version. */
export function parseFfmpegVersion(stdout: string): string | null {
  const m = /^ffmpeg version n?(\d+(?:\.\d+)*)/m.exec(stdout)
  return m ? m[1] : null
}

/** The Homebrew install folder for a brew binary, or null. */
const brewPrefix = () => { const b = which('brew'); return b ? path.dirname(path.dirname(b)) : null }

/** Whether Homebrew manages this tool here, so it can update it in place. */
function brewManaged(id: ToolId, bin: string | null): boolean {
  const prefix = brewPrefix()
  if (!prefix) return false
  if (id === 'blender') return existsSync(path.join(prefix, 'Caskroom', 'blender'))
  try { return !!bin && realpathSync(bin).includes(`${path.sep}Cellar${path.sep}`) } catch { return false }
}

/** Whether Take One can update this tool here: Homebrew's on a Mac, its own Blender, or winget's ffmpeg on Windows. */
function canUpdate(id: ToolId, bin: string | null): boolean {
  if (OS_NAME === 'mac') return brewManaged(id, bin)
  if (id === 'blender') return isOwnBlender(bin)
  return OS_NAME === 'windows' && !!which('winget') && !!bin && /[\\/]WinGet[\\/]/i.test(bin)
}

/** One tool: what's installed, the newest release, and whether Take One can update it for you. */
export async function toolUpdateStatus(id: ToolId, fresh = false): Promise<ToolStatus> {
  let version: string | null = null
  let bin: string | null = null
  if (id === 'blender') {
    if (fresh) forgetBlenderStatus()
    const b = await blenderStatus()
    version = b.info?.version ?? null
    bin = b.info?.path ?? null
  } else {
    bin = which('ffmpeg')
    if (bin) {
      try { version = parseFfmpegVersion((await run(bin, ['-version'], { timeout: 10_000 })).stdout) } catch (e) { console.warn('[tools] ffmpeg -version failed', e) }
    }
  }
  const { version: latest, ok } = await latestOf(id, fresh)
  // Off a Mac, Blender updates with the same installer the setup popup uses, so its progress shows here too.
  const installer = id === 'blender' && OS_NAME !== 'mac' ? blenderInstallState() : null
  return {
    id, name: NAMES[id], installed: !!bin, version, latest, checked: ok, system: systemManaged(id),
    updateAvailable: !!(version && latest && newerVersion(latest, version)),
    canUpdate: canUpdate(id, bin), updating: !!state.busy[id] || !!installer?.installing,
    line: state.line[id] ?? installer?.line ?? null, error: state.error[id] ?? null,
  }
}

export const toolUpdates = (fresh = false) => Promise.all((['blender', 'ffmpeg'] as const).map(id => toolUpdateStatus(id, fresh)))

/** The last line of installer output, cleaned up for showing as progress. */
const lastLine = (text: string) => text.split(/[\r\n]+/).map(l => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/^==>\s*/, '').trim()).filter(Boolean).pop()?.slice(0, 120) ?? null

/** The program and arguments that update a tool here: Homebrew on a Mac, winget for ffmpeg on Windows. */
function updater(id: ToolId): { file: string; args: string[]; env: NodeJS.ProcessEnv; name: string } {
  if (OS_NAME === 'mac') {
    const brew = which('brew')
    if (!brew) throw new Error(`Homebrew isn’t on this Mac, so ${NAMES[id]} can’t be updated for you.`)
    return { file: brew, args: id === 'blender' ? ['upgrade', '--cask', 'blender'] : ['upgrade', 'ffmpeg'], env: { ...toolEnv(), NONINTERACTIVE: '1' }, name: 'Homebrew' }
  }
  const winget = OS_NAME === 'windows' && id === 'ffmpeg' ? which('winget') : null
  if (!winget) throw new Error(`Take One can’t update ${NAMES[id]} on this computer. Update it the way you installed it.`)
  return {
    file: winget, name: 'winget', env: toolEnv(),
    args: ['upgrade', '--id', 'Gyan.FFmpeg', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
  }
}

/**
 * Updates a tool in the background; the status shows it running, then the result. A press of Update always tries;
 * an automatic update skips a release that failed in the last day and leaves its error showing.
 */
export function updateTool(id: ToolId, auto = false): void {
  if (state.busy[id]) return
  const target = state.latest[id]?.version ?? null
  if (id === 'blender' && OS_NAME !== 'mac') {
    // Take One's own copy: the newest release from blender.org, installed beside the old one.
    if (!auto) { state.error[id] = null; delete state.failed[id] }
    state.busy[id] = true
    void installBlenderDownload().then(ok => {
      state.busy[id] = false
      if (ok) { state.error[id] = null; delete state.failed[id]; return }
      state.failed[id] = { version: target, at: Date.now() }
      state.error[id] = `Blender didn’t update (${blenderInstallState().error ?? 'the installer stopped'}). It still works as before.`
    })
    return
  }
  const { file, args, env, name } = updater(id)
  state.busy[id] = true
  if (!auto) { state.error[id] = null; delete state.failed[id] }
  state.line[id] = 'Starting'
  const child = startProgram(file, args, { env })
  let tail = ''
  let why: string | null = null
  const onData = (b: Buffer) => { const t = b.toString(); tail = (tail + t).slice(-3000); const l = lastLine(t); if (l) state.line[id] = l }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  const timer = setTimeout(() => { why = 'it took longer than 45 minutes'; child.kill('SIGTERM') }, 45 * 60_000)
  child.on('error', e => { why = `${name} couldn’t start: ${e.message}`; console.error(`[tools] ${NAMES[id]} update couldn’t start`, e) })
  child.on('close', code => {
    clearTimeout(timer)
    state.busy[id] = false
    state.line[id] = null
    if (id === 'blender') forgetBlenderStatus()
    if (code === 0) { state.error[id] = null; delete state.failed[id]; return }
    console.error(`[tools] ${NAMES[id]} update failed (${code}):\n${tail}`)
    state.failed[id] = { version: target, at: Date.now() }
    state.error[id] = `${NAMES[id]} didn’t update (${why ?? lastLine(tail) ?? 'the updater stopped'}). It still works as before.`
  })
}

/** Something is being made right now: an action shot, a film or a run in progress. */
export async function studioMaking(): Promise<boolean> {
  const [{ shotsRunning }, { filmsRunning }] = await Promise.all([import('../motion/engine'), import('../films/engine')])
  if (shotsRunning() || filmsRunning()) return true
  return (await listJobs()).some(j => j.status === 'queued' || j.status === 'running')
}

/** Nothing is being made, and Blender and ffmpeg aren't being installed or updated: safe to update or restart. */
export async function studioIdle(): Promise<boolean> {
  const { blenderInstalling } = await import('./blender')
  if (blenderInstalling() || Object.values(state.busy).some(Boolean)) return false
  return !(await studioMaking())
}

/**
 * Keeps Blender and ffmpeg on their newest releases (unless turned off in Settings): checks at most every six
 * hours, and updates one tool at a time, only while nothing is being made.
 */
export async function autoUpdateTools(): Promise<void> {
  if (Date.now() - state.autoAt < DAY_QUARTER) return
  state.autoAt = Date.now()
  if ((await getSettings()).toolsAutoUpdate === false) return
  let tools: ToolStatus[]
  try { tools = await toolUpdates(true) } catch (e) {
    state.autoAt = Date.now() - DAY_QUARTER + 15 * 60_000 // look again in 15 minutes
    throw e
  }
  for (const s of tools) {
    if (!s.updateAvailable || !s.canUpdate || s.updating) continue
    const failed = state.failed[s.id]
    if (failed && failed.version === s.latest && Date.now() - failed.at < 4 * DAY_QUARTER) continue
    if (!(await studioIdle())) { state.autoAt = Date.now() - DAY_QUARTER + 30 * 60_000; return } // busy: look again in 30 minutes
    console.log(`[tools] updating ${s.name} ${s.version} to ${s.latest}`)
    updateTool(s.id, true)
    state.autoAt = Date.now() - DAY_QUARTER + 30 * 60_000 // one at a time: the next one in 30 minutes
    return
  }
}
