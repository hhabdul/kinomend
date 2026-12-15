import 'server-only'
import { execFile } from 'node:child_process'
import { promises as fs, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { OS_NAME, THIS_COMPUTER, type OS } from '../platform'
import { DATA_DIR } from '../store'
import { brandEnv } from '../../brand'

const run = promisify(execFile)

export type BlenderInfo = { path: string; version: string }

/** Where Kinomend keeps the Blender it downloads itself on Windows and Linux: one folder per version. */
export const OWN_BLENDER_DIR = path.join(DATA_DIR, 'tools', 'blender')

const subdirs = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) } catch { return [] } }

/** The Blenders Kinomend downloaded: <dir>/<version>/<blender.org folder>/blender (blender.exe on Windows). */
export function ownBlenders(dir = OWN_BLENDER_DIR, osName: OS = OS_NAME): string[] {
  const exe = osName === 'windows' ? 'blender.exe' : 'blender'
  const join = osName === 'windows' ? path.win32.join : path.posix.join
  return subdirs(dir).filter(v => !v.startsWith('.') && !v.endsWith('.part'))
    .flatMap(v => subdirs(join(dir, v)).map(inner => join(dir, v, inner, exe)))
}

/**
 * Where Blender usually lives on this system, then anything named `blender` on the PATH. A Blender named in
 * KINOMEND_BLENDER (or the older name's variable) is the only one used, so choosing one never quietly falls back to another.
 */
export function blenderCandidates(env: NodeJS.ProcessEnv = process.env, home = os.homedir(), osName: OS = OS_NAME, own?: string[]): string[] {
  const chosen = brandEnv('BLENDER', env)
  if (chosen) return [chosen]
  const p = osName === 'windows' ? path.win32 : path.posix
  let list: string[]
  if (osName === 'mac') {
    list = ['/Applications/Blender.app/Contents/MacOS/Blender', p.join(home, 'Applications/Blender.app/Contents/MacOS/Blender')]
  } else if (osName === 'windows') {
    const programs = env.ProgramFiles ?? 'C:\\Program Files'
    const foundation = p.join(programs, 'Blender Foundation')
    list = [...(own ?? ownBlenders()), ...subdirs(foundation).map(d => p.join(foundation, d, 'blender.exe'))]
  } else {
    list = [
      ...(own ?? ownBlenders()), '/snap/bin/blender', '/usr/bin/blender', '/usr/local/bin/blender',
      p.join(home, '.local/share/flatpak/exports/bin/org.blender.Blender'), '/var/lib/flatpak/exports/bin/org.blender.Blender',
    ]
  }
  const exe = osName === 'windows' ? 'blender.exe' : 'blender'
  for (const dir of (env.PATH ?? env.Path ?? '').split(osName === 'windows' ? ';' : ':')) if (dir) list.push(p.join(dir, exe))
  return [...new Set(list.filter((x): x is string => !!x))]
}

/** "Blender 4.2.3 LTS" (first line of `blender --version`) to "4.2.3"; null when it isn't Blender's banner. */
export function parseBlenderVersion(stdout: string): string | null {
  const m = /^Blender (\d+\.\d+(?:\.\d+)?)/m.exec(stdout)
  return m ? m[1] : null
}

/** Guides need Blender 3.6 or newer (the rig uses its bone-constraint and workbench APIs). */
export function blenderSupported(version: string): boolean {
  const [major, minor] = version.split('.').map(Number)
  return major > 3 || (major === 3 && minor >= 6)
}

export type BlenderStatus = { info: BlenderInfo | null; reason?: string }

const g = globalThis as unknown as { __blenderStatus?: { at: number; status: Promise<BlenderStatus> } }

/** Forgets the last check, so the next one looks again (after an install, say). */
export function forgetBlenderStatus() { delete g.__blenderStatus }

/** True when version `a` is newer than `b` ("5.3.1" vs "5.3"; missing parts count as 0). */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split(/[^\d]+/).filter(Boolean).map(Number), pb = b.split(/[^\d]+/).filter(Boolean).map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

/** The newest working Blender on this computer, or why none can be used. Checked once a minute at most. */
export function blenderStatus(): Promise<BlenderStatus> {
  const now = Date.now()
  if (g.__blenderStatus && now - g.__blenderStatus.at < 60_000) return g.__blenderStatus.status
  const status = (async (): Promise<BlenderStatus> => {
    let reason = `Blender isn’t on ${THIS_COMPUTER}.`
    let best: BlenderInfo | null = null
    for (const p of blenderCandidates()) {
      try { await fs.access(p) } catch { continue } // not installed here
      try {
        const { stdout } = await run(p, ['--version'], { timeout: 20_000 })
        const version = parseBlenderVersion(stdout)
        if (version && blenderSupported(version)) { if (!best || newerVersion(version, best.version)) best = { path: p, version } }
        else if (!best) reason = version ? `Blender ${version} is too old. Kinomend needs Blender 3.6 or newer.` : `The Blender on ${THIS_COMPUTER} didn’t say which version it is.`
      } catch (e) {
        console.warn(`[motion] Blender at ${p} wouldn't start:`, (e as Error).message)
        if (!best) reason = `Blender is on ${THIS_COMPUTER} but wouldn’t start.`
      }
    }
    return best ? { info: best } : { info: null, reason }
  })()
  g.__blenderStatus = { at: now, status }
  return status
}

/** The newest working Blender on this computer, or null. */
export const findBlender = () => blenderStatus().then(s => s.info)
