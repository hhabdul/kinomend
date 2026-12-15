import 'server-only'
import { pictureCounts } from './pictureLedger'
import { picturePause } from './pictureLimit'
import { mergeLimits } from '@/lib/plan'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { CodexLimits, CodexModel, CodexStatus, CodexWindow } from '../../types'
import { getSettings } from '../store'
import { findProgram, runProgram, searchDirs } from '../platform'
import { codex, codexBin, codexEnv, CodexError, codexVersion, type Notification } from './rpc'

/**
 * The ChatGPT side of Codex: who is signed in, the models their plan has today, how much of the
 * plan's Codex allowance is used, and keeping Codex itself up to date. Nothing here is hard-coded:
 * models and limits come from Codex every time, so new models show up the day OpenAI ships them.
 */

const run = runProgram

type Account = { type: string; email?: string | null; planType?: string | null }
type Login = NonNullable<CodexStatus['login']>
type State = {
  login: Login | null
  limits: CodexLimits | null
  limitsAt: number
  models: CodexModel[]
  modelsAt: number
  version: string | null
  latest: string | null
  checkedAt: number
  updating: boolean
  updateError: string | null
  /** Whether this account's image tool makes animated loops (OpenAI is still rolling them out). */
  gifLoops: boolean | null
  wired: boolean
}

const g = globalThis as unknown as { __codexState?: State }
const state: State = (g.__codexState ??= {
  login: null, limits: null, limitsAt: 0, models: [], modelsAt: 0, version: null, latest: null, checkedAt: 0,
  updating: false, updateError: null, gifLoops: null, wired: false,
})

/** Listen once for sign-in results and usage updates Codex pushes on its own. */
function wire() {
  if (state.wired) return
  state.wired = true
  codex.on((n: Notification) => {
    if (n.method === 'account/login/completed') {
      const p = n.params as { loginId?: string | null; success?: boolean; error?: string | null }
      if (state.login && (!p.loginId || p.loginId === state.login.id)) {
        state.login = { ...state.login, done: true, success: !!p.success, error: p.success ? null : (p.error || 'Sign-in didn’t finish. Try again.') }
      }
      state.modelsAt = 0
      state.limitsAt = 0
      forgetSignedIn()
    }
    if (n.method === 'account/rateLimits/updated') {
      const snap = (n.params as { rateLimits?: RateSnap }).rateLimits
      // A rolling update: merged into the last full read, which still runs on its own schedule (only a full read
      // says whether the plan is allowed again).
      if (snap) state.limits = mergeLimits(state.limits, toLimits(snap, null))
    }
  })
}

type RateWindow = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null
type RateSnap = { primary: RateWindow; secondary: RateWindow; credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null; rateLimitReachedType: string | null; planType?: string | null }

const win = (w: RateWindow): CodexWindow | null => w ? { usedPercent: Math.round(w.usedPercent), minutes: w.windowDurationMins, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null } : null
function toLimits(s: RateSnap, allowed: boolean | null): CodexLimits {
  return {
    fiveHour: win(s.primary), week: win(s.secondary),
    credits: s.credits?.unlimited ? 'unlimited' : s.credits?.hasCredits ? s.credits.balance : null,
    reached: s.rateLimitReachedType, allowed,
  }
}

export async function account(): Promise<{ account: Account | null; requiresOpenaiAuth: boolean }> {
  wire()
  return codex.call('account/read', { refreshToken: false }, 30_000)
}

export async function limits(fresh = false): Promise<CodexLimits | null> {
  wire()
  if (!fresh && state.limits && Date.now() - state.limitsAt < 60_000) return state.limits
  const r = await codex.call<{ rateLimits: RateSnap; ordinaryUsageAllowed: boolean | null }>('account/rateLimits/read', {}, 30_000)
  state.limits = toLimits(r.rateLimits, r.ordinaryUsageAllowed)
  state.limitsAt = Date.now()
  return state.limits
}

type RawModel = { id: string; model: string; displayName: string; description: string; hidden: boolean; isDefault: boolean; inputModalities: string[]; supportedReasoningEfforts: { reasoningEffort: string }[]; defaultReasoningEffort: string }

/** The models this ChatGPT plan can use right now, straight from Codex (refreshed every 10 minutes). */
export async function models(fresh = false): Promise<CodexModel[]> {
  wire()
  if (!fresh && state.models.length && Date.now() - state.modelsAt < 10 * 60_000) return state.models
  const out: RawModel[] = []
  let cursor: string | null = null
  for (let page = 0; page < 10; page++) {
    const r: { data: RawModel[]; nextCursor: string | null } = await codex.call('model/list', { includeHidden: false, cursor, limit: 100 }, 30_000)
    out.push(...r.data)
    if (!r.nextCursor) break
    cursor = r.nextCursor
  }
  state.models = out.filter(m => !m.hidden).map(m => ({
    id: m.model || m.id, name: m.displayName, description: m.description, isDefault: m.isDefault,
    efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort), defaultEffort: m.defaultReasoningEffort,
    images: m.inputModalities.includes('image'),
  }))
  state.modelsAt = Date.now()
  return state.models
}

export async function defaultModel(): Promise<string | undefined> {
  const list = await models().catch(() => [])
  return (list.find(m => m.isDefault) ?? list[0])?.id
}

export function noteGifLoops(available: boolean) { state.gifLoops = available }
export const gifLoops = () => state.gifLoops

const gs = globalThis as unknown as { __codexSignedIn?: { at: number; value: boolean; reachable: boolean }; __codexLastSignedIn?: boolean }
/** Whether a ChatGPT account is signed in to Codex, cached for 30 s (Settings asks often). Never starts a sign-in. */
export async function signedIn(): Promise<boolean> {
  if (!codexBin()) return false
  if (gs.__codexSignedIn && Date.now() - gs.__codexSignedIn.at < 30_000) return gs.__codexSignedIn.value
  let reachable = true
  const value = await account().then(a => a.account?.type === 'chatgpt', () => { reachable = false; return false })
  gs.__codexSignedIn = { at: Date.now(), value, reachable }
  if (reachable) gs.__codexLastSignedIn = value
  return value
}

/**
 * Whether work should go to the ChatGPT plan: signed in, or signed in when last asked and Codex can't be reached
 * just now (it restarts after an update). A passing blip then fails the run with its real reason instead of
 * quietly sending the work to something charged per run.
 */
export async function onPlan(): Promise<boolean> {
  if (await signedIn()) return true
  return gs.__codexSignedIn?.reachable === false && gs.__codexLastSignedIn === true
}
export function forgetSignedIn() { gs.__codexSignedIn = undefined }

// ---------- Sign in ----------
export async function startLogin(method: 'browser' | 'device'): Promise<Login> {
  wire()
  if (state.login && !state.login.done) await cancelLogin().catch(() => {})
  const r = await codex.call<{ type: string; loginId: string; authUrl?: string; verificationUrl?: string; userCode?: string }>(
    'account/login/start', method === 'device' ? { type: 'chatgptDeviceCode' } : { type: 'chatgpt' }, 30_000)
  state.login = { id: r.loginId, method, authUrl: r.authUrl, verificationUrl: r.verificationUrl, userCode: r.userCode, startedAt: Date.now(), done: false, success: false, error: null }
  return state.login
}

export async function cancelLogin() {
  const l = state.login
  state.login = null
  if (l && !l.done) await codex.call('account/login/cancel', { loginId: l.id }, 15_000).catch(() => {})
}

export async function logout() {
  await codex.call('account/logout', {}, 30_000)
  forgetSignedIn()
  state.limits = null
  state.models = []
  state.login = null
}

// ---------- Staying up to date ----------
const REGISTRY = 'https://registry.npmjs.org/@openai/codex/latest'
const SIX_HOURS = 6 * 3600_000

const newer = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}

export async function checkVersion(force = false) {
  if (!force && Date.now() - state.checkedAt < SIX_HOURS && state.version) return
  state.checkedAt = Date.now()
  state.version = await codexVersion()
  try {
    const res = await fetch(REGISTRY, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    if (res.ok) state.latest = ((await res.json()) as { version?: string }).version ?? state.latest
  } catch { /* offline: try again next time */ }
}

export const updateAvailable = () => !!(state.version && state.latest && newer(state.latest, state.version))

/**
 * npm installs live under …/lib/node_modules/@openai/codex (macOS, Linux) or beside codex.cmd in …\\npm\\node_modules
 * (Windows), and update with npm; Homebrew casks and others update themselves.
 */
function installCommand(): [string, string[]] {
  const npmArgs = ['install', '-g', '@openai/codex@latest']
  const npm = () => findProgram('npm', searchDirs([path.dirname(process.execPath)])) ?? 'npm'
  const bin = codexBin()
  if (!bin) return [npm(), npmArgs]
  let real = ''
  try { real = realpathSync(bin) } catch { /* keep '' */ }
  const at = real.indexOf(`${path.sep}lib${path.sep}node_modules${path.sep}@openai${path.sep}codex`)
  if (at > 0) return [path.join(real.slice(0, at), 'bin', 'npm'), npmArgs]
  if (existsSync(path.join(path.dirname(bin), 'node_modules', '@openai', 'codex'))) return [npm(), npmArgs]
  return [bin, ['update']]
}

/** Installs Codex (first run) or brings it to the newest version, then restarts the bridge on it. */
export async function update(): Promise<void> {
  if (state.updating) return
  state.updating = true
  state.updateError = null
  try {
    const [cmd, args] = installCommand()
    await run(cmd, args, { env: codexEnv(), timeout: 5 * 60_000 })
    // The old process keeps the old binary; the next call starts the new one.
    if (!codex.activeTurns.size) codex.restart()
    state.models = []
    await checkVersion(true)
  } catch (e) {
    state.updateError = `Couldn’t update Codex: ${(e as Error).message.split('\n')[0]}`
    throw new CodexError(state.updateError, 502)
  } finally {
    state.updating = false
  }
}

/** Updates in the background when it's on (it is unless turned off) and nothing is running. */
async function autoUpdate() {
  if ((await getSettings()).codexAutoUpdate === false) return
  await checkVersion()
  if (updateAvailable() && !codex.activeTurns.size && !state.updating) await update().catch(() => {})
}

// ---------- Everything the UI needs, in one call ----------
export async function status(opts: { fresh?: boolean } = {}): Promise<CodexStatus> {
  const settings = await getSettings()
  await checkVersion(opts.fresh).catch(() => {})
  void autoUpdate()
  const base: CodexStatus = {
    installed: !!codexBin(), version: state.version, latest: state.latest, updateAvailable: updateAvailable(),
    updating: state.updating, updateError: state.updateError, autoUpdate: settings.codexAutoUpdate !== false,
    signedIn: false, email: null, plan: null, login: state.login, limits: null, models: [], gifLoops: state.gifLoops, error: null,
  }
  if (!base.installed) return base
  try {
    const a = await account()
    const signedIn = a.account?.type === 'chatgpt'
    Object.assign(base, { signedIn, email: a.account?.email ?? null, plan: a.account?.planType ?? null })
    if (signedIn) {
      const [l, m] = await Promise.allSettled([limits(opts.fresh), models(opts.fresh)])
      base.limits = l.status === 'fulfilled' ? l.value : null
      base.models = m.status === 'fulfilled' ? m.value : []
      if (state.login?.done) state.login = null
    } else if (a.account?.type === 'apiKey') {
      base.error = 'Codex is signed in with an API key. Sign in with ChatGPT to use your plan instead.'
    }
  } catch (e) {
    base.error = (e as Error).message
  }
  base.login = state.login
  const pause = picturePause()
  base.picturesPausedUntil = pause?.until ?? null
  base.picturesPauseGuessed = pause ? !pause.known : undefined
  if (base.signedIn) base.picturesToday = (await pictureCounts().catch(() => null))?.today
  return base
}
