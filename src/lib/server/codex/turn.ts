import 'server-only'
import { recordImageItem } from './pictureLedger'
import { codex, CodexError, type Notification } from './rpc'

/**
 * One Codex turn from start to finish: start a thread, send the input, collect every item as it
 * completes, and resolve when the turn ends. Used by media runs (one throwaway thread each); the
 * Director chat keeps its threads and streams instead (chat.ts).
 */

export type Item = { type: string; id: string; [k: string]: unknown }
export type ImageItem = Item & { type: 'imageGeneration'; status: string; savedPath?: string; result?: string; revisedPrompt?: string | null; failure?: unknown }
export type UserInput =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'localImage'; path: string }

export type TurnOptions = {
  cwd: string
  model?: string
  effort?: string
  sandbox: 'read-only' | 'workspace-write'
  developerInstructions: string
  input: UserInput[]
  outputSchema?: unknown
  config?: Record<string, unknown>
  /** Called for every completed item, in order. */
  onItem?: (item: Item) => void
  signal?: AbortSignal
  timeoutMs?: number
}

export type TurnResult = { items: Item[]; images: ImageItem[]; final: string; status: string; error: string | null }

export const text = (t: string): UserInput => ({ type: 'text', text: t, text_elements: [] })

export async function runTurn(o: TurnOptions): Promise<TurnResult> {
  const items: Item[] = []
  let threadId = ''
  let turnId = ''
  let ended = false
  let resolveDone!: (r: { status: string; error: string | null }) => void
  const done = new Promise<{ status: string; error: string | null }>(r => (resolveDone = r))
  const finished = (r: { status: string; error: string | null }) => { ended = true; resolveDone(r) }
  const off = codex.on((n: Notification) => {
    const p = n.params as { threadId?: string; item?: Item; turn?: { id: string; status: string; error?: { message?: string } | null } }
    if (!threadId || p.threadId !== threadId) return
    if (n.method === 'item/completed' && p.item) { items.push(p.item); recordImageItem(p.item, 'run'); o.onItem?.(p.item) }
    if (n.method === 'turn/completed' && p.turn) finished({ status: p.turn.status, error: p.turn.error?.message ?? null })
    // willRetry means Codex is trying again by itself: only a final error ends the run.
    if (n.method === 'error' && !(n.params as { willRetry?: boolean }).willRetry) finished({ status: 'failed', error: String((n.params as { error?: { message?: string } }).error?.message ?? 'Codex reported an error.') })
  })
  const gone = codex.on(n => { if (n.method === 'kinomend/bridgeExited') finished({ status: 'failed', error: 'Codex stopped in the middle of this run.' }) })
  const onAbort = () => { if (threadId && turnId) void codex.call('turn/interrupt', { threadId, turnId }, 15_000).catch(() => {}); finished({ status: 'interrupted', error: 'Canceled.' }) }
  o.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    if (threadId && turnId) void codex.call('turn/interrupt', { threadId, turnId }, 15_000).catch(() => {})
    finished({ status: 'failed', error: `Codex took longer than ${Math.round((o.timeoutMs ?? 900_000) / 60_000)} minutes, so the studio stopped it.` })
  }, o.timeoutMs ?? 900_000)
  try {
    const t = await codex.call<{ thread: { id: string } }>('thread/start', {
      model: o.model ?? null, cwd: o.cwd, sandbox: o.sandbox, approvalPolicy: 'never', ephemeral: true,
      developerInstructions: o.developerInstructions, config: o.config ?? null,
    }, 60_000)
    threadId = t.thread.id
    if (o.signal?.aborted) throw new CodexError('Canceled.', 499)
    const r = await codex.call<{ turn: { id: string } }>('turn/start', {
      threadId, input: o.input, effort: o.effort ?? 'low', outputSchema: o.outputSchema ?? null,
    }, 60_000)
    turnId = r.turn.id
    // Canceled or timed out while the turn was starting: stop it now that it has an id.
    if (ended) void codex.call('turn/interrupt', { threadId, turnId }, 15_000).catch(() => {})
    const end = await done
    const finals = items.filter(i => i.type === 'agentMessage') as (Item & { text?: string; phase?: string })[]
    const final = (finals.filter(m => m.phase === 'final_answer').pop() ?? finals.pop())?.text ?? ''
    return { items, images: items.filter((i): i is ImageItem => i.type === 'imageGeneration'), final, status: end.status, error: end.error }
  } finally {
    clearTimeout(timer)
    off()
    gone()
    o.signal?.removeEventListener('abort', onAbort)
  }
}

/** A structured final answer, or null when Codex didn't give valid JSON. */
export function parseFinal<T>(final: string): T | null {
  const s = final.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
  try { return JSON.parse(s) as T } catch { /* fall through */ }
  const m = s.match(/\{[\s\S]*\}/)
  if (m) { try { return JSON.parse(m[0]) as T } catch { /* not JSON */ } }
  return null
}
