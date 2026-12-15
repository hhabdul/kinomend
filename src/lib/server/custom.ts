import 'server-only'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Pricing } from '../pricing'
import type { CatalogModel, CustomModel, CustomProvider, CustomProviderKind, Field, PublicCustomProvider } from '../types'
import { safeDownload } from './download'
import { contentTypeFor } from './fal'
import { mediaFile, newId, read, update } from './store'

/**
 * Providers the user adds themselves: any service that speaks OpenAI's API (OpenAI, xAI, Together,
 * Fireworks, DeepInfra, Azure, a local server…) or Replicate. Their models appear in every studio
 * picker as "custom:<provider>/<model>", run like any other model, and land in the library.
 * Keys live only in data/providers.json on this Mac and are never sent back to the browser.
 */

export const CUSTOM_PREFIX = 'custom:'
const FILE = 'providers.json'
const REPLICATE = 'https://api.replicate.com/v1'

/** Ready-made starting points, so adding a well-known service is a name, a key and Save. */
export const PROVIDER_PRESETS: { id: string; name: string; kind: CustomProviderKind; baseUrl: string; keyUrl: string; models: Pick<CustomModel, 'id' | 'mode'>[] }[] = [
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys',
    models: [{ id: 'gpt-image-1', mode: 'image' }, { id: 'gpt-image-1', mode: 'edit' }, { id: 'sora-2', mode: 'video' }] },
  { id: 'xai', name: 'xAI', kind: 'openai', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai', models: [{ id: 'grok-2-image', mode: 'image' }] },
  { id: 'together', name: 'Together AI', kind: 'openai', baseUrl: 'https://api.together.xyz/v1', keyUrl: 'https://api.together.ai/settings/api-keys', models: [{ id: 'black-forest-labs/FLUX.1-schnell', mode: 'image' }] },
  { id: 'fireworks', name: 'Fireworks', kind: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1', keyUrl: 'https://fireworks.ai/account/api-keys', models: [] },
  { id: 'deepinfra', name: 'DeepInfra', kind: 'openai', baseUrl: 'https://api.deepinfra.com/v1/openai', keyUrl: 'https://deepinfra.com/dash/api_keys', models: [] },
  { id: 'replicate', name: 'Replicate', kind: 'replicate', baseUrl: REPLICATE, keyUrl: 'https://replicate.com/account/api-tokens',
    models: [{ id: 'black-forest-labs/flux-schnell', mode: 'image' }] },
  { id: 'custom', name: 'Other (OpenAI-compatible)', kind: 'openai', baseUrl: '', keyUrl: '', models: [] },
]

export class CustomError extends Error { constructor(message: string, readonly status = 400) { super(message) } }

export const listProviders = () => read<CustomProvider[]>(FILE, [])

/** What the browser may see: everything but the key, which shows as its last four characters. */
export async function publicProviders(): Promise<PublicCustomProvider[]> {
  return (await listProviders()).map(({ key, ...p }) => ({ ...p, keyHint: key ? `…${key.slice(-4)}` : null }))
}

const MODES = new Set<CustomModel['mode']>(['image', 'edit', 'video'])
/** A model id as each kind writes them: no spaces or control characters, sensible length. */
const MODEL_ID = /^[\w.:/@-]{1,160}$/

function cleanModels(v: unknown): CustomModel[] {
  if (!Array.isArray(v)) return []
  const out: CustomModel[] = []
  for (const m of v.slice(0, 60)) {
    if (!m || typeof m !== 'object') continue
    const { id, mode, title, price } = m as Record<string, unknown>
    if (typeof id !== 'string' || !MODEL_ID.test(id.trim()) || !MODES.has(mode as CustomModel['mode'])) continue
    const p = typeof price === 'number' && Number.isFinite(price) && price >= 0 && price < 1000 ? price : null
    const key = `${id.trim()}|${mode}`
    if (out.some(x => `${x.id}|${x.mode}` === key)) continue
    out.push({ id: id.trim(), mode: mode as CustomModel['mode'], title: typeof title === 'string' ? title.trim().slice(0, 80) || undefined : undefined, price: p })
  }
  return out
}

/** https anywhere, plain http only for this Mac or the local network (a model server on the desk). */
function cleanBaseUrl(raw: string): string {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw new CustomError('That address isn’t a web address. It usually looks like https://api.example.com/v1.') }
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.local|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$/.test(u.hostname)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new CustomError('Use an https:// address (plain http only works for a server on this Mac or your local network).')
  if (u.username || u.password) throw new CustomError('Put the key in the key box, not in the address.')
  return u.toString().replace(/\/+$/, '')
}

/** Checks the key with the provider before saving, so a typo shows up here and not mid-run. */
async function checkKey(kind: CustomProviderKind, baseUrl: string, key: string) {
  const url = kind === 'replicate' ? `${REPLICATE}/account` : `${baseUrl}/models`
  const res = await fetch(url, { headers: auth(kind, key), signal: AbortSignal.timeout(15_000) }).catch((e: Error) => { throw new CustomError(`Couldn’t reach ${new URL(url).host}: ${e.message}`, 502) })
  if (res.status === 401 || res.status === 403) throw new CustomError('The provider didn’t accept that key. Copy it again from its dashboard.')
  // Some OpenAI-compatible servers have no /models list; any answer but "not allowed" is good enough.
}

const auth = (_kind: CustomProviderKind, key: string): Record<string, string> => (key ? { Authorization: `Bearer ${key}` } : {})

export async function saveProvider(input: { id?: string; name?: unknown; kind?: unknown; baseUrl?: unknown; key?: unknown; models?: unknown }): Promise<PublicCustomProvider> {
  const all = await listProviders()
  const existing = input.id ? all.find(p => p.id === input.id) : undefined
  if (input.id && !existing) throw new CustomError('That provider was removed. Add it again.', 404)
  const kind: CustomProviderKind = input.kind === 'replicate' ? 'replicate' : 'openai'
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 40) : existing?.name
  if (!name) throw new CustomError('Give the provider a name.')
  const baseUrl = kind === 'replicate' ? REPLICATE : cleanBaseUrl(typeof input.baseUrl === 'string' ? input.baseUrl : existing?.baseUrl ?? '')
  const newKey = typeof input.key === 'string' ? input.key.trim().replace(/^Bearer\s+/i, '') : ''
  if (newKey && !/^[\x21-\x7e]{6,400}$/.test(newKey)) throw new CustomError('That key has spaces or unusual characters. Copy it again.')
  const key = newKey || existing?.key || ''
  if (!key && kind === 'replicate') throw new CustomError('Paste your Replicate API token.')
  if (newKey || !existing || existing.baseUrl !== baseUrl) await checkKey(kind, baseUrl, key)
  const models = input.models === undefined ? existing?.models ?? [] : cleanModels(input.models)
  const saved: CustomProvider = { id: existing?.id ?? newId('v'), name, kind, baseUrl, key, models, createdAt: existing?.createdAt ?? Date.now() }
  await update<CustomProvider[]>(FILE, [], list => {
    const i = list.findIndex(p => p.id === saved.id)
    if (i >= 0) list[i] = saved; else list.push(saved)
  })
  const { key: _k, ...rest } = saved
  void _k
  return { ...rest, keyHint: key ? `…${key.slice(-4)}` : null }
}

export async function removeProvider(id: string) {
  await update<CustomProvider[]>(FILE, [], list => list.filter(p => p.id !== id))
}

/** The models a provider lists itself, so the user can pick instead of typing ids. */
export async function discoverModels(id: string): Promise<{ id: string; mode: CustomModel['mode'] | null }[]> {
  const p = (await listProviders()).find(x => x.id === id)
  if (!p) throw new CustomError('That provider was removed.', 404)
  if (p.kind === 'replicate') {
    const r = await fetch(`${REPLICATE}/collections/text-to-image`, { headers: auth(p.kind, p.key), signal: AbortSignal.timeout(20_000) })
    const body = await r.json().catch(() => ({})) as { models?: { owner: string; name: string }[] }
    return (body.models ?? []).slice(0, 40).map(m => ({ id: `${m.owner}/${m.name}`, mode: 'image' as const }))
  }
  const r = await fetch(`${p.baseUrl}/models`, { headers: auth(p.kind, p.key), signal: AbortSignal.timeout(20_000) })
  if (!r.ok) throw new CustomError(`${p.name} didn’t list its models (${r.status}). Type the model id instead.`, 502)
  const body = await r.json().catch(() => ({})) as { data?: { id: string }[] }
  // Names hint at the kind of model; anything unclear is left for the user to choose.
  return (body.data ?? []).slice(0, 300).map(m => ({
    id: m.id,
    mode: /video|sora|veo|kling|wan|hunyuan.*video|ltx/i.test(m.id) ? 'video' : /image|dall-e|flux|sdxl|stable-diffusion|imagen|grok-.*image|recraft|ideogram|playground/i.test(m.id) ? 'image' : null,
  }))
}

// ---------- Catalog and settings ----------

const CATEGORY: Record<CustomModel['mode'], string> = { image: 'text-to-image', edit: 'image-to-image', video: 'text-to-video' }

function pricing(p: CustomProvider, m: CustomModel): Pricing {
  const unit = m.mode === 'video' ? 'second' : 'image'
  return m.price != null
    ? { unit, base: m.price, tiers: [{ price: m.price }], note: `Your price for ${p.name}, per ${unit}.` }
    : { unit: 'unknown', base: 0, tiers: [], note: `Billed by ${p.name}. Add a price in Settings to see estimates and keep within your daily limit.` }
}

export const customModelId = (p: { id: string }, m: CustomModel) => `${CUSTOM_PREFIX}${p.id}/${m.mode}/${m.id}`

export async function customCatalog(): Promise<CatalogModel[]> {
  return (await listProviders()).flatMap(p => p.models.map((m: CustomModel): CatalogModel => ({
    id: customModelId(p, m), provider: 'custom', title: m.title || `${m.id.split('/').pop()} (${p.name})`, category: CATEGORY[m.mode],
    lab: p.name, family: null, description: `${m.mode === 'edit' ? 'Edits images' : m.mode === 'video' ? 'Makes video' : 'Makes images'} through your ${p.name} account.`,
    thumbnail: null, date: new Date(p.createdAt).toISOString().slice(0, 10), tags: ['custom'], pricing: pricing(p, m),
  })))
}

/** "custom:<provider>/<mode>/<model id>" back into its parts. */
export async function resolveCustom(id: string): Promise<{ provider: CustomProvider; model: CustomModel }> {
  const rest = id.slice(CUSTOM_PREFIX.length)
  const [pid, mode, ...modelParts] = rest.split('/')
  const modelId = modelParts.join('/')
  const provider = (await listProviders()).find(p => p.id === pid)
  if (!provider) throw new CustomError('That provider was removed from Settings.', 404)
  const model = provider.models.find((m: CustomModel) => m.mode === mode && m.id === modelId)
  if (!model) throw new CustomError(`${provider.name} no longer has ${modelId} in Settings.`, 404)
  return { provider, model }
}

const SIZES: Record<string, string> = { auto: 'auto', '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536', '16:9': '1536x1024', '9:16': '1024x1536' }

export async function customFields(id: string, fieldsOf: FieldsOf): Promise<Field[]> {
  const { provider, model } = await resolveCustom(id)
  const prompt: Field = { name: 'prompt', label: model.mode === 'edit' ? 'What to change' : 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false }
  if (provider.kind === 'replicate') {
    const fields = await replicateFields(provider, model.id, fieldsOf).catch((e: Error) => { console.warn(`Replicate settings for ${model.id}:`, e.message); return null })
    if (fields?.length) return fields
  }
  if (model.mode === 'video') return [
    prompt,
    { name: 'image_url', label: 'Start frame', kind: 'media', role: 'media', media: 'image', required: false, nullable: true },
    { name: 'duration', label: 'Duration', kind: 'enum', role: 'duration', required: false, nullable: false, options: [4, 8, 12], default: 4 },
    { name: 'aspect_ratio', label: 'Aspect ratio', kind: 'enum', role: 'aspect', required: false, nullable: false, options: ['16:9', '9:16'], default: '16:9' },
  ]
  return [
    prompt,
    ...(model.mode === 'edit' ? [{ name: 'image_urls', label: 'Images', kind: 'media-list', role: 'media', media: 'image', required: true, nullable: false, min: 1, max: 8 } as Field] : []),
    { name: 'aspect_ratio', label: 'Aspect ratio', kind: 'enum', role: 'aspect', required: false, nullable: false, options: Object.keys(SIZES), default: 'auto' },
    { name: 'num_images', label: 'Number of images', kind: 'integer', role: 'count', required: false, nullable: false, min: 1, max: 4, default: 1 },
  ]
}

type ReplicateModel = { latest_version?: { id: string; openapi_schema?: { components?: { schemas?: Record<string, Record<string, unknown>> } } } }
/** schema.ts's OpenAPI-to-form converter, handed in so this module doesn't import schema.ts back. */
export type FieldsOf = (input: Record<string, unknown>, resolve: (s: Record<string, unknown> | undefined) => Record<string, unknown>) => Field[]

async function replicateFields(p: CustomProvider, model: string, fieldsOfSchema: FieldsOf): Promise<Field[]> {
  const bare = model.split(':')[0]
  const r = await fetch(`${REPLICATE}/models/${bare}`, { headers: auth(p.kind, p.key), signal: AbortSignal.timeout(20_000) })
  if (!r.ok) return []
  const m = await r.json() as ReplicateModel
  const schemas = m.latest_version?.openapi_schema?.components?.schemas ?? {}
  const input = schemas.Input
  if (!input) return []
  const resolve = (s: Record<string, unknown> | undefined): Record<string, unknown> => {
    const ref = s?.$ref ?? (Array.isArray(s?.allOf) ? (s.allOf[0] as Record<string, unknown>)?.$ref : undefined)
    return typeof ref === 'string' ? { ...schemas[ref.split('/').pop()!], ...(s?.default !== undefined ? { default: s.default } : {}), ...(s?.description ? { description: s.description } : {}) } : s ?? {}
  }
  return fieldsOfSchema(input, resolve)
}

// ---------- Runs ----------
/**
 * Image calls answer once the picture is ready, so each is a request kept open in this process and
 * polled from memory (as OpenRouter images are). Video calls and Replicate predictions are queued
 * by the provider and polled at its own URL.
 */
type Outcome = { state: 'done'; body: unknown; auth?: { origin: string; headers: Record<string, string> } } | { state: 'failed'; error: string }
type Run = { controller: AbortController; outcome?: Outcome; done: Promise<void> }
const runs = ((globalThis as unknown as { __customRuns?: Map<string, Run> }).__customRuns ??= new Map())
const RUN_URL = 'custom://runs/'

function describe(body: unknown, status: number, name: string): string {
  const b = body as { error?: { message?: string } | string; detail?: string; message?: string } | null
  const msg = typeof b?.error === 'string' ? b.error : b?.error?.message ?? b?.detail ?? b?.message
  if (status === 401 || status === 403) return `${name} didn’t accept the key. Check it in Settings > API keys.`
  if (status === 402) return `${name} says the account is out of credit.`
  if (status === 429) return `${name} is rate-limiting this account. Wait a moment and try again.`
  return msg ? `${name}: ${String(msg).slice(0, 300)}` : `${name} couldn’t run this (${status}).`
}

async function localBlob(url: string): Promise<Blob> {
  const file = await mediaFile([decodeURIComponent(url.slice('/api/media/'.length))])
  if (!file) throw new CustomError('That file isn’t in the studio any more.', 404)
  return new Blob([new Uint8Array(await fs.readFile(file))], { type: contentTypeFor(file) })
}
/** An input image as a file: from the studio's own media, or downloaded from a public https link (never this Mac or the local network). */
async function imageBlob(url: string): Promise<Blob> {
  if (url.startsWith('/api/media/')) return localBlob(url)
  if (url.startsWith('data:')) return (await fetch(url)).blob()
  const r = await safeDownload(url, undefined, 60_000).catch((e: Error) => { throw new CustomError(`Couldn’t fetch the input image: ${e.message}`) })
  if (r.status !== 200) throw new CustomError(`Couldn’t fetch the input image (${r.status}).`)
  return new Blob([new Uint8Array(r.data)], { type: r.contentType || 'image/png' })
}
const asDataUrl = async (url: string) => {
  if (!url.startsWith('/api/media/')) return url
  const b = await localBlob(url)
  return `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`
}

export async function customSubmit(id: string, input: Record<string, unknown>): Promise<{ id: string; statusUrl: string; cancelUrl?: string }> {
  const { provider: p, model: m } = await resolveCustom(id)
  if (p.kind === 'replicate') return replicateSubmit(p, m, input)
  if (m.mode === 'video') return openaiVideoSubmit(p, m, input)
  const runId = randomUUID()
  let settle!: () => void
  const run: Run = { controller: new AbortController(), done: new Promise<void>(r => (settle = r)) }
  runs.set(runId, run)
  const finish = (o: Outcome) => { run.outcome = o; settle(); setTimeout(() => runs.delete(runId), 6 * 3600_000).unref?.() }
  const signal = AbortSignal.any([run.controller.signal, AbortSignal.timeout(10 * 60_000)])
  const size = SIZES[String(input.aspect_ratio ?? 'auto')] ?? 'auto'
  const n = Math.min(4, Math.max(1, Number(input.num_images) || 1))
  const prompt = String(input.prompt ?? '')
  const call = async () => {
    if (m.mode === 'edit') {
      const form = new FormData()
      form.append('model', m.id); form.append('prompt', prompt); form.append('n', String(n))
      if (size !== 'auto') form.append('size', size)
      const imgs = (Array.isArray(input.image_urls) ? input.image_urls : []).filter((u): u is string => typeof u === 'string')
      if (!imgs.length) throw new CustomError('Add the image to edit.')
      for (const [i, u] of imgs.entries()) form.append(imgs.length > 1 ? 'image[]' : 'image', await imageBlob(u), `image-${i}.png`)
      return fetch(`${p.baseUrl}/images/edits`, { method: 'POST', headers: auth(p.kind, p.key), body: form, signal })
    }
    return fetch(`${p.baseUrl}/images/generations`, {
      method: 'POST', headers: { ...auth(p.kind, p.key), 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model: m.id, prompt, n, ...(size !== 'auto' ? { size } : {}) }),
    })
  }
  call()
    .then(async r => {
      const body = await r.json().catch(() => null) as { data?: { b64_json?: string; url?: string }[] } | null
      if (!r.ok) return finish({ state: 'failed', error: describe(body, r.status, p.name) })
      const images = (body?.data ?? []).map(x => ({ url: x.url ?? `data:image/png;base64,${x.b64_json ?? ''}` })).filter(x => x.url.length > 30)
      if (!images.length) return finish({ state: 'failed', error: `${p.name} answered without an image.` })
      finish({ state: 'done', body: { images } })
    })
    .catch((e: Error) => finish({ state: 'failed', error: run.controller.signal.aborted ? 'Canceled.' : e.name === 'TimeoutError' ? `${p.name} took more than 10 minutes, so the studio stopped waiting.` : e instanceof CustomError ? e.message : `Couldn’t reach ${p.name}: ${e.message}` }))
  return { id: runId, statusUrl: `${RUN_URL}${runId}`, cancelUrl: `${RUN_URL}${runId}` }
}

/** OpenAI's video API shape (POST /videos, GET /videos/{id}, GET /videos/{id}/content). */
async function openaiVideoSubmit(p: CustomProvider, m: CustomModel, input: Record<string, unknown>) {
  const form = new FormData()
  form.append('model', m.id)
  form.append('prompt', String(input.prompt ?? ''))
  form.append('seconds', String(Number(input.duration) || 4))
  form.append('size', input.aspect_ratio === '9:16' ? '720x1280' : '1280x720')
  if (typeof input.image_url === 'string' && input.image_url) form.append('input_reference', await imageBlob(input.image_url), 'start.png')
  const r = await fetch(`${p.baseUrl}/videos`, { method: 'POST', headers: auth(p.kind, p.key), body: form, signal: AbortSignal.timeout(60_000) })
  const body = await r.json().catch(() => null) as { id?: string } | null
  if (!r.ok || !body?.id) throw new CustomError(describe(body, r.status, p.name), r.status === 401 ? 401 : 502)
  return { id: body.id, statusUrl: `${CUSTOM_PREFIX}${p.id}/videos/${body.id}` }
}

async function replicateSubmit(p: CustomProvider, m: CustomModel, input: Record<string, unknown>) {
  const resolved: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) resolved[k] = typeof v === 'string' ? await asDataUrl(v) : Array.isArray(v) ? await Promise.all(v.map(x => (typeof x === 'string' ? asDataUrl(x) : x))) : v
  const [model, version] = m.id.split(':')
  const url = version ? `${REPLICATE}/predictions` : `${REPLICATE}/models/${model}/predictions`
  const r = await fetch(url, { method: 'POST', headers: { ...auth(p.kind, p.key), 'Content-Type': 'application/json' }, body: JSON.stringify(version ? { version, input: resolved } : { input: resolved }), signal: AbortSignal.timeout(60_000) })
  const body = await r.json().catch(() => null) as { id?: string; urls?: { get?: string; cancel?: string } } | null
  if (!r.ok || !body?.urls?.get) throw new CustomError(describe(body, r.status, p.name), r.status === 401 ? 401 : 502)
  return { id: body.id ?? randomUUID(), statusUrl: body.urls.get, cancelUrl: body.urls.cancel }
}

export type CustomPoll = { state: 'queued' } | { state: 'running' } | Outcome | { state: 'retry' }

export async function customStatus(endpoint: string, statusUrl: string): Promise<CustomPoll> {
  if (statusUrl.startsWith(RUN_URL)) {
    const run = runs.get(statusUrl.slice(RUN_URL.length))
    if (!run) return { state: 'failed', error: 'The studio restarted while this was running, so the result was lost. Any charge shows in the provider’s dashboard.' }
    return run.outcome ?? { state: 'running' }
  }
  const { provider: p } = await resolveCustom(endpoint)
  if (p.kind === 'replicate') {
    if (!statusUrl.startsWith(`${REPLICATE}/`)) return { state: 'failed', error: 'Unexpected status address.' }
    const r = await fetch(statusUrl, { headers: auth(p.kind, p.key), signal: AbortSignal.timeout(30_000) }).catch(() => null)
    if (!r || r.status === 429 || r.status >= 500) return { state: 'retry' }
    const b = await r.json().catch(() => null) as { status?: string; output?: unknown; error?: string } | null
    switch (b?.status) {
      case 'starting': return { state: 'queued' }
      case 'processing': return { state: 'running' }
      case 'succeeded': {
        const urls = (Array.isArray(b.output) ? b.output : [b.output]).filter((u): u is string => typeof u === 'string')
        return { state: 'done', body: { outputs: urls.map(url => ({ url })) } }
      }
      case 'canceled': return { state: 'failed', error: 'Canceled.' }
      default: return { state: 'failed', error: b?.error ? `Replicate: ${String(b.error).slice(0, 300)}` : 'Replicate couldn’t finish this one.' }
    }
  }
  const videoId = statusUrl.split('/videos/')[1]
  if (!videoId || !/^[\w-]+$/.test(videoId)) return { state: 'failed', error: 'Unexpected status address.' }
  const r = await fetch(`${p.baseUrl}/videos/${videoId}`, { headers: auth(p.kind, p.key), signal: AbortSignal.timeout(30_000) }).catch(() => null)
  if (!r || r.status === 429 || r.status >= 500) return { state: 'retry' }
  const b = await r.json().catch(() => null) as { status?: string; error?: { message?: string } } | null
  if (!r.ok) return { state: 'failed', error: describe(b, r.status, p.name) }
  if (b?.status === 'queued') return { state: 'queued' }
  if (b?.status === 'in_progress') return { state: 'running' }
  if (b?.status === 'completed') {
    const origin = new URL(p.baseUrl).origin
    return { state: 'done', body: { video: { url: `${p.baseUrl}/videos/${videoId}/content`, content_type: 'video/mp4' } }, auth: { origin: `${origin}/`, headers: auth(p.kind, p.key) } }
  }
  return { state: 'failed', error: b?.error?.message ? `${p.name}: ${b.error.message}` : `${p.name} couldn’t make this video.` }
}

export function customWhenDone(statusUrl: string): Promise<void> {
  return statusUrl.startsWith(RUN_URL) ? runs.get(statusUrl.slice(RUN_URL.length))?.done ?? Promise.resolve() : Promise.resolve()
}

export async function customCancel(endpoint: string, cancelUrl: string) {
  if (cancelUrl.startsWith(RUN_URL)) { runs.get(cancelUrl.slice(RUN_URL.length))?.controller.abort(); return }
  if (!cancelUrl.startsWith(`${REPLICATE}/`)) return
  const { provider: p } = await resolveCustom(endpoint)
  await fetch(cancelUrl, { method: 'POST', headers: auth(p.kind, p.key), signal: AbortSignal.timeout(15_000) }).catch(() => {})
}
