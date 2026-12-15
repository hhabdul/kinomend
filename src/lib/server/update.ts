import 'server-only'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { brandEnv, CONFIG_FILE, LEGACY, legacyJobType } from '../brand'
import { changelogSection, compareVersions, latestTag } from '../update/versions'
import { findProgram, OS_NAME, searchDirs, startProgram } from './platform'
import { appVersion } from './setup/status'
import { progressLine } from './setup/blender'
import { studioIdle } from './setup/tools'
import { getSettings, update } from './store'
import type { AppUpdate } from '@/lib/types'

const run = promisify(execFile)
const CHECK_EVERY = 6 * 3600_000
const RETRY_FAILED_AFTER = 24 * 3600_000

type State = Pick<AppUpdate, 'latest' | 'notes' | 'state' | 'step' | 'error' | 'checkedAt'> & {
  preparing: boolean
  /** Set the moment a preparation is asked for, before any wait, so two presses can't both start one. */
  claimed?: boolean
  /** Which step the error came from: a new check replaces a check error, but not an unread preparation error. */
  errorFrom?: 'check' | 'prepare'
}
const g = globalThis as unknown as { __kinomendUpdate?: State }
const state: State = g.__kinomendUpdate ??= { latest: null, notes: null, state: 'idle', preparing: false }

/** The folder an installed copy lives in (it holds its start script, app/ and data/), or null when running from source. */
export function installHome(): string | null {
  // KINOMEND_HOME, or the older name's variable, which an older start script sets (it runs the first start after an update).
  const home = brandEnv('HOME')
  const runner = OS_NAME === 'windows' ? 'run.ps1' : 'run.sh'
  return home && existsSync(path.join(home, runner)) && existsSync(path.join(home, 'app', 'package.json')) ? home : null
}

type Install = { url: string; apps: string }
/** Where the installer put things (the port and the Applications folder); without it, the app window can't be rebuilt. */
async function installConfig(home: string): Promise<Install> {
  // kinomend.json, or the older settings file (LEGACY.config) in installs made by older versions.
  const name = existsSync(path.join(home, CONFIG_FILE)) || !existsSync(path.join(home, LEGACY.config)) ? CONFIG_FILE : LEGACY.config
  try {
    const c = JSON.parse(await readFile(path.join(home, name), 'utf8')) as Partial<Install>
    if (typeof c.url !== 'string' || typeof c.apps !== 'string') throw new Error('it is missing the url or apps folder')
    return { url: c.url, apps: c.apps }
  } catch (e) {
    console.error(`[update] couldn’t read ${name}:`, e)
    throw new Error(`Couldn’t read ${name} (${(e as Error).message}). Run the installer again to repair it.`)
  }
}

/** A version Kinomend stepped away from, as run.sh records it: "<version> stopped" or "<version> back". */
async function skippedVersion(home: string): Promise<AppUpdate['skipped']> {
  const [version, why] = (await readFile(path.join(home, '.failed-version'), 'utf8').catch(() => '')).trim().split(/\s+/)
  return version ? { version, why: why === 'back' ? 'back' : 'stopped' } : null
}

/** A release that couldn't be prepared, so the background routine doesn't rebuild it every half hour. */
type PrepareFailed = { version: string; at: number }
const prepareFailedFile = (home: string) => path.join(home, '.prepare-failed')
async function prepareFailed(home: string): Promise<PrepareFailed | null> {
  try { return JSON.parse(await readFile(prepareFailedFile(home), 'utf8')) as PrepareFailed } catch { return null }
}

async function git(args: string[], cwd: string, timeout = 60_000) {
  return (await run('git', args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024 })).stdout
}

async function versionIn(dir: string): Promise<string | null> {
  try { return (JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as { version?: string }).version ?? null } catch { return null }
}

/** Where things stand, without asking the internet. */
export async function updateStatus(): Promise<AppUpdate> {
  const home = installHome()
  const current = appVersion()
  const settings = await getSettings()
  const prev = home ? await versionIn(path.join(home, 'app-prev')) : null
  const skipped = home ? await skippedVersion(home) : null
  const ready = home && existsSync(path.join(home, 'app-next', '.ready'))
  return {
    installed: !!home,
    current,
    latest: state.latest && compareVersions(state.latest, current) > 0 ? state.latest : null,
    notes: state.notes,
    currentNotes: await readFile(path.join(process.cwd(), 'CHANGELOG.md'), 'utf8').then(md => changelogSection(md, current), () => null),
    state: ready && !state.preparing ? 'ready' : state.state === 'ready' && !ready ? 'idle' : state.state,
    step: state.step,
    error: state.error,
    checkedAt: state.checkedAt,
    auto: settings.appAutoUpdate !== false,
    previous: prev && compareVersions(prev, current) < 0 ? prev : null,
    skipped: skipped && skipped.version !== current ? skipped : null,
  }
}

/** Asks the repository this copy came from for its newest release (at most every six hours unless `fresh`). */
export async function checkForUpdate(fresh = false): Promise<AppUpdate> {
  const home = installHome()
  if (!home || state.preparing) return updateStatus()
  if (!fresh && state.checkedAt && Date.now() - state.checkedAt < CHECK_EVERY) return updateStatus()
  const app = path.join(home, 'app')
  const keepError = state.errorFrom === 'prepare'
  state.state = 'checking'
  if (!keepError) { state.error = undefined; state.errorFrom = undefined }
  try {
    const origin = (await git(['remote', 'get-url', 'origin'], app)).trim()
    const tag = latestTag(await git(['ls-remote', '--tags', '--refs', origin, 'v*'], app, 30_000))
    state.checkedAt = Date.now()
    if (tag && compareVersions(tag, appVersion()) > 0) {
      const version = tag.replace(/^v/, '')
      // Notes are fetched again until they arrive.
      if (state.latest !== version || state.notes == null) state.notes = await notesFor(app, origin, tag)
      state.latest = version
    } else { state.latest = null; state.notes = null }
    state.state = keepError ? 'error' : 'idle'
  } catch (e) {
    console.warn('[update] couldn’t check for updates:', firstLine(e))
    state.state = 'error'
    if (!keepError) { state.error = `Couldn’t check for updates: ${firstLine(e)}`; state.errorFrom = 'check' }
    state.checkedAt = Date.now() - CHECK_EVERY + 15 * 60_000
  }
  return updateStatus()
}

async function notesFor(app: string, origin: string, tag: string): Promise<string | null> {
  try {
    await git(['fetch', '--depth', '1', '--no-tags', origin, `refs/tags/${tag}:refs/tags/${tag}`], app, 120_000)
    return changelogSection(await git(['show', `${tag}:CHANGELOG.md`], app), tag)
  } catch (e) {
    console.warn(`[update] couldn’t read what’s new in ${tag}:`, firstLine(e))
    return null
  }
}

function firstLine(e: unknown): string {
  const err = e as { stderr?: string; message?: string }
  return (err.stderr?.trim().split('\n').pop() || err.message || 'unknown error').slice(0, 300)
}

/**
 * Runs one preparation step, keeping its last line of output as the progress shown in Settings. It runs in its own
 * process group (on Windows, its own process tree), so a timeout stops everything it started; and it settles when the
 * step exits, even if something it left behind still holds its output open.
 */
export function step(command: string, args: string[], cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = OS_NAME === 'windows'
      ? startProgram(command, args, { cwd, env, windowsHide: true })
      : spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let tail = ''
    let timedOut = false
    const take = (chunk: Buffer) => {
      const text = chunk.toString()
      tail = (tail + text).slice(-4000)
      const line = progressLine(text)
      if (line) state.step = line
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const killGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      if (OS_NAME === 'windows') {
        // Windows has no process groups: taskkill stops the step and everything it started.
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => { /* already gone */ })
        return
      }
      try { process.kill(-child.pid, signal) } catch { /* already gone */ }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killGroup('SIGTERM')
      setTimeout(() => killGroup('SIGKILL'), 10_000).unref?.()
    }, timeoutMs)
    let settled = false
    const settle = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout.destroy(); child.stderr.destroy()
      if (code === 0 && !timedOut) return resolve()
      const why = timedOut ? `took longer than ${Math.round(timeoutMs / 60_000)} minutes` : `stopped (${code})`
      console.error(`[update] ${path.basename(command)} ${args[0]} ${why}:\n${tail}`)
      reject(new Error(timedOut ? `${path.basename(command)} ${why}.` : tail.trim().split('\n').slice(-3).join(' ') || `${path.basename(command)} ${why}.`))
    }
    child.on('error', e => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } })
    child.on('close', code => settle(code))
    // A grandchild can keep the output open after the step itself exits; give it two seconds, then move on.
    child.on('exit', code => { setTimeout(() => { if (!settled) { killGroup('SIGTERM'); settle(code) } }, 2000).unref?.() })
  })
}

/**
 * Prepares the newest release beside the running one (app-next): download, install its packages, build it.
 * Nothing changes for the running studio; the update takes over the next time Kinomend starts.
 */
export async function prepareUpdate(): Promise<AppUpdate> {
  const home = installHome()
  if (!home) throw new Error('This copy runs from source. Update it with git pull.')
  if (state.preparing || state.claimed) return updateStatus()
  state.claimed = true
  let status: AppUpdate
  try { status = await checkForUpdate(false) } finally { state.claimed = false }
  if (state.preparing) return updateStatus()
  if (!status.latest) throw new Error('Kinomend is up to date.')
  const version = status.latest
  const app = path.join(home, 'app'), next = path.join(home, 'app-next')
  const node = process.execPath
  const npm = findProgram('npm', searchDirs([path.dirname(node)])) ?? 'npm'
  // Only what the build needs: none of this server's own settings or keys reach the new release's install scripts.
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    PATH: [path.dirname(node), process.env.PATH ?? process.env.Path ?? ''].join(path.delimiter),
  }
  const keep = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'SSH_AUTH_SOCK', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
    // What npm and git need on Windows.
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'ProgramFiles', 'HOMEDRIVE', 'HOMEPATH']
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]
  // Says so at once, so the page shows progress from its first answer.
  state.preparing = true; state.state = 'downloading'; state.error = undefined; state.errorFrom = undefined; state.step = undefined
  console.log(`[update] preparing version ${version}`)
  void (async () => {
    try {
      const origin = (await git(['remote', 'get-url', 'origin'], app)).trim()
      await rm(next, { recursive: true, force: true })
      state.state = 'downloading'
      await step('git', ['-c', 'advice.detachedHead=false', 'clone', '--depth', '1', '--branch', `v${version}`, origin, next], home, 10 * 60_000, env)
      state.state = 'installing'
      await step(npm, ['ci', '--include=dev', '--no-audit', '--no-fund', '--loglevel=error'], next, 20 * 60_000, env)
      state.state = 'building'
      await step(node, ['node_modules/next/dist/bin/next', 'build'], next, 30 * 60_000, env)
      if (!existsSync(path.join(next, '.next', 'BUILD_ID'))) throw new Error('The build finished without a result.')
      if (OS_NAME === 'mac') await refreshMacApp(home, next, version, env)
      await writeFile(path.join(next, '.ready'), version)
      await rm(prepareFailedFile(home), { force: true })
      state.state = 'ready'; state.step = undefined
      console.log(`[update] version ${version} is ready; it takes over on the next start`)
    } catch (e) {
      console.error(`[update] couldn’t prepare version ${version}:`, e)
      state.state = 'error'; state.errorFrom = 'prepare'
      state.error = `Couldn’t prepare version ${version}: ${firstLine(e)}`
      await writeFile(prepareFailedFile(home), JSON.stringify({ version, at: Date.now() } satisfies PrepareFailed))
        .catch(err => console.warn('[update] couldn’t note the failed version', err))
      await rm(next, { recursive: true, force: true }).catch(err => console.warn('[update] couldn’t remove app-next', err))
    } finally { state.preparing = false }
  })()
  return updateStatus()
}

/**
 * What the Mac app is built from in one version folder (its code, the scripts that build it and its icon), joined; a
 * missing file reads as empty, so it counts as changed. The paths are written out so the build traces only these.
 */
async function macAppSources(folder: string): Promise<string> {
  const read = (file: string) => readFile(file, 'utf8').catch(() => '')
  const parts = await Promise.all([
    read(path.join(folder, 'native/app.swift')),
    read(path.join(folder, 'scripts/mac/build-app.sh')),
    read(path.join(folder, 'scripts/mac/icon.mjs')),
    read(path.join(folder, 'assets/brand/kinomend-icon.svg')),
    read(path.join(folder, 'assets/brand/kinomend-icon-small.svg')),
  ])
  return parts.join('\0')
}

/**
 * On a Mac the app window comes from the new version too, rebuilt only if its code, build script or icon changed (a
 * failed rebuild keeps the old app). Elsewhere the window opener lives in the new version and needs nothing here. The
 * start scripts aren't touched here either: they put the running version's copies in place when an update takes over.
 */
async function refreshMacApp(home: string, next: string, version: string, env: NodeJS.ProcessEnv) {
  const [newApp, oldApp] = await Promise.all([macAppSources(next), macAppSources(path.join(home, 'app'))])
  if (newApp !== oldApp) {
    const { url, apps } = await installConfig(home)
    state.step = 'Updating the app window'
    await step('/bin/sh', [path.join(next, 'scripts/mac/build-app.sh'), next, apps, url, version], next, 10 * 60_000, { ...env, NODE: process.execPath })
  }
}

/** Restarts Kinomend so a prepared update takes over (launchd starts it again within a few seconds). */
export async function restartForUpdate(): Promise<void> {
  const home = installHome()
  if (!home || !existsSync(path.join(home, 'app-next', '.ready'))) throw new Error('No update is ready yet.')
  if (!(await studioIdle())) throw new Error('Something is being made, or Blender or ffmpeg is updating. Restart when it finishes.')
  console.log('[update] restarting so the update takes over')
  setTimeout(() => process.exit(0), 400).unref?.()
}

/** Writes the library's entry types the way versions before the rename read them. */
export async function renameJobsForOlder(): Promise<void> {
  await update<{ endpoint?: unknown }[]>('jobs.json', [], jobs => {
    for (const j of jobs) if (typeof j.endpoint === 'string') j.endpoint = legacyJobType(j.endpoint)
  })
}

/** Returns to the version before this one, on the next start (now). */
export async function goBack(): Promise<void> {
  const home = installHome()
  const prev = home ? await versionIn(path.join(home, 'app-prev')) : null
  if (!home || !prev || compareVersions(prev, appVersion()) >= 0) throw new Error('There is no earlier version to go back to.')
  if (!(await studioIdle())) throw new Error('Something is being made, or Blender or ffmpeg is updating. Try again when it finishes.')
  await rm(path.join(home, 'app-next'), { recursive: true, force: true })
  // A version from before the rename knows the studio's own library entries only by their older types.
  if (compareVersions(prev, LEGACY.renamedIn) < 0) await renameJobsForOlder()
  await writeFile(path.join(home, '.rollback'), '')
  console.log('[update] restarting to go back to the version before')
  setTimeout(() => process.exit(0), 400).unref?.()
}

/**
 * The background routine: a version that has run cleanly for two minutes is kept; new releases are prepared
 * while nothing is being made (unless turned off); a prepared one takes over overnight when the studio is idle.
 */
export async function keepAppCurrent(uptimeMs: number): Promise<void> {
  const home = installHome()
  if (!home) return
  if (uptimeMs > 2 * 60_000) await rm(path.join(home, '.just-updated'), { force: true })
  const settings = await getSettings()
  if (settings.appAutoUpdate === false) return
  const status = await checkForUpdate(false)
  const failed = await prepareFailed(home)
  const recentlyFailed = !!failed && failed.version === status.latest && Date.now() - failed.at < RETRY_FAILED_AFTER
  if (status.latest && status.latest !== status.skipped?.version && !recentlyFailed && status.state !== 'ready' && !state.preparing && await studioIdle()) {
    await prepareUpdate().catch(e => {
      console.error('[update] couldn’t start preparing the update:', e)
      state.state = 'error'; state.errorFrom = 'prepare'
      state.error = `Couldn’t prepare the update: ${firstLine(e)}`
    })
  }
  const hour = new Date().getHours()
  if (status.state === 'ready' && hour >= 3 && hour < 5 && await studioIdle()) {
    await restartForUpdate().catch(e => console.warn('[update] the overnight restart didn’t happen:', firstLine(e)))
  }
}
