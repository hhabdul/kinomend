import 'server-only'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import type { AssistantId } from '../../types'
import { APP_SLUG, LEGACY } from '../../brand'
import { startProgram } from '../platform'
import { DATA_DIR } from '../store'
import { binOf, defOf, toolEnv, TOOL_PATH } from './tools'

/**
 * One Director turn on a subscription other than ChatGPT. Claude Code streams JSON from `claude -p`;
 * Gemini, Copilot and Grok Build speak the Agent Client Protocol (JSON-RPC over stdin/stdout). Each
 * gets the studio's own MCP server, and only its tools are allowed: anything else the agent tries
 * (shell commands, file edits) is refused.
 */

export type TurnSink = {
  /** More of an assistant message; `id` stays the same for the whole message. */
  text(id: string, delta: string): void
  tool(id: string, name: string, status: 'running' | 'done' | 'failed', detail?: string): void
}
export type TurnOptions = { sessionId: string | null; prompt: string; system: string; model?: string | null; signal: AbortSignal; sink: TurnSink }

export const WORKSPACE = path.join(DATA_DIR, 'assistants', 'workspace')
const ROOT = process.cwd()

function mcpServer() {
  return {
    command: path.join(ROOT, 'node_modules', '.bin', 'tsx'), args: [path.join(ROOT, 'mcp', 'server.mts')],
    // The cost cap is enforced in code too, so a paid run never relies on the instructions alone.
    env: { KINOMEND_SOURCE: 'codex', KINOMEND_MAX_COST_USD: '1', PATH: TOOL_PATH, STUDIO_URL: process.env.STUDIO_URL ?? 'http://127.0.0.1:3777' },
  }
}

export class TurnError extends Error { constructor(message: string, readonly status = 502) { super(message) } }

/** The studio's own MCP tools: the only calls an agent may run without the person. */
const STUDIO_TOOLS = new Set(['studio_status', 'list_models', 'get_model', 'estimate_cost', 'generate', 'get_job', 'list_creations', 'view_creation', 'view_file', 'upload_media', 'edit_media', 'animate_image', 'upscale', 'enhance_prompt', 'organize_creation', 'collections', 'cancel_job', 'characters', 'set_daily_limit', 'editor_projects', 'editor_open', 'editor_create', 'editor_edit', 'editor_undo', 'editor_redo_quote', 'editor_redo', 'editor_takes', 'editor_take_action', 'editor_resize', 'editor_brand', 'editor_export', 'remember', 'preferences', 'forget', 'studio_window', 'music_edit', 'subtitles', 'long_video', 'action_shot_start', 'action_shot', 'action_shot_control', 'blender_skills'])
// MCP calls come as 'other' (some agents leave the kind out); shell, file and web kinds never pass.
const SAFE_KINDS = new Set(['other', 'read', 'search', 'think'])
// Only the server the studio starts itself (under its current name, with the file guard on) passes. A server under the
// older name can only be one the person configured, without the guard, so its calls ask first.
const TITLE_FORMATS = [new RegExp(`^mcp__${APP_SLUG}__([a-z_]+)$`), new RegExp(`^([a-z_]+) \\(${APP_SLUG} mcp server\\)$`), new RegExp(`^${APP_SLUG}(?:\\/|:|\\.|__|-)([a-z_]+)$`)]
// Tool names are shown without the server name, the older one included.
const NAMES = `(?:${APP_SLUG}|${LEGACY.slug})`

/**
 * Decided on the tool's own identity, never on its arguments: the kind must be an MCP-style kind and
 * the whole title must be one of the exact forms agents give MCP calls ("generate (kinomend MCP Server)",
 * "mcp__kinomend__generate", "kinomend/generate") naming one of the studio's tools. Any extra text fails.
 */
export function isStudioTool(call: { kind?: string; title?: string } | undefined): boolean {
  if (!call || typeof call.title !== 'string' || call.title.length > 80) return false
  if (call.kind !== undefined && !SAFE_KINDS.has(call.kind)) return false
  const title = call.title.trim().toLowerCase()
  return TITLE_FORMATS.some(f => { const m = f.exec(title); return !!m && STUDIO_TOOLS.has(m[1]) })
}

export async function runTurn(id: AssistantId, o: TurnOptions): Promise<{ sessionId: string | null }> {
  const d = defOf(id)
  const bin = d && binOf(d)
  if (!d || !bin) throw new TurnError(`${d?.name ?? 'That assistant'} isn’t installed. Install it in Settings > Subscriptions.`, 409)
  await fs.mkdir(WORKSPACE, { recursive: true })
  if (id === 'claude') return claudeTurn(bin, o)
  const args = id === 'gemini' ? ['--acp'] : id === 'copilot' ? ['--acp', '--stdio'] : path.basename(bin) === 'cursor-agent' ? ['acp'] : ['agent', 'stdio']
  return acpTurn(d.name, bin, args, o)
}

const short = (s: string) => s.replace(/^MCP error -?\d+:\s*/, '').split('\n')[0].slice(0, 240)
const toolName = (raw: string) => raw.replace(new RegExp(`^mcp__${NAMES}__`), '').replace(new RegExp(`^${NAMES}[_:/.]+`), '')

/** Kills the process when the turn is stopped, and always when it ends. */
function guard(child: ChildProcessWithoutNullStreams, signal: AbortSignal, onAbort?: () => void) {
  const stop = () => { onAbort?.(); setTimeout(() => child.kill('SIGTERM'), onAbort ? 3000 : 0).unref() }
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true })
  return () => { signal.removeEventListener('abort', stop); if (child.exitCode == null) child.kill('SIGTERM') }
}

// ---------- Claude Code ----------
type ClaudeEvent = {
  type: string; subtype?: string; session_id?: string; is_error?: boolean; result?: string
  event?: { type: string; index?: number; message?: { id?: string }; content_block?: { type: string }; delta?: { type: string; text?: string } }
  message?: { id?: string; content?: ({ type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string } | { type: 'tool_result'; tool_use_id: string; content?: string | { type: string; text?: string }[]; is_error?: boolean })[] }
}

async function claudeTurn(bin: string, o: TurnOptions): Promise<{ sessionId: string | null }> {
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--mcp-config', JSON.stringify({ mcpServers: { kinomend: mcpServer() } }), '--strict-mcp-config',
    '--allowedTools', 'mcp__kinomend__*', '--permission-prompts', 'none',
    '--append-system-prompt', o.system,
    ...(o.sessionId ? ['--resume', o.sessionId] : []), ...(o.model ? ['--model', o.model] : []),
  ]
  const child = startProgram(bin, args, { cwd: WORKSPACE, env: toolEnv() })
  const release = guard(child, o.signal)
  child.stdin.end(o.prompt)
  let sessionId = o.sessionId
  let msgId = 'm'
  const streamed = new Set<string>()
  const names = new Map<string, string>()
  let result: ClaudeEvent | null = null
  let stderr = ''
  child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-4000) })
  const lines = readline.createInterface({ input: child.stdout })
  try {
    for await (const line of lines) {
      let e: ClaudeEvent
      try { e = JSON.parse(line) as ClaudeEvent } catch { continue }
      if (e.session_id) sessionId = e.session_id
      if (e.type === 'stream_event' && e.event) {
        if (e.event.type === 'message_start') msgId = e.event.message?.id ?? `m${Date.now()}`
        else if (e.event.type === 'content_block_delta' && e.event.delta?.type === 'text_delta' && e.event.delta.text) {
          const key = `${msgId}-${e.event.index ?? 0}`
          streamed.add(msgId)
          o.sink.text(key, e.event.delta.text)
        }
      } else if (e.type === 'assistant' && e.message?.content) {
        e.message.content.forEach((b, i) => {
          if (b.type === 'tool_use') { names.set(b.id, toolName(b.name)); o.sink.tool(b.id, toolName(b.name), 'running') }
          // Only when nothing streamed (older versions without partial messages).
          else if (b.type === 'text' && b.text && !streamed.has(e.message!.id ?? '')) o.sink.text(`${e.message!.id}-${i}`, b.text)
        })
      } else if (e.type === 'user' && e.message?.content) {
        for (const b of e.message.content) {
          if (b.type !== 'tool_result') continue
          const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map(c => c.text ?? '').join('\n')
          o.sink.tool(b.tool_use_id, names.get(b.tool_use_id) ?? 'tool', b.is_error ? 'failed' : 'done', b.is_error ? short(text) : text.slice(0, 600))
        }
      } else if (e.type === 'result') result = e
    }
    await new Promise<void>(resolve => (child.exitCode != null ? resolve() : child.once('close', () => resolve())))
  } finally { release() }
  if (o.signal.aborted) return { sessionId }
  if (!result || result.is_error) {
    const why = result?.result || stderr.trim().split('\n').pop() || 'Claude stopped without an answer.'
    if (/log ?in|not logged|invalid api key|authenticat|OAuth/i.test(why)) throw new TurnError('Claude isn’t signed in. Sign in under Settings > Subscriptions, then send again.', 401)
    if (/usage limit|rate limit|limit reached/i.test(why)) throw new TurnError(`Your Claude plan’s limit is reached for now. ${short(why)}`, 429)
    throw new TurnError(`Claude: ${short(why)}`)
  }
  return { sessionId }
}

// ---------- Agent Client Protocol (Gemini, Copilot, Grok Build) ----------
type RpcMessage = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number; message: string } }
type Option = { optionId: string; kind: string }
type Update = { sessionUpdate: string; content?: { type: string; text?: string } | { type: string; content?: { type: string; text?: string } }[]; toolCallId?: string; title?: string; status?: string }

async function acpTurn(name: string, bin: string, args: string[], o: TurnOptions): Promise<{ sessionId: string | null }> {
  const child = startProgram(bin, args, { cwd: WORKSPACE, env: toolEnv() })
  let nextId = 1
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let sessionId: string | null = null
  let replaying = false
  let msg = `a${Date.now()}`
  let stderr = ''
  child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-4000) })
  const write = (m: RpcMessage) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(m)}\n`) }
  const call = <T,>(method: string, params: Record<string, unknown>): Promise<T> => new Promise<T>((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve: v => resolve(v as T), reject })
    write({ jsonrpc: '2.0', id, method, params })
  })
  const exited = new Promise<never>((_, reject) => child.once('close', code => {
    const err = new TurnError(`${name} stopped${code ? ` (exit ${code})` : ''}: ${short(stderr.trim().split('\n').pop() ?? '') || 'no answer'}`)
    for (const p of pending.values()) p.reject(err)
    reject(err)
  }))
  exited.catch(() => {})
  const release = guard(child, o.signal, () => { if (sessionId) write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }) })

  readline.createInterface({ input: child.stdout }).on('line', line => {
    let m: RpcMessage
    try { m = JSON.parse(line) as RpcMessage } catch { return }
    if (m.id != null && !m.method) {
      const p = pending.get(Number(m.id))
      pending.delete(Number(m.id))
      if (m.error) p?.reject(Object.assign(new TurnError(m.error.message), { code: m.error.code }))
      else p?.resolve(m.result)
      return
    }
    if (m.method === 'session/update' && !replaying) onUpdate((m.params as { update?: Update })?.update)
    else if (m.method === 'session/request_permission' && m.id != null) {
      // Only the studio's own tools are allowed; the agent's shell, file edits and the rest are refused.
      const p = m.params as { options?: Option[]; toolCall?: { kind?: string; title?: string } }
      const ours = isStudioTool(p.toolCall)
      const pick = (p.options ?? []).find(x => (ours ? /^allow/ : /^reject/).test(x.kind))
      write({ jsonrpc: '2.0', id: m.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } })
    } else if (m.id != null && m.method) write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'The studio doesn’t offer this.' } })
  })

  function onUpdate(u: Update | undefined) {
    if (!u) return
    if (u.sessionUpdate === 'agent_message_chunk' && u.content && !Array.isArray(u.content) && u.content.type === 'text' && u.content.text) o.sink.text(msg, u.content.text)
    else if (u.sessionUpdate === 'tool_call' && u.toolCallId) { msg = `a${Date.now()}`; o.sink.tool(u.toolCallId, toolName(u.title ?? 'tool'), u.status === 'failed' ? 'failed' : u.status === 'completed' ? 'done' : 'running') }
    else if (u.sessionUpdate === 'tool_call_update' && u.toolCallId && (u.status === 'completed' || u.status === 'failed')) {
      const text = Array.isArray(u.content) ? u.content.map(c => (c as { content?: { text?: string } }).content?.text ?? '').join('\n') : ''
      o.sink.tool(u.toolCallId, toolName(u.title ?? ''), u.status === 'failed' ? 'failed' : 'done', u.status === 'failed' ? short(text) : text.slice(0, 600))
    }
  }

  const mcp = mcpServer()
  const mcpServers = [{ name: 'kinomend', command: mcp.command, args: mcp.args, env: Object.entries(mcp.env).map(([k, v]) => ({ name: k, value: v })) }]
  try {
    const init = await Promise.race([call<{ agentCapabilities?: { loadSession?: boolean } }>('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }), exited])
    let fresh = true
    if (o.sessionId && init?.agentCapabilities?.loadSession) {
      replaying = true
      try { await Promise.race([call('session/load', { sessionId: o.sessionId, cwd: WORKSPACE, mcpServers }), exited]); sessionId = o.sessionId; fresh = false } catch { /* start over below */ }
      replaying = false
    }
    if (!sessionId) sessionId = (await Promise.race([call<{ sessionId: string }>('session/new', { cwd: WORKSPACE, mcpServers }), exited])).sessionId
    if (o.model) await Promise.race([call('session/set_model', { sessionId, modelId: o.model }), exited]).catch(() => {})
    // ACP has no system prompt, so a new session starts with the Director's brief.
    const text = fresh ? `<director_brief>\n${o.system}\n</director_brief>\n\n${o.prompt}` : o.prompt
    await Promise.race([call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }), exited])
  } catch (e) {
    if (o.signal.aborted) return { sessionId }
    const err = e as Error & { code?: number }
    // "Authentication required" means signed out; anything longer is the maker's own reason (plan, eligibility), worth showing as is.
    if (/^auth(entication)? required\.?$/i.test(err.message.trim())) throw new TurnError(`${name} isn’t signed in. Sign in under Settings > Subscriptions, then send again.`, 401)
    if (err.code === -32000) throw new TurnError(`${name} refused: ${err.message.split('\n')[0].slice(0, 300)}`, 403)
    throw e instanceof TurnError ? e : new TurnError(`${name}: ${short(err.message)}`)
  } finally { release() }
  return { sessionId }
}
