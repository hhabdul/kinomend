import 'server-only'
import { promises as fs } from 'node:fs'
import type { Job, Provider } from '../types'
import * as fal from './fal'
import { HF_API, HF_PREFIX, hfCancel, hfKey, hfStatus, hfSubmit, hfUpload } from './higgsfield'
import { OR_PREFIX, orCancel, orIsVideo, orStatus, orSubmit, orVideoStatus, orVideoSubmit, orWhenDone } from './openrouter'
import { account } from './codex/account'
import { CODEX_PREFIX, codexCancel, codexStage, codexStatus, codexSubmit, codexWhenDone } from './codex/runs'
import { CUSTOM_PREFIX, customCancel, customStatus, customSubmit, customWhenDone, resolveCustom } from './custom'
import { assertPaidAllowed, isLocalUrl, planOnly } from './planOnly'
import { getSettings, mediaFile, read, update } from './store'
import { publicLink } from './tunnel'

/**
 * One place that knows which service runs a model. Ids are fal endpoints ("fal-ai/flux/dev"),
 * Higgsfield models with a prefix ("higgsfield:bytedance/seedance-2.5/text-to-video"), or
 * OpenRouter models with a prefix ("openrouter:openai/gpt-image-2").
 */
export function providerOf(endpoint: string): { provider: Provider; model: string } {
  if (endpoint.startsWith(HF_PREFIX)) return { provider: 'higgsfield', model: endpoint.slice(HF_PREFIX.length) }
  if (endpoint.startsWith(OR_PREFIX)) return { provider: 'openrouter', model: endpoint.slice(OR_PREFIX.length) }
  if (endpoint.startsWith(CODEX_PREFIX)) return { provider: 'codex', model: endpoint.slice(CODEX_PREFIX.length) }
  if (endpoint.startsWith(CUSTOM_PREFIX)) return { provider: 'custom', model: endpoint.slice(CUSTOM_PREFIX.length) }
  return { provider: 'fal', model: endpoint }
}

export class ProviderError extends Error { constructor(message: string, readonly status = 500) { super(message) } }

// ---------- Inputs: local files become URLs the provider can read ----------
type RemoteCache = Record<string, { url: string; at: number }>
const WEEK = 7 * 24 * 3600 * 1000

/** `inline`: the provider takes the file itself as a data: URL (OpenRouter images), so nothing is uploaded. */
async function uploadLocal(localUrl: string, provider: Provider, inline = false): Promise<string> {
  const rel = decodeURIComponent(localUrl.slice('/api/media/'.length))
  const file = await mediaFile([rel])
  if (!file) throw new ProviderError('That file isn’t in the studio’s media folder any more.', 400)
  const asData = async () => `data:${fal.contentTypeFor(file)};base64,${(await fs.readFile(file)).toString('base64')}`
  if (inline) return asData()
  // The studio's own tunnel, when chosen: a signed link that expires; nothing is copied anywhere.
  if ((await getSettings()).publicLinks === 'tunnel') return publicLink(rel)
  // Prefer the provider's own storage; fall back to whichever key exists. OpenRouter video has no
  // storage of its own and only documents public URLs, so it borrows fal's or Higgsfield's.
  const [{ key: falKey }, { key: hf }] = await Promise.all([fal.falKey(), hfKey()])
  if (provider === 'openrouter' && !falKey && !hf) return asData()
  const store: Provider | null = provider === 'higgsfield' ? (hf ? 'higgsfield' : falKey ? 'fal' : null) : (falKey ? 'fal' : hf ? 'higgsfield' : null)
  if (!store) throw new ProviderError('Add an API key in Settings to send files to a model.', 401)
  const cacheKey = `${store}:${rel}`
  const cache = await read<RemoteCache>('remote-urls.json', {})
  if (cache[cacheKey] && Date.now() - cache[cacheKey].at < WEEK) return cache[cacheKey].url
  const data = await fs.readFile(file)
  const type = fal.contentTypeFor(file)
  const url = store === 'higgsfield' ? await hfUpload(new Uint8Array(data), type) : await fal.uploadBlob(new Blob([data], { type }))
  await update<RemoteCache>('remote-urls.json', {}, c => { c[cacheKey] = { url, at: Date.now() } })
  return url
}

export async function resolveInputs(input: Record<string, unknown>, provider: Provider, inline = false): Promise<Record<string, unknown>> {
  const local = (v: unknown) => typeof v === 'string' && v.startsWith('/api/media/')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    if (local(v)) out[k] = await uploadLocal(v as string, provider, inline)
    else if (Array.isArray(v)) out[k] = await Promise.all(v.map(x => local(x) ? uploadLocal(x as string, provider, inline) : x))
    else out[k] = v
  }
  return out
}

// ---------- Submit, poll, cancel ----------
export type Submitted = { requestId: string; statusUrl: string; responseUrl: string; cancelUrl?: string }

export async function submit(endpoint: string, input: Record<string, unknown>): Promise<Submitted> {
  const { provider, model } = providerOf(endpoint)
  // The ChatGPT plan through Codex: files stay on this Mac, Codex reads them where they are.
  if (provider === 'codex') {
    const a = await account().catch(e => { throw new ProviderError((e as Error).message, 424) })
    if (a.account?.type !== 'chatgpt') throw new ProviderError('Connect your ChatGPT plan first: open Settings > ChatGPT and sign in.', 401)
    const r = codexSubmit(model, input)
    return { requestId: r.id, statusUrl: r.url, responseUrl: r.url, cancelUrl: r.url }
  }
  // User-added providers read local files themselves (uploaded or inlined by custom.ts). One on this computer
  // (a local model server) is free; any other is charged per run, and so is Replicate whatever its address says.
  if (provider === 'custom') {
    if (await planOnly()) {
      const { provider: p } = await resolveCustom(endpoint)
      if (p.kind === 'replicate' || !isLocalUrl(p.baseUrl)) await assertPaidAllowed(p.name)
    }
    const r = await customSubmit(endpoint, input)
    return { requestId: r.id, statusUrl: r.statusUrl, responseUrl: r.statusUrl, cancelUrl: r.cancelUrl }
  }
  await assertPaidAllowed(provider === 'fal' ? 'fal' : provider === 'openrouter' ? 'OpenRouter' : 'Higgsfield')
  const video = provider === 'openrouter' && await orIsVideo(model)
  const resolved = await resolveInputs(input, provider, provider === 'openrouter' && !video)
  if (provider === 'higgsfield') {
    const r = await hfSubmit(model, resolved)
    const statusUrl = r.status_url ?? `${HF_API}/requests/${r.request_id}/status`
    return { requestId: r.request_id, statusUrl, responseUrl: statusUrl, cancelUrl: r.cancel_url ?? `${HF_API}/requests/${r.request_id}/cancel` }
  }
  if (video) {
    const r = await orVideoSubmit(model, resolved)
    return { requestId: r.id, statusUrl: r.url, responseUrl: r.url }
  }
  if (provider === 'openrouter') {
    const r = await orSubmit(model, resolved)
    return { requestId: r.id, statusUrl: r.url, responseUrl: r.url, cancelUrl: r.url }
  }
  const r = await fal.submit(model, resolved)
  return { requestId: r.request_id, statusUrl: r.status_url, responseUrl: r.response_url, cancelUrl: r.cancel_url }
}

export type Poll =
  | { state: 'queued'; queuePosition?: number }
  | { state: 'running'; stage?: string }
  // cost: what the provider actually charged, when it says. auth: a header for downloading results from `origin`.
  | { state: 'done'; body: unknown; cost?: number; auth?: { origin: string; headers: Record<string, string> } }
  | { state: 'failed'; error: string; retryAt?: number }
  | { state: 'retry' }   // transient: try again on the next poll

export async function poll(job: Job): Promise<Poll> {
  const { provider } = providerOf(job.endpoint)
  if (!job.statusUrl) return { state: 'failed', error: 'This job never reached the provider.' }
  if (provider === 'codex') {
    const s = codexStatus(job.statusUrl)
    return s.state === 'running' ? { state: 'running', stage: codexStage(job.statusUrl) } : s
  }
  if (provider === 'custom') return customStatus(job.endpoint, job.statusUrl)
  if (provider === 'openrouter') return job.statusUrl.startsWith('https://') ? orVideoStatus(job.statusUrl) : orStatus(job.statusUrl)
  if (provider === 'higgsfield') {
    const s = await hfStatus(job.statusUrl)
    switch (s.status) {
      case 'queued': return { state: 'queued' }
      case 'in_progress': return { state: 'running' }
      case 'completed': return { state: 'done', body: s }
      case 'nsfw': return { state: 'failed', error: 'Higgsfield’s safety filter blocked this result. Try rewording the prompt.' }
      case 'canceled': return { state: 'failed', error: 'Canceled.' }
      default: return { state: 'failed', error: s.error || 'Higgsfield couldn’t finish this one.' }
    }
  }
  const s = await fal.status(job.statusUrl)
  if (s.status === 'IN_QUEUE') return { state: 'queued', queuePosition: s.queue_position }
  if (s.status === 'IN_PROGRESS') return { state: 'running' }
  const r = await fal.result(job.responseUrl!)
  if (!r.ok) return r.status >= 500 ? { state: 'retry' } : { state: 'failed', error: fal.describeError(r.body, r.status) }
  return { state: 'done', body: r.body }
}

/** For runs the provider answers in one go (OpenRouter images): resolves when the answer is in, else never waits. */
export function settled(job: Job): Promise<void> {
  const { provider } = providerOf(job.endpoint)
  if (provider === 'codex' && job.statusUrl) return codexWhenDone(job.statusUrl)
  if (provider === 'custom' && job.statusUrl) return customWhenDone(job.statusUrl)
  return provider === 'openrouter' && job.statusUrl && !job.statusUrl.startsWith('https://') ? orWhenDone(job.statusUrl) : Promise.resolve()
}

export async function cancel(job: Job) {
  if (!job.cancelUrl) return
  const { provider } = providerOf(job.endpoint)
  if (provider === 'codex') codexCancel(job.cancelUrl)
  else if (provider === 'custom') await customCancel(job.endpoint, job.cancelUrl)
  else if (provider === 'higgsfield') await hfCancel(job.cancelUrl)
  else if (provider === 'openrouter') orCancel(job.cancelUrl)
  else await fal.cancel(job.cancelUrl)
}
