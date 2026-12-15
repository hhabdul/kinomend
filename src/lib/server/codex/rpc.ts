import 'server-only'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { findProgram, runProgram, searchPath, startProgram } from '../platform'

/**
 * One long-lived `codex app-server` process: Codex's own JSON-RPC interface (one JSON message per
 * line on stdin/stdout). It signs in with ChatGPT, lists the models your plan has right now, reports
 * usage limits and runs threads (image generation, the Director chat). Everything Codex does runs on
 * the person's ChatGPT subscription, never on an API key of ours.
 *
 * The process is shared by every request (kept on globalThis so dev reloads reuse it) and restarted
 * on the next call if it ever exits.
 */

const run = runProgram

/** Codex is a Node script; the studio's background service starts with a bare PATH, so the usual places are added. */
export const CODEX_PATH = searchPath()

export function codexBin(): string | null {
  if (process.env.CODEX_BIN && existsSync(process.env.CODEX_BIN)) return process.env.CODEX_BIN
  return findProgram('codex')
}

export const codexEnv = () => ({ ...process.env, PATH: CODEX_PATH })

export async function codexVersion(): Promise<string | null> {
  const bin = codexBin()
  if (!bin) return null
  try {
    const { stdout } = await run(bin, ['--version'], { env: codexEnv(), timeout: 15_000 })
    return stdout.match(/(\d+\.\d+\.\d+[\w.-]*)/)?.[1] ?? null
  } catch { return null }
}

export class CodexError extends Error { constructor(message: string, readonly status = 502, readonly code?: number) { super(message) } }

type Message = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } }
export type Notification = { method: string; params: Record<string, unknown> }
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
/** Answers Codex's own requests to us (approvals, questions). Return the result object. */
export type ServerRequestHandler = (method: string, params: Record<string, unknown>) => unknown

class Bridge {
  private proc: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private buf = ''
  private nextId = 1
  private pending = new Map<number, Pending>()
  private listeners = new Set<(n: Notification) => void>()
  private teardown: ((why: string) => void) | null = null
  stderrTail = ''
  startedAt = 0
  /** Turns Codex is working on right now, so an update never interrupts one. */
  readonly activeTurns = new Set<string>()
  serverRequests: ServerRequestHandler = defaultServerRequests

  /** Starts the process when it isn't running; resolves once Codex has answered `initialize`. */
  ensure(): Promise<void> {
    if (this.proc && this.ready) return this.ready
    const bin = codexBin()
    if (!bin) return Promise.reject(new CodexError('Codex isn’t installed on this Mac yet.', 424))
    const proc = startProgram(bin, ['app-server'], { env: codexEnv() })
    this.proc = proc
    this.buf = ''
    this.startedAt = Date.now()
    proc.stdout.setEncoding('utf8')
    // Output from a process that was already replaced (after an update) is ignored.
    proc.stdout.on('data', (chunk: string) => { if (this.proc === proc) this.onData(chunk) })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => { this.stderrTail = (this.stderrTail + chunk).slice(-4000) })
    const onGone = (why: string) => {
      if (this.proc !== proc) return
      this.proc = null
      this.ready = null
      const last = this.stderrTail.trim().split('\n').pop()?.slice(0, 200)
      if (why !== 'restarted' && this.stderrTail.trim()) console.error('[codex] app-server stopped:', why, '\n', this.stderrTail.slice(-2000))
      const reason = why === 'restarted' ? 'Codex restarted to update. Try again.' : `Codex stopped (${why}${last ? `: ${last}` : ''}). Try again.`
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new CodexError(reason, 503)) }
      this.pending.clear()
      this.activeTurns.clear()
      this.emit({ method: 'kinomend/bridgeExited', params: { why } })
    }
    this.teardown = onGone
    // Writing to a process that just died must end the bridge cleanly, not crash the studio.
    proc.stdin.on('error', e => onGone(`input closed: ${e.message}`))
    proc.on('exit', code => onGone(`exit ${code ?? '?'}`))
    proc.on('error', e => onGone(e.message))
    this.ready = (async () => {
      await this.request('initialize', { clientInfo: { name: 'kinomend', title: 'Kinomend', version: '1.1.0' }, capabilities: null }, 30_000, true)
      this.write({ method: 'initialized' })
    })()
    this.ready.catch(() => { if (this.proc === proc) { proc.kill(); this.proc = null; this.ready = null } })
    return this.ready
  }

  /** Stops the process (after an update, or to sign in fresh). The next call starts a new one. */
  restart() {
    const p = this.proc
    // The same clean-up as an unexpected exit: waiting calls fail now, and chats know to resume their thread.
    this.teardown?.('restarted')
    this.teardown = null
    p?.kill()
  }

  get running() { return !!this.proc }

  async call<T = unknown>(method: string, params: unknown = {}, timeoutMs = 60_000): Promise<T> {
    await this.ensure()
    return this.request<T>(method, params, timeoutMs)
  }

  private request<T>(method: string, params: unknown, timeoutMs: number, starting = false): Promise<T> {
    if (!this.proc) return Promise.reject(new CodexError('Codex isn’t running.', 503))
    void starting
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new CodexError(`Codex took too long to answer (${method}).`, 504))
      }, timeoutMs)
      this.pending.set(id, { resolve: v => resolve(v as T), reject, timer })
      this.write({ id, method, params })
    })
  }

  on(fn: (n: Notification) => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  private emit(n: Notification) {
    // A listener's bug never breaks the bridge, but it is logged so stuck chats can be traced.
    for (const fn of this.listeners) { try { fn(n) } catch (e) { console.error('[codex] listener failed on', n.method, e) } }
  }

  private write(msg: Message) {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }

  private onData(chunk: string) {
    this.buf += chunk
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      let msg: Message
      try { msg = JSON.parse(line) } catch { console.error('[codex] unreadable line from app-server:', line.slice(0, 200)); continue }
      if (msg.id != null && msg.method) { void this.answer(msg); continue }
      if (msg.id != null) {
        const p = this.pending.get(Number(msg.id))
        if (!p) continue
        this.pending.delete(Number(msg.id))
        clearTimeout(p.timer)
        if (msg.error) p.reject(new CodexError(msg.error.message || 'Codex returned an error.', 502, msg.error.code))
        else p.resolve(msg.result)
        continue
      }
      if (!msg.method) continue
      const params = (msg.params ?? {}) as Record<string, unknown>
      const turnId = (params.turn as { id?: string } | undefined)?.id
      if (msg.method === 'turn/started' && turnId) this.activeTurns.add(turnId)
      if (msg.method === 'turn/completed' && turnId) this.activeTurns.delete(turnId)
      this.emit({ method: msg.method, params })
    }
  }

  /** Codex asking us something (an approval, a question). Unknown requests are declined, never left hanging. */
  private async answer(msg: Message) {
    try {
      const result = await this.serverRequests(String(msg.method), (msg.params ?? {}) as Record<string, unknown>)
      if (result === undefined) this.write({ id: msg.id, error: { code: -32601, message: 'Kinomend does not handle this request.' } })
      else this.write({ id: msg.id, result })
    } catch (e) {
      this.write({ id: msg.id, error: { code: -32000, message: (e as Error).message } })
    }
  }
}

/**
 * Kinomend's threads run with approvals off inside a sandbox, so Codex rarely asks. When it does,
 * anything that would reach outside the run's own folder is declined.
 */
function defaultServerRequests(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval': case 'execCommandApproval': return { decision: 'decline' }
    case 'item/fileChange/requestApproval': case 'applyPatchApproval': return { decision: 'decline' }
    case 'mcpServer/elicitation/request': return { action: 'decline', content: null, _meta: null }
    case 'item/tool/requestUserInput': return { answers: {} }
    default: return undefined
  }
}

const g = globalThis as unknown as { __codexBridge?: Bridge }
export const codex: Bridge = (g.__codexBridge ??= new Bridge())
