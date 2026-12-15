import 'server-only'
import { randomUUID } from 'node:crypto'
import type { Pricing, PriceTier } from '../pricing'
import type { CatalogModel, Field, OrBalance } from '../types'
import { assertPaidAllowed } from './planOnly'
import { getSettings, read, update } from './store'

/**
 * OpenRouter (openrouter.ai): image and video models through one key, and the prompt helper.
 *   GET  https://openrouter.ai/api/v1/images/models                      image models and their settings (public)
 *   GET  https://openrouter.ai/api/v1/images/models/{id}/endpoints       per-provider prices (public)
 *   POST https://openrouter.ai/api/v1/images                             generate; answers when the image is ready
 *   GET  https://openrouter.ai/api/v1/videos/models                      video models, settings and prices (public)
 *   POST https://openrouter.ai/api/v1/videos                             start a video; poll its polling_url
 *   GET  https://openrouter.ai/api/v1/videos/{id}/content                the finished file (needs the key)
 *   POST https://openrouter.ai/api/v1/chat/completions                   text, for Enhance
 *   GET  https://openrouter.ai/api/v1/key                                key check
 * Auth: "Authorization: Bearer sk-or-…".
 * Ids carry a prefix ("openrouter:openai/gpt-image-2"). A model that takes reference images also
 * gets an "…/edit" entry for the Edit studio; OpenRouter ids are always "author/slug", so the
 * third segment can't clash with a real id.
 */
const OR_ORIGIN = 'https://openrouter.ai'
export const OR_API = `${OR_ORIGIN}/api/v1`
export const OR_PREFIX = 'openrouter:'
const MAX_AGE = 12 * 3600 * 1000
const HEADERS = { 'HTTP-Referer': 'http://127.0.0.1:3777', 'X-Title': 'Kinomend' }

export async function orKey(): Promise<{ key: string | null; source: 'settings' | 'env' | null }> {
  const s = await getSettings()
  if (s.openrouterKey) return { key: s.openrouterKey, source: 'settings' }
  if (process.env.OPENROUTER_API_KEY) return { key: process.env.OPENROUTER_API_KEY, source: 'env' }
  return { key: null, source: null }
}

class OrError extends Error { constructor(message: string, readonly status = 500) { super(message) } }

/** OpenRouter errors look like {error: {code, message, metadata}}. */
function describe(body: unknown, status: number): string {
  const err = (body as { error?: { message?: unknown; metadata?: { reason?: unknown; remedy_hint?: unknown } } })?.error
  const message = typeof err?.message === 'string' ? err.message : typeof body === 'string' && body.length < 300 ? body : ''
  if (status === 401) return 'OpenRouter didn’t accept the API key. Check it in Settings.'
  // OpenRouter says which limit was hit (balance, this key's cap, a workspace budget, in-flight holds): pass it on as is.
  if (status === 402) {
    const hint = typeof err?.metadata?.remedy_hint === 'string' ? err.metadata.remedy_hint : ''
    return [message || 'OpenRouter refused the charge: your balance or this key’s limit can’t cover it.', hint].filter(Boolean).join(' ') + (/openrouter\.ai\/settings\/credits/.test(hint + message) ? '' : ' Add credit at openrouter.ai/settings/credits.')
  }
  if (status === 429) return 'OpenRouter is rate-limiting this key. Wait a moment and try again.'
  if (message) return message
  if (status === 502) return 'The model couldn’t make this image (OpenRouter doesn’t charge for failed runs). Try again or reword the prompt.'
  return `OpenRouter returned an error (${status}).`
}

/** `path` is under the API root, or a full URL on openrouter.ai (the key is never sent anywhere else). */
async function orFetch(path: string, init: RequestInit = {}) {
  const { key } = await orKey()
  if (!key) throw new OrError('Add your OpenRouter API key in Settings to use OpenRouter models.', 401)
  const url = path.startsWith('https://') ? path : `${OR_API}${path}`
  if (!url.startsWith(`${OR_ORIGIN}/`)) throw new OrError('Refusing to send the OpenRouter key outside openrouter.ai.', 400)
  let res: Response
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(60_000), ...init, cache: 'no-store', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...HEADERS, ...(init.headers ?? {}) } })
  } catch (e) {
    // Node's fetch errors can quote header values; never let the key reach a message.
    if ((e as Error).name === 'AbortError' && init.signal?.aborted) throw e
    throw new OrError(`Couldn’t reach OpenRouter${(e as Error).name === 'TimeoutError' ? ' (it took too long to answer)' : ''}. Check your connection and try again.`, 503)
  }
  const text = await res.text()
  let body: unknown = text
  try { body = JSON.parse(text) } catch { /* plain text */ }
  return { ok: res.ok, status: res.status, body }
}


const gb = globalThis as unknown as { __orBalance?: OrBalance }

/**
 * How much this key can still spend. The key endpoint gives the key's cap and budgets; the account
 * balance comes from /credits, which OpenRouter only answers for management keys, so it may be missing.
 */
export async function orBalance(opts: { fresh?: boolean } = {}): Promise<OrBalance | null> {
  if (!(await orKey()).key) return null
  if (!opts.fresh && gb.__orBalance && Date.now() - gb.__orBalance.at < 30_000) return gb.__orBalance
  type KeyInfo = { data?: { limit_remaining?: number | null; usage_daily?: number; effective_budget?: { remaining_usd?: number | null } | null } }
  type Credits = { data?: { total_credits?: number; total_usage?: number } }
  const [k, c] = await Promise.all([orFetch('/key', { signal: AbortSignal.timeout(15_000) }), orFetch('/credits', { signal: AbortSignal.timeout(15_000) }).catch(() => null)])
  if (!k.ok) throw new OrError(describe(k.body, k.status), k.status)
  const d = (k.body as KeyInfo).data ?? {}
  const cr = c?.ok ? (c.body as Credits).data : undefined
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null
  const account = cr && num(cr.total_credits) != null ? Math.max(0, (cr.total_credits ?? 0) - (cr.total_usage ?? 0)) : null
  const keyRemaining = num(d.limit_remaining)
  const budgetRemaining = num(d.effective_budget?.remaining_usd)
  const known = [account, keyRemaining, budgetRemaining].filter((x): x is number => x != null)
  const out: OrBalance = {
    left: known.length ? Math.min(...known) : null,
    account, keyRemaining, budgetRemaining, usageToday: num(d.usage_daily),
    accountNote: account == null ? 'OpenRouter only shares the account balance with a management key; set a credit limit on this key to see what’s left.' : undefined,
    at: Date.now(),
  }
  gb.__orBalance = out
  return out
}

/** After a run is charged, the next check asks OpenRouter again. */
export function forgetOrBalance() { gb.__orBalance = undefined }

/** OpenRouter keys are one printable token ("sk-or-v1-…"); anything else would break the request header. */
export const isOrKeyShape = (key: string) => /^[\x21-\x7e]{10,200}$/.test(key)

/** A key is good when OpenRouter's key endpoint doesn't answer 401. Offline counts as good; the first run will tell. */
export async function orCheckKey(key: string): Promise<boolean> {
  if (!isOrKeyShape(key)) return false
  const res = await fetch(`${OR_API}/key`, { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store', signal: AbortSignal.timeout(15_000) }).catch(() => null)
  return !res || res.status !== 401
}

/** One chat reply, for the prompt helper. */
export async function orChat(model: string, system: string, prompt: string, opts: { maxTokens?: number; json?: boolean; temperature?: number } = {}): Promise<string> {
  await assertPaidAllowed('OpenRouter')
  const r = await orFetch('/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      temperature: opts.temperature ?? 0.7, max_tokens: opts.maxTokens ?? 300,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    }),
  })
  if (!r.ok) throw new OrError(describe(r.body, r.status), r.status === 401 || r.status === 402 ? r.status : 502)
  const content = (r.body as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content
  return typeof content === 'string' ? content : ''
}

// ---------- Catalog ----------
type Param = { type: 'enum'; values: (string | number)[] } | { type: 'range'; min: number; max: number } | { type: 'boolean' }
type ImageModel = {
  id: string; name: string; description?: string; created?: number
  architecture?: { input_modalities?: string[] }
  supported_parameters?: Record<string, Param>
}
type Price = { billable: string; unit: string; cost_usd: number; variant?: string }
type Endpoints = { endpoints?: { provider_name?: string; pricing?: Price[] }[] }
export type OrDoc = { id: string; params: Record<string, Param> }
type VideoModel = {
  id: string; name: string; description?: string | null; created?: number
  supported_resolutions?: string[] | null; supported_aspect_ratios?: string[] | null; supported_durations?: number[] | null
  supported_frame_images?: ('first_frame' | 'last_frame')[] | null; generate_audio?: boolean | null; seed?: boolean | null
  upscale_factor?: unknown; pricing_skus?: Record<string, string> | null
}
type Cached = { fetchedAt: number; models: CatalogModel[]; docs: Record<string, OrDoc>; videos: Record<string, VideoModel> }
const g = globalThis as unknown as { __or?: Cached; __orLoading?: Promise<Cached> }

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${OR_API}${path}`, { cache: 'no-store', headers: { Accept: 'application/json', ...HEADERS } })
  if (!res.ok) throw new Error(`OpenRouter ${path}: ${res.status}`)
  return res.json() as Promise<T>
}

const RES_VARIANT = /^(\d+(\.\d+)?k|\d{3,4})$/i
const usd = (n: number) => `$${Number(n.toFixed(4))}`

/**
 * Turn an endpoint's price list into the studio's Pricing. Per-image prices become tiers by
 * resolution; token prices can't be turned into a fair per-image number, so those stay
 * "token-priced" and the run's exact cost is recorded when it finishes.
 */
export function orPricing(prices: Price[]): Pricing {
  const out = prices.filter(p => p.billable === 'output_image')
  const perImage = out.filter(p => p.unit === 'image' && (!p.variant || RES_VARIANT.test(p.variant)))
  const inputs = prices.filter(p => p.billable === 'input_image' && !p.variant)
  const extra = !inputs.length ? '' : inputs[0].unit === 'token' ? ` Reference images cost ${usd(inputs[0].cost_usd * 1e6)} per million input tokens.` : ` Each reference image adds ${usd(inputs[0].cost_usd)}.`
  const exact = ' OpenRouter reports the exact cost after each run.'
  if (perImage.length) {
    const tiers: PriceTier[] = perImage.map(p => ({ price: p.cost_usd, res: p.variant?.toLowerCase() }))
    // The untiered price, else 1K, is what a run without a chosen resolution costs.
    tiers.sort((a, b) => Number(!!a.res && a.res !== '1k') - Number(!!b.res && b.res !== '1k'))
    const list = tiers.map(t => t.res ? `${usd(t.price)} at ${t.res.toUpperCase()}` : usd(t.price)).join(', ')
    return { unit: 'image', base: tiers[0].price, tiers, note: `${list} per image.${extra}${exact}` }
  }
  const tokens = out.find(p => p.unit === 'token')
  if (tokens) return { unit: 'tokens', base: 0, tiers: [], note: `Billed by image tokens, ${usd(tokens.cost_usd * 1e6)} per million output tokens.${extra}${exact}` }
  return { unit: 'unknown', base: 0, tiers: [], note: `Price not listed.${exact}` }
}

/** 16:9 frame sizes for ByteDance's video-token rule: tokens per second = width × height × 24 / 1024. */
const FRAME: Record<string, [number, number]> = { '480p': [854, 480], '720p': [1280, 720], '1080p': [1920, 1080], '4k': [3840, 2160] }
const SKU = /^(video_tokens|duration_seconds|cents_per_video_output_second|cents_per_second_output)(?:_(with_audio|without_audio))?(?:_(\d+p|\d(?:\.\d)?k))?$/i

/**
 * A video model's price SKUs as per-second tiers by resolution and audio. SKUs come in a few
 * shapes ("video_tokens_1080p", "duration_seconds_with_audio_720p", "cents_per_second_output_4k");
 * one without a resolution covers the resolutions that have no SKU of their own. Continuation,
 * reference and input-image surcharges aren't part of a plain run, so they're left out.
 */
export function orVideoPricing(skus: Record<string, string>, resolutions: string[], defaultRes?: string): Pricing {
  const exact = ' OpenRouter reports the exact cost after each run.'
  const rows: { price: number; res?: string; audio?: boolean }[] = []
  for (const [key, raw] of Object.entries(skus)) {
    const m = key.match(SKU)
    const value = Number(raw)
    if (!m || !Number.isFinite(value) || value <= 0) continue
    const [, kind, audio, res] = m
    const perSecond = (r: string) => kind === 'video_tokens' ? (FRAME[r] ? value * FRAME[r][0] * FRAME[r][1] * 24 / 1024 : NaN) : kind.startsWith('cents') ? value / 100 : value
    const audioFlag = audio === 'with_audio' ? true : audio === 'without_audio' ? false : undefined
    // Seedance lists "without_audio" at the same token rate: it isn't a separate price.
    if (kind === 'video_tokens' && audioFlag === false && Number(skus.video_tokens) === value) continue
    const targets = res ? [res.toLowerCase()] : resolutions.map(r => r.toLowerCase()).filter(r => !Object.keys(skus).some(k => k.match(SKU)?.[3]?.toLowerCase() === r && (k.match(SKU)?.[2] ?? '') === (audio ?? '')))
    // A resolution-less SKU whose sizes all have their own price adds nothing.
    for (const r of targets.length ? targets : resolutions.length ? [] : ['']) {
      const price = Math.round(perSecond(r) * 10000) / 10000
      if (Number.isFinite(price) && price > 0) rows.push({ price, res: r || undefined, audio: audioFlag })
    }
  }
  if (!rows.length) return { unit: 'unknown', base: 0, tiers: [], note: `Price not listed.${exact}` }
  const first = defaultRes?.toLowerCase()
  rows.sort((a, b) => Number(a.res !== first) - Number(b.res !== first) || Number(a.audio === false) - Number(b.audio === false))
  const shown = rows.filter(r => r.audio !== false).map(r => `${usd(r.price)} at ${r.res ?? 'any size'}`)
  const silent = rows.find(r => r.audio === false)
  return { unit: 'second', base: Math.min(...rows.map(r => r.price)), tiers: rows, note: `${shown.join(', ')} per second${silent ? ` (less without sound)` : ''}.${exact}` }
}

/** Cheapest provider's prices: OpenRouter routes to it by default. */
function cheapest(e: Endpoints): Price[] {
  const lists = (e.endpoints ?? []).map(x => x.pricing ?? []).filter(l => l.length)
  const key = (l: Price[]) => orPricing(l).base || Infinity
  return lists.sort((a, b) => key(a) - key(b))[0] ?? []
}

async function crawl(previous: Cached | null): Promise<Cached> {
  const list = (await getJson<{ data: ImageModel[] }>('/images/models')).data ?? []
  const prices = new Map<string, Price[]>()
  const queue = [...list]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      try { prices.set(m.id, cheapest(await getJson<Endpoints>(`/images/models/${m.id}/endpoints`))) } catch { /* listed without a price */ }
    }
  }))
  const models: CatalogModel[] = []
  const docs: Record<string, OrDoc> = {}
  for (const m of list) {
    const params = m.supported_parameters ?? {}
    docs[m.id] = { id: m.id, params }
    const [lab, title] = m.name.includes(': ') ? [m.name.split(': ')[0], m.name.split(': ').slice(1).join(': ')] : [null, m.name]
    const refs = params.input_references
    const takesRefs = refs?.type === 'range' && refs.max > 0
    const editOnly = refs?.type === 'range' && refs.min >= 1
    const common = {
      provider: 'openrouter' as const, lab, family: null,
      description: (m.description ?? '').replace(/\.\.\.$/, '…').slice(0, 220), thumbnail: null,
      date: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : '', tags: [] as string[],
      pricing: orPricing(prices.get(m.id) ?? []),
    }
    if (!editOnly) models.push({ ...common, id: `${OR_PREFIX}${m.id}`, title, category: 'text-to-image' })
    if (takesRefs) models.push({ ...common, id: `${OR_PREFIX}${m.id}/edit`, title: editOnly ? title : `${title} Edit`, category: 'image-to-image' })
  }
  // Video: only models that make a clip from a prompt (and optional frames). Editors, upscalers
  // and avatar tools need a video or a voice as input, which this studio doesn't route to them.
  const videos: Record<string, VideoModel> = {}
  try {
    for (const v of (await getJson<{ data: VideoModel[] }>('/videos/models')).data ?? []) {
      if (!v.supported_durations?.length || v.upscale_factor) continue
      videos[v.id] = v
      const [lab, title] = v.name.includes(': ') ? [v.name.split(': ')[0], v.name.split(': ').slice(1).join(': ')] : [null, v.name]
      const res = v.supported_resolutions ?? []
      models.push({
        id: `${OR_PREFIX}${v.id}`, provider: 'openrouter', title, category: 'text-to-video', lab, family: null,
        description: (v.description ?? '').replace(/\.\.\.$/, '…').slice(0, 220), thumbnail: null,
        date: v.created ? new Date(v.created * 1000).toISOString().slice(0, 10) : '', tags: [],
        pricing: orVideoPricing(v.pricing_skus ?? {}, res, defaultRes(res)),
      })
    }
  } catch {
    // Keep the last good video list, so a model picked earlier still goes to the video API.
    Object.assign(videos, previous?.videos ?? {})
    models.push(...(previous?.models ?? []).filter(m => m.category === 'text-to-video'))
  }
  return { fetchedAt: Date.now(), models, docs, videos }
}

function defaultRes(res: string[]) { return res.includes('720p') ? '720p' : res[0] }

export async function getOrCatalog(opts: { refresh?: boolean } = {}): Promise<Cached> {
  // Caches from before video support have no `videos` and are refreshed.
  if (!opts.refresh && g.__or?.videos && Date.now() - g.__or.fetchedAt < MAX_AGE) return g.__or
  if (!opts.refresh) {
    const disk = await read<Cached | null>('openrouter-catalog.json', null)
    if (disk?.models?.length && disk.videos && Date.now() - disk.fetchedAt < MAX_AGE) return (g.__or = disk)
  }
  g.__orLoading ??= (async () => {
    try {
      const fresh = await crawl(g.__or ?? await read<Cached | null>('openrouter-catalog.json', null))
      if (!fresh.models.length) throw new Error('OpenRouter’s image model list came back empty.')
      await update<Cached>('openrouter-catalog.json', fresh, () => fresh)
      return (g.__or = fresh)
    } catch (error) {
      const stale = g.__or ?? await read<Cached | null>('openrouter-catalog.json', null)
      if (stale?.models?.length) return stale
      throw error
    } finally {
      g.__orLoading = undefined
    }
  })()
  return g.__orLoading
}

/** "openai/gpt-image-2/edit" → the model id and whether it's the Edit entry. */
export function orModelOf(model: string): { id: string; edit: boolean } {
  return model.endsWith('/edit') && model.split('/').length === 3 ? { id: model.slice(0, -'/edit'.length), edit: true } : { id: model, edit: false }
}

const LABELS: Record<string, string> = {
  aspect_ratio: 'Aspect ratio', resolution: 'Resolution', quality: 'Quality', n: 'Number of images', seed: 'Seed',
  output_format: 'Output format', background: 'Background', output_compression: 'Output compression',
}

/** Form fields from the model's supported parameters. */
export async function getOrFields(model: string): Promise<Field[]> {
  const { id, edit } = orModelOf(model)
  const catalog = await getOrCatalog()
  const video = catalog.videos?.[model]
  if (video) return videoFields(video)
  const doc = catalog.docs[id]
  if (!doc) throw new Error(`OpenRouter doesn’t list ${id} as an image model.`)
  const fields: Field[] = [{ name: 'prompt', label: 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false }]
  const refs = doc.params.input_references
  if (refs?.type === 'range' && refs.max > 0) {
    fields.push({
      name: 'input_references', label: edit ? 'Images' : 'References', kind: 'media-list', role: 'media', media: 'image',
      required: edit || refs.min >= 1, nullable: !edit, min: refs.min, max: refs.max, description: `Up to ${refs.max} image${refs.max === 1 ? '' : 's'}.`,
    })
  }
  for (const [name, p] of Object.entries(doc.params)) {
    if (name === 'input_references' || name === 'size') continue
    const label = LABELS[name] ?? name.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase())
    const role: Field['role'] = name === 'aspect_ratio' ? 'aspect' : name === 'resolution' ? 'resolution' : name === 'quality' ? 'quality' : name === 'n' ? 'count' : name === 'seed' ? 'seed' : 'advanced'
    if (p.type === 'enum') fields.push({ name, label, kind: 'enum', role, required: false, nullable: true, options: p.values })
    else if (p.type === 'range' && name === 'n') { if (p.max > 1) fields.push({ name, label, kind: 'integer', role, required: false, nullable: true, min: p.min, max: p.max, default: 1 }) }
    else if (p.type === 'range') fields.push({ name, label, kind: 'integer', role, required: false, nullable: true, min: p.min, max: p.max })
    else if (name === 'seed') fields.push({ name, label, kind: 'integer', role, required: false, nullable: true })
  }
  return fields
}

/** Start and end frames use the field names the Video studio already fills; they become frame_images on submit. */
function videoFields(v: VideoModel): Field[] {
  const fields: Field[] = [{ name: 'prompt', label: 'Prompt', kind: 'textarea', role: 'prompt', required: true, nullable: false }]
  const frames = v.supported_frame_images ?? []
  if (frames.includes('first_frame')) fields.push({ name: 'image_url', label: 'Start frame', kind: 'media', role: 'media', media: 'image', required: false, nullable: true })
  if (frames.includes('last_frame')) fields.push({ name: 'end_image_url', label: 'End frame', kind: 'media', role: 'media', media: 'image', required: false, nullable: true })
  // OpenRouter takes reference photos for every video model (Seedance 2+ also reads video and audio references).
  // The model list doesn't say how many each reads; 9 is Seedance's documented maximum.
  fields.push({ name: 'input_references', label: 'Reference photos', kind: 'media-list', role: 'media', media: 'image', required: false, nullable: true, max: 9, description: 'Products, menu photos or a layout guide the shot should use.' })
  const durations = [...(v.supported_durations ?? [])].sort((a, b) => (a < 0 ? Infinity : a) - (b < 0 ? Infinity : b))
  if (durations.length) fields.push({ name: 'duration', label: 'Duration', kind: 'enum', role: 'duration', required: false, nullable: false, options: durations.map(d => d < 0 ? 'auto' : d), default: durations.includes(5) ? 5 : durations.find(d => d > 0) })
  const res = v.supported_resolutions ?? []
  if (res.length) fields.push({ name: 'resolution', label: 'Resolution', kind: 'enum', role: 'resolution', required: false, nullable: false, options: res, default: defaultRes(res) })
  if (v.supported_aspect_ratios?.length) fields.push({ name: 'aspect_ratio', label: 'Aspect ratio', kind: 'enum', role: 'aspect', required: false, nullable: true, options: v.supported_aspect_ratios })
  if (v.generate_audio) fields.push({ name: 'generate_audio', label: 'Sound', kind: 'boolean', role: 'audio', required: false, nullable: false, default: true })
  if (v.seed) fields.push({ name: 'seed', label: 'Seed', kind: 'integer', role: 'seed', required: false, nullable: true })
  return fields
}

/** Whether an id (without the prefix) is one of OpenRouter's video models. */
export async function orIsVideo(model: string) {
  return !!(await getOrCatalog()).videos?.[model]
}

// ---------- Video runs ----------
/** Start a video. OpenRouter queues it and gives a polling URL; there's no documented way to cancel one. */
export async function orVideoSubmit(model: string, input: Record<string, unknown>): Promise<{ id: string; url: string }> {
  // The studio prices a run with these fields' defaults, so they're sent too: OpenRouter's own
  // defaults could differ and the estimate would be for a different video.
  const v = (await getOrCatalog()).videos?.[model]
  const defaults = Object.fromEntries((v ? videoFields(v) : []).filter(f => f.default !== undefined).map(f => [f.name, f.default]))
  const { image_url: first, end_image_url: last, duration, input_references: refs, ...rest } = { ...defaults, ...input }
  const references = (Array.isArray(refs) ? refs : []).filter((u): u is string => typeof u === 'string' && !!u).map(url => {
    const kind = /\.(mp4|webm|mov)(\?|$)|^data:video\//i.test(url) ? 'video_url' : /\.(mp3|wav|aac|m4a|flac|ogg)(\?|$)|^data:audio\//i.test(url) ? 'audio_url' : 'image_url'
    return { type: kind, [kind]: { url } }
  })
  const frame = (url: unknown, frame_type: string) => typeof url === 'string' && url ? [{ type: 'image_url', image_url: { url }, frame_type }] : []
  const frames = [...frame(first, 'first_frame'), ...frame(last, 'last_frame')]
  const body = {
    ...rest,
    model,
    ...(duration !== undefined ? { duration: duration === 'auto' ? -1 : Number(duration) } : {}),
    ...(frames.length ? { frame_images: frames } : {}),
    ...(references.length ? { input_references: references } : {}),
  }
  const r = await orFetch('/videos', { method: 'POST', body: JSON.stringify(body) })
  if (!r.ok) throw new OrError(describe(r.body, r.status), r.status)
  const job = r.body as { id: string; polling_url?: string }
  const url = job.polling_url ? new URL(job.polling_url, OR_ORIGIN).toString() : `${OR_API}/videos/${job.id}`
  return { id: job.id, url }
}

type VideoJob = { id: string; status: string; error?: string; unsigned_urls?: string[]; usage?: { cost?: number | null } }

/**
 * Where a video job stands. Finished files are fetched with the key, from OpenRouter's own
 * content URL; `auth` carries the header for that download and is only used on openrouter.ai.
 */
export async function orVideoStatus(url: string) {
  const r = await orFetch(url, { signal: AbortSignal.timeout(30_000) })
  // A rate limit or a hiccup isn't the video failing: the next poll tries again.
  if (r.status === 429 || r.status >= 500) throw new OrError(describe(r.body, r.status), 503)
  if (!r.ok) throw new OrError(describe(r.body, r.status), r.status)
  const job = r.body as VideoJob
  switch (job.status) {
    case 'pending': return { state: 'queued' as const }
    case 'in_progress': return { state: 'running' as const }
    case 'completed': {
      const list = job.unsigned_urls?.length ? job.unsigned_urls : ['']
      const videos = list.map((u, i) => ({ url: u.startsWith(`${OR_API}/`) ? u : `${OR_API}/videos/${job.id}/content?index=${i}`, content_type: 'video/mp4' }))
      const { key } = await orKey()
      return { state: 'done' as const, body: { videos }, cost: typeof job.usage?.cost === 'number' ? job.usage.cost : undefined, auth: { origin: `${OR_ORIGIN}/`, headers: { Authorization: `Bearer ${key}` } } }
    }
    case 'cancelled': return { state: 'failed' as const, error: 'OpenRouter canceled this video.' }
    case 'expired': return { state: 'failed' as const, error: 'This video expired on OpenRouter before it was saved.' }
    default: return { state: 'failed' as const, error: job.error || 'The model couldn’t make this video. Try again or reword the prompt.' }
  }
}

// ---------- Image runs ----------
/**
 * OpenRouter answers an image request only when the image is ready, while the studio tracks
 * jobs by polling. So each run is a request kept open in this process; polling reads its
 * outcome. Finished outcomes are kept for an hour so a download retry can read them again.
 */
type Outcome = { state: 'done'; body: { images: { url: string; content_type?: string }[] }; cost?: number } | { state: 'failed'; error: string }
type Run = { controller: AbortController; outcome?: Outcome; done: Promise<void> }
const runs = ((globalThis as unknown as { __orRuns?: Map<string, Run> }).__orRuns ??= new Map())
const RUN_URL = 'openrouter://runs/'

type Data = { data?: { b64_json?: string; url?: string; media_type?: string }[]; usage?: { cost?: number } }

export async function orSubmit(model: string, input: Record<string, unknown>): Promise<{ id: string; url: string }> {
  if (!(await orKey()).key) throw new OrError('Add your OpenRouter API key in Settings to use OpenRouter models.', 401)
  // An id OpenRouter doesn't list (a removed model, or a video model the last crawl missed) stops here, not at /images.
  if (!(await getOrCatalog()).docs[orModelOf(model).id]) throw new OrError(`OpenRouter doesn’t list ${model} any more. Pick another model.`, 404)
  const { input_references: refs, ...rest } = input
  const body = {
    ...rest,
    model: orModelOf(model).id,
    ...(Array.isArray(refs) && refs.length ? { input_references: refs.map(url => ({ type: 'image_url', image_url: { url: String(url) } })) } : {}),
  }
  const id = randomUUID()
  let settle!: () => void
  const run: Run = { controller: new AbortController(), done: new Promise<void>(r => (settle = r)) }
  runs.set(id, run)
  const finish = (outcome: Outcome) => { run.outcome = outcome; settle(); setTimeout(() => runs.delete(id), 6 * 3600_000).unref?.() }
  orFetch('/images', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.any([run.controller.signal, AbortSignal.timeout(10 * 60_000)]) })
    .then(r => {
      if (!r.ok) return finish({ state: 'failed', error: describe(r.body, r.status) })
      const d = r.body as Data
      // Without media_type, the saved file's type is read from its bytes.
      const images = (d.data ?? []).map(x => ({ url: x.url ?? `data:${x.media_type ?? 'image/*'};base64,${x.b64_json ?? ''}`, content_type: x.media_type })).filter(x => x.url.length > 30)
      finish({ state: 'done', body: { images }, cost: typeof d.usage?.cost === 'number' ? d.usage.cost : undefined })
    })
    .catch((e: Error) => finish({ state: 'failed', error: run.controller.signal.aborted ? 'Canceled.' : e.name === 'TimeoutError' ? 'OpenRouter took more than 10 minutes, so the studio stopped waiting.' : `Couldn’t reach OpenRouter: ${e.message}` }))
  return { id, url: `${RUN_URL}${id}` }
}

export function orStatus(url: string): { state: 'running' } | Outcome {
  const run = runs.get(url.slice(RUN_URL.length))
  if (!run) return { state: 'failed', error: 'The studio restarted while OpenRouter was working on this, so the result was lost. Any charge shows at openrouter.ai/activity.' }
  return run.outcome ?? { state: 'running' }
}

/** Resolves when an image run finishes (or immediately for an unknown one), so the result can be saved right away. */
export function orWhenDone(url: string): Promise<void> {
  return runs.get(url.slice(RUN_URL.length))?.done ?? Promise.resolve()
}

export function orCancel(url: string) {
  runs.get(url.slice(RUN_URL.length))?.controller.abort()
}
