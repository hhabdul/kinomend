import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Job, MediaKind, Output, Spend } from '../types'
import { safeDownload } from './download'
import { forgetOrBalance } from './openrouter'
import * as providers from './providers'
import { getJob, listJobs, MEDIA_DIR, patchJob } from './store'

const g = globalThis as unknown as { __polling?: Map<string, Promise<Job | undefined>> }
const polling = (g.__polling ??= new Map())

/**
 * Bring a job up to date with fal. Safe to call often and concurrently: one refresh per job
 * runs at a time, and finished jobs are returned as they are.
 */
export function refreshJob(id: string): Promise<Job | undefined> {
  const running = polling.get(id)
  if (running) return running
  const p = (async () => {
    const job = await getJob(id)
    if (!job || job.status === 'done' || job.status === 'failed' || job.status === 'canceled') return job
    // Every write below only lands while the job is still active, so a cancel always wins.
    const patch = (p: Partial<Job>) => patchJob(id, p, isActive)
    // Submitting: the job is saved a moment before the provider's request id arrives.
    // While this server is still sending it (a big upload can take minutes), it isn't lost.
    if (!job.statusUrl) return submitting.has(id) || Date.now() - job.createdAt < 120_000 ? job : patch({ status: 'failed', error: 'This job never reached the provider.' })
    try {
      const p = await providers.poll(job)
      if (p.state === 'retry') return job
      if (p.state === 'queued') return patch({ status: 'queued', queuePosition: p.queuePosition })
      if (p.state === 'running') return job.status === 'running' && job.stage === p.stage ? job : patch({ status: 'running', queuePosition: undefined, stage: p.stage })
      if (p.state === 'failed') return patch({ status: 'failed', error: p.error, finishedAt: Date.now(), ...(p.retryAt ? { retryAt: p.retryAt } : {}) })
      let outputs: Output[]
      try {
        outputs = await saveOutputs(job.id, p.body, p.auth)
      } catch (error) {
        // The result exists at the provider; a download hiccup is retried on the next polls before giving up.
        const tries = (job.downloadTries ?? 0) + 1
        if (tries < 6) return patch({ downloadTries: tries })
        return patch({ status: 'failed', error: `Couldn’t download the result: ${(error as Error).message}`, finishedAt: Date.now() })
      }
      const text = findText(p.body)
      if (!outputs.length && !text) return patch({ status: 'failed', error: 'The model finished without returning any media.', finishedAt: Date.now() })
      if (job.provider === 'openrouter') forgetOrBalance()
      // When the provider says what it charged, that replaces the estimate in spend totals.
      return patch({ status: 'done', outputs, text, finishedAt: Date.now(), queuePosition: undefined, stage: undefined, ...(p.cost != null ? { estCost: p.cost } : {}) })
    } catch (error) {
      const e = error as Error & { status?: number }
      // Transient network trouble: leave the job as it is and try again on the next poll.
      if (!e.status || e.status >= 500) return job
      return patch({ status: 'failed', error: e.message, finishedAt: Date.now() })
    }
  })().finally(() => polling.delete(id))
  polling.set(id, p)
  return p
}

const isActive = (j: Job) => j.status === 'queued' || j.status === 'running'

/** Jobs this server is still sending to their provider. */
const gs = globalThis as unknown as { __submitting?: Set<string> }
export const submitting = (gs.__submitting ??= new Set())

/**
 * What today's runs commit you to: finished runs plus those still queued or running (they will be
 * billed too). Used by the daily limit, so ten quick clicks can't each see the same old total.
 */
export async function committedToday(): Promise<number> {
  const today = dayKey(Date.now())
  return (await listJobs())
    .filter(j => (j.status === 'done' || j.status === 'queued' || j.status === 'running') && dayKey(j.createdAt) === today)
    .reduce((sum, j) => sum + (j.estCost ?? 0), 0)
}

/** Results are only downloaded from public https hosts, never from this machine or the local network. */
export function isSafeMediaUrl(raw: string): boolean {
  let u: URL
  try { u = new URL(raw) } catch { return false }
  if (u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h === '::') return false
  return true
}

type Found = { url: string; contentType?: string; width?: number; height?: number; key: string }

/** Walk any result shape and collect media files ({url, content_type}) in order. Inline "data:" images count too. */
export function findMedia(body: unknown): Found[] {
  const found: Found[] = []
  const seen = new Set<string>()
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 6 || v == null) return
    if (Array.isArray(v)) { v.forEach(x => walk(x, key, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (typeof o.url === 'string' && /^(https?:\/\/|data:(image|video|audio)\/)/.test(o.url)) {
        if (!seen.has(o.url)) {
          seen.add(o.url)
          found.push({ url: o.url, contentType: typeof o.content_type === 'string' ? o.content_type : undefined, width: num(o.width), height: num(o.height), key })
        }
        return
      }
      for (const [k, x] of Object.entries(o)) walk(x, k, depth + 1)
      return
    }
    if (typeof v === 'string' && /^https?:\/\/\S+\.(png|jpe?g|webp|gif|mp4|webm|mov|mp3|wav|aac|m4a|flac|ogg|glb)(\?|$)/i.test(v) && !seen.has(v)) {
      seen.add(v)
      found.push({ url: v, key })
    }
  }
  walk(body, '', 0)
  // Thumbnails and masks are by-products; drop them when the real result is there too.
  const main = found.filter(f => !/thumb|preview|mask|poster/i.test(f.key))
  return main.length ? main : found
}

function num(v: unknown) { return typeof v === 'number' && Number.isFinite(v) ? v : undefined }

function findText(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const o = body as Record<string, unknown>
  for (const k of ['output', 'text', 'transcript', 'prompt', 'result', 'note']) if (typeof o[k] === 'string' && (o[k] as string).length) return o[k] as string
  return undefined
}

export function kindOf(contentType: string | undefined, url: string): MediaKind {
  const ct = contentType ?? ''
  if (ct.startsWith('image/')) return 'image'
  if (ct.startsWith('video/')) return 'video'
  if (ct.startsWith('audio/')) return 'audio'
  const ext = path.extname(new URL(url, 'http://x').pathname).toLowerCase()
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(ext)) return 'image'
  if (/\.(mp4|webm|mov|mkv)$/.test(ext)) return 'video'
  if (/\.(mp3|wav|aac|m4a|flac|ogg)$/.test(ext)) return 'audio'
  return 'other'
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/flac': 'flac', 'model/gltf-binary': 'glb' }

/** An image's type from its first bytes, for providers that don't say. */
function sniff(b: Buffer): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  if (b.subarray(0, 3).toString() === 'GIF') return 'image/gif'
  if (/^\s*(<\?xml|<svg)/.test(b.subarray(0, 100).toString())) return 'image/svg+xml'
  return 'application/octet-stream'
}

async function saveOutputs(jobId: string, body: unknown, auth?: { origin: string; headers: Record<string, string> }): Promise<Output[]> {
  const dir = path.join(MEDIA_DIR, jobId)
  await fs.mkdir(dir, { recursive: true })
  const outputs: Output[] = []
  for (const [i, f] of findMedia(body).filter(m => m.url.startsWith('data:') || isSafeMediaUrl(m.url)).entries()) {
    const inline = f.url.match(/^data:([\w.+-]+\/[\w.+*-]+)?(?:;[^,]*)?;base64,([\s\S]*)$/)
    let data: Buffer, contentType: string, urlExt = ''
    if (inline) {
      data = Buffer.from(inline[2], 'base64')
      contentType = f.contentType ?? (inline[1] && !inline[1].endsWith('/*') ? inline[1] : sniff(data))
    } else {
      // Checked at connect time and on every redirect: never this Mac or the local network.
      const res = await safeDownload(f.url, auth)
      if (res.status < 200 || res.status >= 300) throw new Error(`the provider’s file server answered ${res.status}`)
      contentType = (f.contentType ?? res.contentType).split(';')[0]
      urlExt = path.extname(new URL(f.url).pathname).slice(1).toLowerCase()
      data = res.data
    }
    if (!data.length) throw new Error('the file came back empty')
    const ext = EXT[contentType] ?? (urlExt && urlExt.length <= 4 ? urlExt : 'bin')
    const fileName = `${String(i + 1).padStart(2, '0')}.${ext}`
    await fs.writeFile(path.join(dir, fileName), data)
    // Inline images have no remote copy worth keeping (and would bloat jobs.json).
    outputs.push({ kind: kindOf(contentType, inline ? `x.${ext}` : f.url), url: `/api/media/${jobId}/${fileName}`, remoteUrl: inline ? undefined : f.url, contentType, width: f.width, height: f.height, fileName })
  }
  return outputs
}

export async function computeSpend(): Promise<Spend> {
  const jobs = (await listJobs()).filter(j => j.status === 'done' && j.estCost)
  const now = new Date()
  const today = dayKey(now.getTime())
  const month = today.slice(0, 7)
  const byModel = new Map<string, { endpoint: string; title: string; usd: number; runs: number }>()
  const byDay = new Map<string, number>()
  let t = 0, m = 0, all = 0
  for (const j of jobs) {
    const usd = j.estCost ?? 0
    const d = dayKey(j.createdAt)
    all += usd
    if (d === today) t += usd
    if (d.startsWith(month)) m += usd
    byDay.set(d, (byDay.get(d) ?? 0) + usd)
    const row = byModel.get(j.endpoint) ?? { endpoint: j.endpoint, title: j.modelTitle, usd: 0, runs: 0 }
    row.usd += usd; row.runs += 1
    byModel.set(j.endpoint, row)
  }
  const days = Array.from({ length: 30 }, (_, i) => dayKey(now.getTime() - (29 - i) * 86400000))
  return {
    today: t, month: m, total: all,
    byModel: [...byModel.values()].sort((a, b) => b.usd - a.usd),
    byDay: days.map(day => ({ day, usd: byDay.get(day) ?? 0 })),
  }
}

export function dayKey(ms: number) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export async function deleteMedia(jobs: Job[]) {
  await Promise.all(jobs.map(j => fs.rm(path.join(MEDIA_DIR, j.id), { recursive: true, force: true })))
}
