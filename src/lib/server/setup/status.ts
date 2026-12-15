import 'server-only'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_SLUG, LEGACY } from '../../brand'
import { toolEnv, which } from '../assistants/tools'
import { commandLine, installHint, OS_NAME, runProgram, type OS, type ProgramError } from '../platform'
import { getSettings } from '../store'
import { toolUpdates } from './tools'
import type { AIConnection, MacSetup } from '@/lib/types'

/** This copy of Kinomend's version, from package.json. */
export function appVersion(root = process.cwd()): string {
  try { return (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0' } catch { return '0.0.0' }
}

/** How an AI on this computer adds Kinomend's tools: one command each for Claude Code and Codex. */
export function mcpCommands(root = process.cwd(), osName: OS = OS_NAME): MacSetup['mcp'] {
  const p = osName === 'windows' ? path.win32 : path.posix
  const tsx = p.join(root, 'node_modules', '.bin', osName === 'windows' ? 'tsx.cmd' : 'tsx')
  const run = commandLine([tsx, p.join(root, 'mcp', 'server.mts')], osName)
  return { claude: `claude mcp add ${APP_SLUG} --scope user -- ${run}`, codex: `codex mcp add ${APP_SLUG} -- ${run}` }
}

/** Reads an AI app's answer to "mcp get kinomend": found (exit 0), not found (any other exit), or no answer. */
export function connectionFrom(result: { ok: true } | { ok: false; error: ProgramError }): AIConnection {
  if (result.ok) return 'connected'
  const e = result.error
  return typeof e.code === 'number' && !e.killed ? 'not-connected' : 'unknown'
}

const AI_TTL = 30_000
const ai = ((globalThis as unknown as { __aiConnections?: Map<string, { at: number; value: Promise<AIConnection> }> }).__aiConnections ??= new Map())

/**
 * Whether Claude Code or Codex already has Kinomend's tools, asked of the app itself (cached for 30 seconds). Connections
 * made by older versions have the older name (LEGACY.slug), and they still work, so either name counts.
 */
function aiConnection(bin: 'claude' | 'codex', fresh: boolean): Promise<AIConnection> {
  const hit = ai.get(bin)
  if (!fresh && hit && Date.now() - hit.at < AI_TTL) return hit.value
  const file = which(bin)
  const ask = (exe: string, name: string) => runProgram(exe, ['mcp', 'get', name], { env: toolEnv(), cwd: os.homedir(), timeout: 10_000 }).then(
    () => connectionFrom({ ok: true }),
    (error: ProgramError) => {
      const state = connectionFrom({ ok: false, error })
      if (state === 'unknown') console.error(`Couldn’t ask ${bin} whether Kinomend is connected (as ${name})`, error)
      return state
    })
  const value: Promise<AIConnection> = !file ? Promise.resolve('not-installed')
    : ask(file, APP_SLUG).then(state => state === 'not-connected' ? ask(file, LEGACY.slug) : state)
  ai.set(bin, { at: Date.now(), value })
  return value
}

/** What this computer has for Kinomend: the version, its tools and their updates, and how to connect an AI. */
export async function macSetup(fresh = false): Promise<MacSetup> {
  const [tools, settings, claude, codex] = await Promise.all([toolUpdates(fresh), getSettings(), aiConnection('claude', fresh), aiConnection('codex', fresh)])
  return {
    os: OS_NAME, version: appVersion(), ffmpeg: !!which('ffmpeg'), ffmpegInstall: installHint('ffmpeg'),
    tools, autoUpdate: settings.toolsAutoUpdate !== false, mcp: mcpCommands(), ai: { claude, codex },
  }
}
