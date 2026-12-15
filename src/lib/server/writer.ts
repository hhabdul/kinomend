import 'server-only'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defaultModel, onPlan } from './codex/account'
import { runTurn, text } from './codex/turn'
import * as fal from './fal'
import { orChat, orKey } from './openrouter'
import { planOnly } from './planOnly'
import { getSettings } from './store'

/**
 * Writing for the studio (prompt help, film outlines and shot lists): the ChatGPT plan first, so it costs nothing
 * per run. Only without the plan, and only when paid runs are allowed, does a small paid model write instead.
 * When the plan is connected but a run fails (its limit is used up, or it timed out), the error is shown rather than
 * quietly paying for the same writing elsewhere.
 */
export type WriteOptions = {
  system: string
  prompt: string
  /** A JSON schema the answer must match; without one the answer is plain text. */
  schema?: object
  /** For the paid fallback: the longest answer, and how adventurous. */
  maxTokens: number
  temperature: number
  effort?: 'low' | 'medium'
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Where the plan writes from: an empty folder made for this run of the studio (private to this user), so no
 * instructions file from a project folder steers the writing. The run is read-only and told not to use tools.
 */
let place: Promise<string> | undefined
const writerPlace = () => (place ??= fs.mkdtemp(path.join(os.tmpdir(), 'kinomend-writer-')).catch(e => { place = undefined; throw e }))

/** The answer as text (JSON text when a schema was given). */
export async function write(o: WriteOptions): Promise<string> {
  if (await onPlan()) {
    const r = await runTurn({
      cwd: await writerPlace(), sandbox: 'read-only', model: await defaultModel(), effort: o.effort ?? 'low',
      developerInstructions: `${o.system}\n\nDo not run commands or use tools.${o.schema ? ' Answer only with the JSON the output schema asks for.' : ''}`,
      input: [text(o.prompt)], outputSchema: o.schema, signal: o.signal, timeoutMs: o.timeoutMs ?? 5 * 60_000,
    })
    if (r.status === 'interrupted') throw new Error('Canceled.')
    // Only a finished turn's answer counts: a run that stopped part-way may have left a half-written message.
    if (r.status === 'completed' && r.final.trim()) return r.final
    throw new Error(r.error ?? 'Your ChatGPT plan didn’t answer. Try again.')
  }
  if (await planOnly()) {
    throw Object.assign(new Error('Writing runs on your ChatGPT plan, and Kinomend is set to use your plans only. Connect ChatGPT in Settings > Subscriptions.'), { status: 403 })
  }
  const system = o.schema ? `${o.system}\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(o.schema)}` : o.system
  const { enhancerModel } = await getSettings()
  const model = enhancerModel || 'google/gemini-2.5-flash'
  if ((await orKey()).key) return orChat(model, system, o.prompt, { maxTokens: o.maxTokens, json: !!o.schema, temperature: o.temperature })
  const out = (await fal.run('openrouter/router', { model, system_prompt: system, prompt: o.prompt, temperature: o.temperature, max_tokens: o.maxTokens })).output
  if (typeof out !== 'string' || !out.trim()) throw new Error('The prompt helper returned nothing. Try again, or choose another helper model in Settings.')
  return out
}

/** Can anything write right now: the plan, or a paid helper that's allowed to run. */
export async function canWrite(): Promise<boolean> {
  if (await onPlan()) return true
  if (await planOnly()) return false
  if ((await orKey()).key) return true
  return !!(await fal.falKey()).key
}
