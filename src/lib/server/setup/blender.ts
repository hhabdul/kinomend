import 'server-only'
import { execFile, spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { toolEnv, which } from '../assistants/tools'
import { blenderStatus, forgetBlenderStatus } from '../motion/blender'
import { OS_NAME, THIS_COMPUTER } from '../platform'
import { findSandbox, isCommand } from '../films/sandbox3d'
import { blenderBuild, installBlenderRelease, latestBlenderRelease } from './blenderGet'
import type { BlenderSetup } from '@/lib/types'

const run = promisify(execFile)

type State = { installing: boolean; installLine: string | null; installError: string | null; testing: boolean; test: BlenderSetup['test'] }
const g = globalThis as unknown as { __blenderSetup?: State }
const state: State = g.__blenderSetup ??= { installing: false, installLine: null, installError: null, testing: false, test: null }

/** Blender is being installed right now. */
export const blenderInstalling = () => state.installing
/** The install now running (its latest progress line), or how the last one ended. */
export const blenderInstallState = () => ({ installing: state.installing, line: state.installLine, error: state.installError })

/** Kinomend can install Blender here: with Homebrew on a Mac, from blender.org on Windows and Linux. */
const canInstall = () => OS_NAME === 'mac' ? !!which('brew') : !!blenderBuild()

/** Where Blender stands on this computer, and whether Kinomend can install it for you. */
export async function blenderSetup(fresh = false): Promise<BlenderSetup> {
  if (fresh) forgetBlenderStatus()
  const [s, box] = await Promise.all([blenderStatus(), findSandbox(fresh)])
  return {
    os: OS_NAME, found: !!s.info, version: s.info?.version ?? null, reason: s.info ? null : (s.reason ?? null),
    canInstall: canInstall(), installing: state.installing, installLine: state.installLine, installError: state.installError,
    testing: state.testing, test: s.info && state.test?.version === s.info.version ? state.test : null,
    sandbox: box.ok ? { ok: true, why: null, fix: null, command: false } : { ok: false, why: box.why, fix: box.fix, command: !!box.fix && isCommand(box.fix) },
  }
}

/** One line of installer output, trimmed for showing as progress. */
export function progressLine(chunk: string): string | null {
  const lines = chunk.split(/[\r\n]+/).map(l => l.replace(/\x1b\[[0-9;]*m/g, '').trim()).filter(Boolean)
  const last = lines.pop()
  if (!last) return null
  return last.replace(/^==>\s*/, '').slice(0, 120)
}

/**
 * Installs Blender in the background (or updates the copy Kinomend installed): the newest release from blender.org on
 * Windows and Linux. The status shows it running, then the result. Resolves true once it installed, false if it didn't.
 */
export function installBlenderDownload(): Promise<boolean> {
  if (state.installing) return Promise.resolve(false)
  state.installing = true
  state.installError = null
  state.installLine = 'Finding the newest Blender'
  return (async () => {
    const release = await latestBlenderRelease()
    if (!release) throw new Error('blender.org doesn’t make Blender for this computer. Install it with your system’s software manager, then try again.')
    await installBlenderRelease(release, line => { state.installLine = line })
    console.log(`[setup] installed Blender ${release.version}`)
    return true
  })().catch(e => {
    console.error('[setup] Blender install failed', e)
    state.installError = (e as Error).message
    return false
  }).finally(() => {
    state.installing = false
    state.installLine = null
    forgetBlenderStatus()
  })
}

/** Installs Blender in the background: Homebrew on a Mac, blender.org elsewhere. The status shows it running, then the result. */
export function installBlender(): void {
  if (state.installing) return
  if (OS_NAME !== 'mac') { void installBlenderDownload(); return }
  const brew = which('brew')
  if (!brew) throw new Error('Homebrew isn’t on this Mac, so Blender can’t be installed for you. Download it from blender.org instead.')
  state.installing = true
  state.installError = null
  state.installLine = 'Starting'
  const child = spawn(brew, ['install', '--cask', 'blender'], { env: { ...toolEnv(), HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' } })
  let tail = ''
  const onData = (b: Buffer) => {
    const text = b.toString()
    tail = (tail + text).slice(-2000)
    const line = progressLine(text)
    if (line) state.installLine = line
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  const timer = setTimeout(() => child.kill('SIGTERM'), 30 * 60_000)
  child.on('error', e => { console.error('[setup] Blender install could not start', e) })
  child.on('close', code => {
    clearTimeout(timer)
    state.installing = false
    state.installLine = null
    forgetBlenderStatus()
    if (code !== 0) {
      console.error('[setup] Blender install failed', code, tail)
      const why = progressLine(tail) ?? 'the installer stopped'
      state.installError = `Blender didn’t install (${why}). Try again, or download it from blender.org.`
    }
  })
}

/** The Python a test render runs: a cube, one light, a 64 px Workbench render to `out`. */
export function testScript(out: string): string {
  return [
    'import bpy',
    'scn = bpy.context.scene',
    'bpy.ops.mesh.primitive_cube_add()',
    "scn.render.engine = 'BLENDER_WORKBENCH'",
    'scn.render.resolution_x = scn.render.resolution_y = 64',
    `scn.render.filepath = ${JSON.stringify(out)}`,
    'bpy.ops.render.render(write_still=True)',
    "print('KINOMEND_RENDER_OK')",
  ].join('\n')
}

/** Renders a tiny picture in Blender without a window, which proves it can build sets for action shots. */
export async function testBlender(): Promise<BlenderSetup['test']> {
  if (state.testing) return state.test
  forgetBlenderStatus()
  const s = await blenderStatus()
  if (!s.info) throw new Error(s.reason ?? `Blender isn’t on ${THIS_COMPUTER}.`)
  state.testing = true
  const started = Date.now()
  let dir: string | null = null
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kinomend-blender-'))
    const out = path.join(dir, 'test.png')
    const { stdout } = await run(s.info.path, ['-b', '--factory-startup', '--python-expr', testScript(out)], { timeout: 120_000, maxBuffer: 8 << 20 })
    const ok = stdout.includes('KINOMEND_RENDER_OK') && existsSync(out)
    if (!ok) console.error('[setup] Blender test render made no picture', stdout.slice(-2000))
    state.test = { ok, version: s.info.version, ms: Date.now() - started, error: ok ? null : 'Blender started but didn’t make a picture.' }
  } catch (e) {
    console.error('[setup] Blender test render failed', e)
    state.test = { ok: false, version: s.info.version, ms: Date.now() - started, error: dir ? 'Blender didn’t finish a test picture. Try again; if it keeps failing, reinstall Blender.' : `Couldn’t make a folder for the test picture (${(e as Error).message}). Is the disk full?` }
  } finally {
    state.testing = false
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(e => console.warn('[setup] could not remove test folder', e))
  }
  return state.test
}
