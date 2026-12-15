import 'server-only'
import { existsSync, promises as fs, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AssistantId, AssistantStatus } from '../../types'
import { commandLine, findProgram, OS_NAME, openTerminal as openSystemTerminal, runProgram, searchDirs, withoutEnv } from '../platform'
import { getSettings } from '../store'

/**
 * The other subscriptions (Claude, Gemini, GitHub Copilot, Grok Build) run through their makers'
 * own, unmodified command-line tools, signed in by the user in Terminal. The studio never reads
 * or stores their sign-in tokens; it only asks each tool whether it is signed in, runs it, and
 * keeps it up to date. ChatGPT lives in ../codex, which predates this and has its own sign-in flow.
 */

const run = runProgram
const HOME = os.homedir()

/** A background service starts with a bare PATH, so the usual install places (and these tools' own) are added. */
const TOOL_DIRS = searchDirs([path.join(HOME, '.grok', 'bin'), path.join(HOME, '.copilot', 'bin')])
export const TOOL_PATH = TOOL_DIRS.join(path.delimiter)

/** The environment each tool runs in. An Anthropic API key would make Claude bill the key instead of the plan. */
export function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: TOOL_PATH }
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN
  return env
}

export function which(name: string): string | null {
  return findProgram(name, TOOL_DIRS)
}

type Def = {
  id: Exclude<AssistantId, 'chatgpt'>
  name: string
  plans: string
  bins: string[]
  /** npm package, for the newest version and npm installs. */
  pkg: string | null
  /** Homebrew formula or cask name, when it's installed that way. */
  brew: string | null
  /** The maker's own installer, run in Terminal, for tools that aren't on npm. */
  terminalInstall?: string
  loginArgs: string[]
  models: { id: string; label: string }[]
}

export const DEFS: Def[] = [
  { id: 'claude', name: 'Claude', plans: 'Claude Pro or Max', bins: ['claude'], pkg: '@anthropic-ai/claude-code', brew: 'claude-code', loginArgs: ['auth', 'login'],
    models: [{ id: '', label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }] },
  { id: 'gemini', name: 'Gemini', plans: 'Google AI Pro or Ultra', bins: ['gemini'], pkg: '@google/gemini-cli', brew: 'gemini-cli', loginArgs: [],
    models: [{ id: '', label: 'Auto' }, { id: 'pro', label: 'Pro' }, { id: 'flash', label: 'Flash' }, { id: 'flash-lite', label: 'Flash Lite' }] },
  { id: 'copilot', name: 'GitHub Copilot', plans: 'Copilot Pro, Pro+, Business or Enterprise', bins: ['copilot'], pkg: '@github/copilot', brew: 'copilot-cli', loginArgs: ['login'],
    models: [{ id: '', label: 'Auto' }] },
  // Cursor's command-line agent became Grok Build: cursor.com/docs now forwards to docs.grok.com/build.
  { id: 'grok', name: 'Grok Build (was Cursor CLI)', plans: 'Your X subscription', bins: ['grok', 'cursor-agent'], pkg: null, brew: null,
    terminalInstall: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', loginArgs: ['login'], models: [{ id: '', label: 'Default' }] },
]
export const defOf = (id: AssistantId) => DEFS.find(d => d.id === id)

type State = { checkedAt: number; latest: Record<string, string | null>; version: Record<string, string | null>; signed: Record<string, { at: number; signedIn: boolean | null; account: string | null }>; busy: Record<string, 'install' | 'update' | null>; error: Record<string, string | null>; autoAt: number }
const state: State = ((globalThis as unknown as { __assistants?: State }).__assistants ??= { checkedAt: 0, latest: {}, version: {}, signed: {}, busy: {}, error: {}, autoAt: 0 })

export const binOf = (d: Def) => d.bins.map(which).find(Boolean) ?? null

async function versionOf(d: Def): Promise<string | null> {
  const bin = binOf(d)
  if (!bin) return null
  try {
    const { stdout } = await run(bin, ['--version'], { env: toolEnv(), timeout: 20_000 })
    return stdout.match(/(\d+\.\d+\.\d+[\w.-]*)/)?.[1] ?? null
  } catch { return null }
}

async function latestOf(d: Def): Promise<string | null> {
  if (!d.pkg) return null
  try {
    const res = await fetch(`https://registry.npmjs.org/${d.pkg}/latest`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    return res.ok ? ((await res.json()) as { version?: string }).version ?? null : null
  } catch { return state.latest[d.id] ?? null }
}

export const newer = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}

const readJson = async <T,>(file: string): Promise<T | null> => { try { return JSON.parse(await fs.readFile(file, 'utf8')) as T } catch { return null } }

/** Asks each tool whether it's signed in, without touching its tokens. Cached for a minute. */
async function signedInOf(d: Def, fresh: boolean): Promise<{ signedIn: boolean | null; account: string | null }> {
  const cached = state.signed[d.id]
  if (!fresh && cached && Date.now() - cached.at < 60_000) return cached
  const bin = binOf(d)
  let out: { signedIn: boolean | null; account: string | null } = { signedIn: false, account: null }
  if (bin) {
    if (d.id === 'claude') {
      try {
        const { stdout } = await run(bin, ['auth', 'status'], { env: toolEnv(), timeout: 20_000 })
        const s = JSON.parse(stdout) as { loggedIn?: boolean; authMethod?: string; email?: string; subscriptionType?: string }
        out = { signedIn: !!s.loggedIn && s.authMethod !== 'api_key', account: s.email ?? (s.subscriptionType ? `${s.subscriptionType} plan` : null) }
      } catch (e) {
        // "Not signed in" exits 1 with the same JSON on stdout.
        const stdout = (e as { stdout?: string }).stdout
        try { out = { signedIn: !!JSON.parse(stdout ?? '').loggedIn, account: null } } catch { out = { signedIn: null, account: null } }
      }
    } else if (d.id === 'gemini') {
      const home = process.env.GEMINI_CLI_HOME ?? path.join(HOME, '.gemini')
      const settings = await readJson<{ security?: { auth?: { selectedType?: string } } }>(path.join(home, 'settings.json'))
      const accounts = await readJson<{ active?: string | null }>(path.join(home, 'google_accounts.json'))
      const type = settings?.security?.auth?.selectedType
      out = { signedIn: existsSync(path.join(home, 'oauth_creds.json')) && (!type || type.startsWith('oauth')), account: accounts?.active ?? null }
    } else if (d.id === 'copilot') {
      const cfg = await readJson<{ last_logged_in_user?: { login?: string }; logged_in_users?: { login?: string }[] }>(path.join(HOME, '.copilot', 'config.json'))
      const login = cfg?.last_logged_in_user?.login ?? cfg?.logged_in_users?.[0]?.login ?? null
      out = { signedIn: login ? true : process.env.COPILOT_GITHUB_TOKEN ? null : false, account: login }
    } else {
      // Grok Build has no status command; listing models works only when signed in.
      try { await run(bin, ['models'], { env: toolEnv(), timeout: 20_000 }); out = { signedIn: true, account: null } } catch { out = { signedIn: false, account: null } }
    }
  }
  state.signed[d.id] = { ...out, at: Date.now() }
  return out
}

export const forgetSignedIn = (id: AssistantId) => { delete state.signed[id] }

/** The last Director turn's outcome: a refusal (plan, eligibility, sign-in) shows on the assistant's row until a turn works. */
export function noteTurn(id: AssistantId, problem: string | null) {
  state.error[id] = problem
  if (problem) forgetSignedIn(id)
}

async function autoUpdateOn(id: AssistantId) { return (await getSettings()).assistantAutoUpdate?.[id] !== false }

export async function toolStatus(d: Def, opts: { fresh?: boolean } = {}): Promise<AssistantStatus> {
  if (opts.fresh || Date.now() - state.checkedAt > 6 * 3600_000 || !(d.id in state.version)) {
    const [v, l] = await Promise.all([versionOf(d), latestOf(d)])
    state.version[d.id] = v
    state.latest[d.id] = l
    if (opts.fresh || Date.now() - state.checkedAt > 6 * 3600_000) state.checkedAt = Date.now()
  }
  const version = state.version[d.id] ?? null
  const latest = state.latest[d.id] ?? null
  const installed = !!binOf(d)
  const { signedIn, account } = installed ? await signedInOf(d, !!opts.fresh) : { signedIn: false, account: null }
  return {
    id: d.id, name: d.name, plans: d.plans, installed, version, latest,
    updateAvailable: installed && !!version && !!latest && newer(latest, version),
    busy: state.busy[d.id] ?? null, autoUpdate: await autoUpdateOn(d.id), signedIn, account,
    models: d.models, installInTerminal: !!d.terminalInstall, error: state.error[d.id] ?? null,
  }
}

/** How to install or update: npm next to an npm install, Homebrew for a Homebrew one, otherwise the tool's own updater. */
function upgradeCommand(d: Def, installing: boolean): [string, string[]] | null {
  const bin = binOf(d)
  let real = ''
  try { real = bin ? realpathSync(bin) : '' } catch { /* keep '' */ }
  // An npm install: …/lib/node_modules/<pkg> on macOS and Linux, a launcher next to node_modules\<pkg> on Windows.
  const npmAt = real.indexOf(`${path.sep}lib${path.sep}node_modules${path.sep}`)
  const npmWin = OS_NAME === 'windows' && !!bin && !!d.pkg && existsSync(path.join(path.dirname(bin), 'node_modules', ...d.pkg.split('/')))
  const npm = npmAt > 0 && existsSync(path.join(real.slice(0, npmAt), 'bin', 'npm')) ? path.join(real.slice(0, npmAt), 'bin', 'npm') : which('npm')
  if (d.pkg && (installing ? !d.terminalInstall : npmAt > 0 || npmWin) && npm) return [npm, ['install', '-g', `${d.pkg}@latest`]]
  if (!installing && bin && real.includes(`${path.sep}Cellar${path.sep}`) && d.brew) return [which('brew') ?? 'brew', ['upgrade', d.brew]]
  if (!installing && bin) return [bin, ['update']]
  return null
}

export class ToolError extends Error { constructor(message: string, readonly status = 502) { super(message) } }

const firstLine = (e: unknown) => {
  const x = e as { stderr?: string; message?: string }
  return (x.stderr?.trim().split('\n').filter(Boolean).pop() ?? x.message ?? 'unknown error').slice(0, 240)
}

/** Installs (or updates) in the background; the status shows it running, then the result. */
export function installOrUpdate(id: AssistantId, which: 'install' | 'update'): void {
  const d = defOf(id)
  if (!d) throw new ToolError('Unknown assistant.', 404)
  if (state.busy[id]) return
  if (which === 'install' && d.terminalInstall) {
    // These installers are shell scripts; Windows gets the maker's own instructions instead.
    if (OS_NAME === 'windows') throw new ToolError(`Install ${d.name} with the steps on its website, then press Check again.`, 409)
    openTerminal(d.terminalInstall)
    return
  }
  const cmd = upgradeCommand(d, which === 'install')
  if (!cmd) throw new ToolError(`Install ${d.name} first.`, 409)
  state.busy[id] = which
  state.error[id] = null
  run(cmd[0], cmd[1], { env: toolEnv(), timeout: 10 * 60_000 })
    .then(() => { state.checkedAt = 0; delete state.version[id] })
    .catch(e => { state.error[id] = `Couldn’t ${which} ${d.name}: ${firstLine(e)}` ; console.error(`[assistants] ${which} ${id}`, e) })
    .finally(() => { state.busy[id] = null; forgetSignedIn(id) })
}

/** Background updates for tools with auto-update on, at most every six hours. `idle` says no turn is running on it. */
export async function autoUpdate(idle: (id: AssistantId) => boolean) {
  if (Date.now() - state.autoAt < 6 * 3600_000) return
  state.autoAt = Date.now()
  for (const d of DEFS) {
    if (!binOf(d) || !(await autoUpdateOn(d.id)) || !idle(d.id)) continue
    const s = await toolStatus(d)
    if (s.updateAvailable) installOrUpdate(d.id, 'update')
  }
}

/** Opens a terminal window running `command`, for sign-ins and installers that need the user at the keyboard. */
export function openTerminal(command: string) {
  if (!openSystemTerminal(command, TOOL_PATH)) throw new ToolError(`Run this in a terminal: ${command}`, 409)
}

/** Sign-in happens in the maker's own flow, in Terminal, so the studio never sees the password or token. */
export function login(id: AssistantId) {
  const d = defOf(id)
  if (!d) throw new ToolError('Unknown assistant.', 404)
  const bin = binOf(d)
  if (!bin) throw new ToolError(`Install ${d.name} first.`, 409)
  forgetSignedIn(id)
  // Claude bills an API key over the plan when one is set, so the window signs in without it.
  const command = commandLine([bin, ...d.loginArgs])
  openTerminal(id === 'claude' ? withoutEnv(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'], command) : command)
}

export async function logout(id: AssistantId) {
  const d = defOf(id)
  const bin = d && binOf(d)
  if (!d || !bin) return
  forgetSignedIn(id)
  const args = id === 'claude' ? ['auth', 'logout'] : id === 'copilot' || id === 'grok' ? ['logout'] : null
  if (!args) throw new ToolError(`Sign out of ${d.name} from its own window: run gemini, then /auth.`, 409)
  await run(bin, args, { env: toolEnv(), timeout: 30_000 }).catch(e => { throw new ToolError(`Couldn’t sign out: ${firstLine(e)}`) })
}
