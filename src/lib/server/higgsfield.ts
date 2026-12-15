import 'server-only'
import { parsePricing, type Pricing } from '../pricing'
import type { CatalogModel } from '../types'
import { getSettings, read, update } from './store'

/**
 * Higgsfield's pay-per-use API (open.higgsfield.ai).
 *   POST   https://api.higgsfield.ai/{model}                 submit (body = model input)
 *   GET    https://api.higgsfield.ai/requests/{id}/status    progress, and the result when done
 *   POST   https://api.higgsfield.ai/requests/{id}/cancel
 *   POST   https://api.higgsfield.ai/files/generate-upload-url   presigned upload for inputs
 * Auth: "Authorization: Key KEY_ID:KEY_SECRET".
 * The public catalog lists model families with live prices and discounts; each model's page
 * embeds its input JSON schema and pricing note, which we read once and cache.
 */
export const HF_API = 'https://api.higgsfield.ai'
const CATALOG = 'https://dash.higgsfield.ai/api/v2/catalog-models/?page=1&page_size=100'
const SITE = 'https://open.higgsfield.ai'
const MAX_AGE = 12 * 3600 * 1000
export const HF_PREFIX = 'higgsfield:'

/** `evenIfOff`: the saved key even while Higgsfield is switched off in Settings (only to show it there). */
export async function hfKey(opts: { evenIfOff?: boolean } = {}): Promise<{ key: string | null; source: 'settings' | 'env' | null }> {
  const s = await getSettings()
  if (s.higgsfieldOff && !opts.evenIfOff) return { key: null, source: null }
  if (s.higgsfieldKey) return { key: s.higgsfieldKey, source: 'settings' }
  const env = process.env.HF_CREDENTIALS ?? process.env.HF_KEY ?? (process.env.HF_API_KEY && process.env.HF_API_SECRET ? `${process.env.HF_API_KEY}:${process.env.HF_API_SECRET}` : undefined)
  return env ? { key: env, source: 'env' } : { key: null, source: null }
}

class HfError extends Error { constructor(message: string, readonly status = 500) { super(message) } }

function describe(body: unknown, status: number): string {
  const detail = (body as { detail?: unknown })?.detail
  if (detail === 'not_enough_credits' || status === 402) return 'Your Higgsfield API balance is empty. Add credit at open.higgsfield.ai (Billing). It’s separate from Higgsfield subscription credits.'
  if (typeof detail === 'string') return status === 401 ? 'Higgsfield didn’t accept the API key. Check it in Settings.' : detail
  if (Array.isArray(detail)) return detail.map(d => (d as { msg?: string }).msg).filter(Boolean).join('; ')
  if (status === 401) return 'Higgsfield didn’t accept the API key. Check it in Settings.'
  if (status === 403) return 'Not enough Higgsfield API credit. Top up at open.higgsfield.ai.'
  return `Higgsfield returned an error (${status}).`
}

async function hfFetch(path: string, init: RequestInit = {}) {
  const { key } = await hfKey()
  if (!key) throw new HfError('Add your Higgsfield API key in Settings to use Higgsfield models.', 401)
  const url = path.startsWith('http') ? path : `${HF_API}${path}`
  const res = await fetch(url, { ...init, cache: 'no-store', headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  const text = await res.text()
  let body: unknown = text
  try { body = JSON.parse(text) } catch { /* plain text */ }
  return { ok: res.ok, status: res.status, body }
}

export type HfStatus = { status: 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw' | 'canceled'; request_id: string; status_url?: string; cancel_url?: string; error?: string } & Record<string, unknown>

export async function hfSubmit(model: string, input: Record<string, unknown>): Promise<HfStatus> {
  const r = await hfFetch(`/${model}`, { method: 'POST', body: JSON.stringify(input) })
  if (!r.ok) throw new HfError(describe(r.body, r.status), r.status)
  return r.body as HfStatus
}

export async function hfStatus(statusUrl: string): Promise<HfStatus> {
  const r = await hfFetch(statusUrl)
  if (!r.ok) throw new HfError(describe(r.body, r.status), r.status)
  return r.body as HfStatus
}

export async function hfCancel(cancelUrl: string) {
  await hfFetch(cancelUrl, { method: 'POST' }).catch(() => {})
}

/** Upload bytes to Higgsfield's file store; returns a public URL its models can read. */
export async function hfUpload(data: Uint8Array, contentType: string): Promise<string> {
  const r = await hfFetch('/files/generate-upload-url', { method: 'POST', body: JSON.stringify({ content_type: contentType }) })
  if (!r.ok) throw new HfError(describe(r.body, r.status), r.status)
  const slot = r.body as { public_url: string; upload_url: string; upload_headers?: Record<string, string> }
  const put = await fetch(slot.upload_url, { method: 'PUT', body: new Blob([data as BlobPart], { type: contentType }), headers: slot.upload_headers ?? { 'Content-Type': contentType } })
  if (!put.ok) throw new HfError(`Upload to Higgsfield failed (${put.status}).`, put.status)
  return slot.public_url
}

/** A key looks valid when Higgsfield answers anything but 401 for a request that doesn't exist. */
export async function hfCheckKey(key: string): Promise<boolean> {
  const res = await fetch(`${HF_API}/requests/00000000-0000-0000-0000-000000000000/status`, { headers: { Authorization: `Key ${key}` }, cache: 'no-store' }).catch(() => null)
  return !res || res.status !== 401
}

// ---------- Catalog ----------
type Family = {
  catalog_type: string; title: string; description?: string; default_mode_id: string; output_types?: string[]
  company?: { name?: string }; released_on?: string; tags?: string[]
  preview_image?: { url?: string } | null; preview_video?: { thumbnail_url?: string } | null
  pricing?: { primary?: { amount?: string; original_amount?: string | null; discount_percentage?: number | null; unit?: string } }
}
export type HfModelDoc = { id: string; title: string; description: string; category: string; pricingNote: string; schema: Record<string, unknown> | null }
type Cached = { fetchedAt: number; models: CatalogModel[]; docs: Record<string, HfModelDoc> }
const g = globalThis as unknown as { __hf?: Cached; __hfLoading?: Promise<Cached> }

async function getText(url: string) {
  const res = await fetch(url, { cache: 'no-store', headers: { 'User-Agent': 'Mozilla/5.0 (Kinomend studio)', Accept: 'text/html,application/json' } })
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res.text()
}

/** Pull the model's embedded Markdown doc (title, category, pricing, input schema) out of its page. */
function parseModelPage(id: string, html: string): HfModelDoc | null {
  // The page streams React data with escaped strings; unescape the JSON-string encoding.
  let text = html
  try { text = html.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\') } catch { /* keep raw */ }
  const start = text.indexOf(`- **Model ID**: \`${id}\``)
  if (start < 0) return null
  const head = text.lastIndexOf('\n# ', start)
  const doc = text.slice(head >= 0 ? head : start, start + 40000)
  const title = doc.match(/^\s*# (.+)$/m)?.[1]?.trim() ?? id
  const description = doc.match(/^> (.+)$/m)?.[1]?.trim() ?? ''
  const category = doc.match(/\*\*Category\*\*: `?([a-z0-9_-]+)`?/)?.[1] ?? ''
  const pricingNote = doc.match(/## Pricing\s+([\s\S]*?)\n## /)?.[1]?.trim() ?? ''
  let schema: Record<string, unknown> | null = null
  const block = doc.match(/### Input JSON Schema\s+```json\s+([\s\S]*?)```/)
  if (block) { try { schema = JSON.parse(block[1]) } catch { schema = null } }
  return { id, title, description, category, pricingNote, schema }
}

const CATEGORY: Record<string, string> = {
  text2video: 'text-to-video', image2video: 'image-to-video', video2video: 'video-to-video', text2image: 'text-to-image',
  image2image: 'image-to-image', text2audio: 'text-to-audio', text2speech: 'text-to-speech', audio2video: 'audio-to-video',
}
function categoryOf(doc: HfModelDoc, family: Family): string {
  // The endpoint name is the most reliable signal; the page's category field is a fallback.
  const id = doc.id
  if (/text-to-video/.test(id)) return 'text-to-video'
  if (/text-to-image/.test(id)) return 'text-to-image'
  if (/video-edit|video-extend|edit-video|extend|motion-transfer|video-reference/.test(id)) return 'video-to-video'
  if (/image-to-video|first-last-frame|reference-to-video|image-reference/.test(id)) return 'image-to-video'
  if (/image-to-image|\/edit$/.test(id)) return 'image-to-image'
  const c = CATEGORY[doc.category.replace(/[-_]/g, '')]
  if (c) return c
  return family.output_types?.includes('video') ? 'text-to-video' : 'text-to-image'
}

/** 16:9 frame sizes used to turn per-token rates into per-second ones. */
const FRAME: Record<string, [number, number]> = { '480p': [854, 480], '720p': [1280, 720], '1080p': [1920, 1080], '4k': [3840, 2160] }

/**
 * "Per 1,000 video tokens: 480p/720p/1080p $0.014, 4K $0.008" → per-second tiers.
 * Tokens per second = width × height × 24 / 1024. Rates "with video input" are skipped.
 */
function tokenTiers(note: string): Pricing['tiers'] {
  if (!/1,?000 video tokens/i.test(note)) return []
  const tiers: Pricing['tiers'] = []
  const sentences = note.split(/(?<=\.)\s+/).filter(s => /1,?000 video tokens/i.test(s))
  for (const s of sentences) {
    for (const m of s.matchAll(/\$\s?(\d*\.?\d+)/g)) {
      const price = Number(m[1]), at = m.index ?? 0
      const after = s.slice(at, at + 60), before = s.slice(Math.max(0, at - 60), at)
      if (/with video input/i.test(after.split(/[,;]| and /)[0])) continue
      const near = `${before.split(/[;:]/).pop()} ${after.split(/[,;]| and /)[0]}`
      const res = [...near.matchAll(/\b(480p|720p|1080p|4k)\b/gi)].map(r => r[1].toLowerCase())
      for (const r of res.length ? res : ['720p']) {
        const [w, h] = FRAME[r]
        tiers.push({ price: Math.round(price * (w * h * 24 / 1024 / 1000) * 10000) / 10000, res: r })
      }
    }
  }
  return tiers
}

function discounted(p: Pricing, pct: number | null | undefined): Pricing {
  if (!pct || pct <= 0 || pct >= 100) return p
  const k = 1 - pct / 100
  const round = (n: number) => Math.round(n * k * 10000) / 10000
  return { ...p, base: round(p.base), tiers: p.tiers.map(t => ({ ...t, price: round(t.price) })), note: `${p.note} Higgsfield is taking ${pct}% off right now; prices shown include it.` }
}

async function crawl(): Promise<Cached> {
  const families = ((JSON.parse(await getText(CATALOG)) as { results: Family[] }).results ?? [])
    .filter(f => f.catalog_type === 'model' && f.default_mode_id)
  // Each family page links its variants (image-to-video, edit, extend...). Gather every model id.
  const famPages = new Map<string, string>()
  const queue = [...families]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      try { famPages.set(f.default_mode_id, await getText(`${SITE}/models/${f.default_mode_id}/playground`)) } catch { /* skip this family */ }
    }
  }))
  const familyOf = (id: string) => {
    let best: Family | undefined, len = -1
    for (const f of families) {
      const base = f.default_mode_id.split('/').slice(0, -1).join('/') || f.default_mode_id
      if ((id === f.default_mode_id || id.startsWith(`${base}/`)) && base.length > len) { best = f; len = base.length }
    }
    return best
  }
  const ids = new Set<string>(families.map(f => f.default_mode_id))
  for (const html of famPages.values()) for (const m of html.matchAll(/\/models\/([a-z0-9][a-z0-9._/-]*?)\/(?:playground|api)\b/g)) if (familyOf(m[1])) ids.add(m[1])

  const docs: Record<string, HfModelDoc> = {}
  const todo = [...ids]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let id = todo.shift(); id; id = todo.shift()) {
      try {
        const html = famPages.get(id) ?? await getText(`${SITE}/models/${id}/playground`)
        const doc = parseModelPage(id, html)
        if (doc?.schema) docs[id] = doc
      } catch { /* skip */ }
    }
  }))

  const models: CatalogModel[] = []
  for (const doc of Object.values(docs)) {
    const fam = familyOf(doc.id)
    if (!fam) continue
    const primary = fam.pricing?.primary
    let pricing = parsePricing(doc.pricingNote)
    const fromTokens = tokenTiers(doc.pricingNote)
    if (fromTokens.length && !pricing.tiers.some(t => t.res && pricing.unit === 'second')) {
      pricing = { unit: 'second', base: Math.min(...fromTokens.map(t => t.price)), tiers: fromTokens, note: doc.pricingNote }
    }
    const familyPrice = primary?.original_amount ?? primary?.amount
    if (!pricing.base && familyPrice) {
      const usd = Number(familyPrice)
      pricing = { unit: primary?.unit === 'image' ? 'image' : 'second', base: usd, tiers: [{ price: usd }], note: doc.pricingNote }
    }
    pricing = discounted(pricing, primary?.discount_percentage)
    models.push({
      id: `${HF_PREFIX}${doc.id}`,
      provider: 'higgsfield',
      title: `${fam.title}${doc.id === fam.default_mode_id ? '' : ` ${variantName(doc.id)}`}`,
      category: categoryOf(doc, fam),
      lab: fam.company?.name ?? null,
      family: fam.title,
      description: (doc.description || fam.description || '').slice(0, 220),
      thumbnail: fam.preview_image?.url ?? fam.preview_video?.thumbnail_url ?? null,
      date: fam.released_on ?? '',
      tags: fam.tags ?? [],
      pricing,
    })
  }
  // Pair text endpoints with their image-input siblings.
  const have = new Set(models.map(m => m.id))
  for (const m of models) {
    if (m.category === 'text-to-video') {
      const c = m.id.replace('text-to-video', 'image-to-video')
      if (c !== m.id && have.has(c)) m.withImage = c
    }
  }
  return { fetchedAt: Date.now(), models, docs }
}

function variantName(id: string) {
  const last = id.split('/').pop() ?? ''
  return last.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

export async function getHfCatalog(opts: { refresh?: boolean } = {}): Promise<Cached> {
  if (!opts.refresh && g.__hf && Date.now() - g.__hf.fetchedAt < MAX_AGE) return g.__hf
  if (!opts.refresh) {
    const disk = await read<Cached | null>('higgsfield-catalog.json', null)
    if (disk?.models?.length && Date.now() - disk.fetchedAt < MAX_AGE) return (g.__hf = disk)
  }
  g.__hfLoading ??= (async () => {
    try {
      const fresh = await crawl()
      if (!fresh.models.length) throw new Error('Higgsfield catalog came back empty.')
      await update<Cached>('higgsfield-catalog.json', fresh, () => fresh)
      return (g.__hf = fresh)
    } catch (error) {
      const stale = g.__hf ?? await read<Cached | null>('higgsfield-catalog.json', null)
      if (stale?.models?.length) return stale
      throw error
    } finally {
      g.__hfLoading = undefined
    }
  })()
  return g.__hfLoading
}

export async function getHfDoc(id: string): Promise<HfModelDoc | undefined> {
  return (await getHfCatalog()).docs[id]
}
