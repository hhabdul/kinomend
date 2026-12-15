import 'server-only'
import { PICKS } from '../featured'
import { parsePricing, type Pricing } from '../pricing'
import type { CatalogModel } from '../types'
import { CODEX_MODELS } from './codex/catalog'
import { customCatalog } from './custom'
import { getHfCatalog } from './higgsfield'
import { getOrCatalog } from './openrouter'
import { read, update } from './store'

/**
 * fal's public model catalog (no key needed). Cached in data/catalog.json and refreshed
 * every 12 hours, so new models and price changes appear on their own.
 */
const CATALOG_URL = 'https://fal.ai/api/models'
const MAX_AGE = 12 * 3600 * 1000
const KEEP = new Set([
  'text-to-image', 'image-to-image', 'text-to-video', 'image-to-video', 'video-to-video',
  'text-to-speech', 'text-to-audio', 'audio-to-video', 'video-to-audio', 'audio-to-audio', 'speech-to-speech',
  'image-to-3d', 'text-to-3d',
])

type RawItem = {
  id: string; title: string; category: string; modelLab?: string | null; modelFamily?: string | null
  shortDescription?: string; thumbnailUrl?: string; date?: string; tags?: string[]
  pricingInfoOverride?: string | null; deprecated?: boolean; removed?: boolean; kind?: string; status?: string
}
type Cached = { fetchedAt: number; models: CatalogModel[] }

const g = globalThis as unknown as { __catalog?: Cached; __catalogLoading?: Promise<Cached> }

async function fetchPage(page: number): Promise<{ items: RawItem[]; pages: number }> {
  const res = await fetch(`${CATALOG_URL}?page=${page}&total=40`, { cache: 'no-store', headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`fal catalog page ${page}: ${res.status}`)
  return res.json()
}

async function fetchAll(): Promise<RawItem[]> {
  const first = await fetchPage(1)
  const pages = Math.min(first.pages ?? 1, 200)
  const items = [...first.items]
  const queue = Array.from({ length: pages - 1 }, (_, i) => i + 2)
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) items.push(...(await fetchPage(p)).items)
  }))
  return items
}

/** Text → image/video endpoints get a sibling that accepts an image, when fal has one. */
function pairWithImage(models: CatalogModel[]) {
  const ids = new Set(models.map(m => m.id))
  const explicit = new Map(PICKS.filter(p => p.withImage).map(p => [p.id, p.withImage!]))
  for (const m of models) {
    if (explicit.has(m.id)) { m.withImage = explicit.get(m.id); continue }
    const candidates = m.category === 'text-to-video'
      ? [m.id.replace('text-to-video', 'image-to-video'), `${m.id}/image-to-video`]
      : m.category === 'text-to-image'
        ? [m.id.replace('text-to-image', 'edit'), m.id.replace('text-to-image', 'edit-image'), m.id.replace('text-to-image', 'image-to-image'), `${m.id}/edit`]
        : []
    m.withImage = candidates.find(c => c !== m.id && ids.has(c))
  }
}

function trim(items: RawItem[]): CatalogModel[] {
  const seen = new Set<string>()
  const models: CatalogModel[] = []
  for (const i of items) {
    if (seen.has(i.id) || i.deprecated || i.removed || !KEEP.has(i.category)) continue
    if (i.kind && i.kind !== 'inference') continue
    seen.add(i.id)
    models.push({
      id: i.id,
      provider: 'fal',
      title: i.title,
      category: i.category,
      lab: i.modelLab ?? null,
      family: i.modelFamily ?? null,
      description: (i.shortDescription ?? '').slice(0, 220),
      thumbnail: i.thumbnailUrl ?? null,
      date: i.date ?? '',
      tags: i.tags ?? [],
      pricing: withOverride(i.id, parsePricing(i.pricingInfoOverride)),
    })
  }
  models.sort((a, b) => b.date.localeCompare(a.date))
  pairWithImage(models)
  return models
}

/** Our own price estimate wins where fal bills by tokens or words it unusually. */
function withOverride(id: string, p: Pricing): Pricing {
  const pick = PICKS.find(x => x.id === id || x.withImage === id)
  if (!pick?.price) return p
  if (p.unit !== 'unknown' && p.unit !== 'tokens' && p.base > 0 && !/per \d+ seconds|per started \d+ megapixel/i.test(p.note)) return p
  return { ...p, unit: pick.price.unit, base: pick.price.usd, tiers: [{ price: pick.price.usd }] }
}

async function getFalCatalog(opts: { refresh?: boolean } = {}): Promise<Cached> {
  if (!opts.refresh && g.__catalog && Date.now() - g.__catalog.fetchedAt < MAX_AGE) return g.__catalog
  if (!opts.refresh) {
    const disk = await read<Cached | null>('catalog.json', null)
    if (disk && Date.now() - disk.fetchedAt < MAX_AGE && disk.models?.length) return (g.__catalog = disk)
  }
  g.__catalogLoading ??= (async () => {
    try {
      const models = trim(await fetchAll())
      const fresh = { fetchedAt: Date.now(), models }
      await update<Cached>('catalog.json', fresh, () => fresh)
      return (g.__catalog = fresh)
    } catch (error) {
      // Offline or fal is down: keep using whatever we had, however old.
      const stale = g.__catalog ?? await read<Cached | null>('catalog.json', null)
      if (stale?.models?.length) return stale
      throw error
    } finally {
      g.__catalogLoading = undefined
    }
  })()
  return g.__catalogLoading
}

/** fal's catalog plus Higgsfield's, OpenRouter's and the ChatGPT plan's (Codex) models. Any side failing leaves the others usable. */
export async function getCatalog(opts: { refresh?: boolean } = {}): Promise<Cached> {
  const [falSide, ...others] = await Promise.allSettled([getFalCatalog(opts), getHfCatalog(opts), getOrCatalog(opts), customCatalog().then(models => ({ models }))])
  const falModels = falSide.status === 'fulfilled' ? falSide.value.models : []
  const otherModels = others.flatMap(o => o.status === 'fulfilled' ? o.value.models : [])
  const fetchedAt = falSide.status === 'fulfilled' ? falSide.value.fetchedAt : Date.now()
  // Codex's own entries are always there: they need no catalog fetch.
  return { fetchedAt, models: [...CODEX_MODELS, ...falModels, ...otherModels] }
}

export async function getModel(id: string): Promise<CatalogModel | undefined> {
  return (await getCatalog()).models.find(m => m.id === id)
}
