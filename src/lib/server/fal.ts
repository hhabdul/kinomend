import 'server-only'
import path from 'node:path'
import { createFalClient } from '@fal-ai/client'
import { assertPaidAllowed } from './planOnly'
import { getSettings } from './store'

/** The fal key: Settings first (pasted in the app), then the FAL_KEY environment variable. */
export async function falKey(): Promise<{ key: string | null; source: 'settings' | 'env' | null }> {
  const s = await getSettings()
  if (s.falKey) return { key: s.falKey, source: 'settings' }
  if (process.env.FAL_KEY) return { key: process.env.FAL_KEY, source: 'env' }
  return { key: null, source: null }
}

export class FalError extends Error {
  constructor(message: string, readonly status = 500) { super(message) }
}

async function requireKey() {
  const { key } = await falKey()
  if (!key) throw new FalError('Add your fal API key in Settings to start creating.', 401)
  return key
}

/** fal's error bodies vary: {detail: string}, {detail: [{msg, loc}]}, or plain text. */
export function describeError(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const detail = (body as { detail?: unknown }).detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) {
      return detail.map(d => {
        const item = d as { msg?: string; loc?: (string | number)[] }
        const where = item.loc?.filter(x => x !== 'body').join('.')
        return where ? `${where}: ${item.msg}` : item.msg
      }).filter(Boolean).join('; ')
    }
    const message = (body as { message?: unknown; error?: unknown }).message ?? (body as { error?: unknown }).error
    if (typeof message === 'string') return message
  }
  if (status === 401 || status === 403) return 'fal rejected the API key. Check it in Settings.'
  if (status === 402) return 'Your fal balance is empty. Top up at fal.ai/dashboard/billing.'
  return `fal returned an error (${status}).`
}

async function falFetch(url: string, init: RequestInit = {}) {
  const key = await requireKey()
  const res = await fetch(url, { ...init, headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) }, cache: 'no-store' })
  const text = await res.text()
  let body: unknown = text
  try { body = JSON.parse(text) } catch { /* plain text */ }
  return { ok: res.ok, status: res.status, body }
}

export type Submitted = { request_id: string; status_url: string; response_url: string; cancel_url: string }

export async function submit(endpoint: string, input: Record<string, unknown>): Promise<Submitted> {
  const r = await falFetch(`https://queue.fal.run/${endpoint}`, { method: 'POST', body: JSON.stringify(input) })
  if (!r.ok) throw new FalError(describeError(r.body, r.status), r.status)
  return r.body as Submitted
}

export async function status(statusUrl: string) {
  const r = await falFetch(statusUrl)
  if (!r.ok) throw new FalError(describeError(r.body, r.status), r.status)
  return r.body as { status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED'; queue_position?: number; error?: string }
}

export async function result(responseUrl: string) {
  const r = await falFetch(responseUrl)
  return r
}

export async function cancel(cancelUrl: string) {
  await falFetch(cancelUrl, { method: 'PUT' }).catch(() => {})
}

/** Run a short synchronous request (prompt helper). */
export async function run(endpoint: string, input: Record<string, unknown>) {
  await assertPaidAllowed('fal')
  const r = await falFetch(`https://fal.run/${endpoint}`, { method: 'POST', body: JSON.stringify(input) })
  if (!r.ok) throw new FalError(describeError(r.body, r.status), r.status)
  return r.body as Record<string, unknown>
}

export async function uploadBlob(blob: Blob): Promise<string> {
  const key = await requireKey()
  const client = createFalClient({ credentials: key })
  return client.storage.upload(blob)
}

export function contentTypeFor(file: string): string {
  const ext = path.extname(file).toLowerCase().slice(1)
  return ({
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska',
    mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg',
    glb: 'model/gltf-binary', json: 'application/json', txt: 'text/plain',
  } as Record<string, string>)[ext] ?? 'application/octet-stream'
}
