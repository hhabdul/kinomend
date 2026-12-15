'use client'
import type { AppUpdate, AssistantId, AssistantStatus, BlenderSetup, CastMember, Collection, MacSetup, CatalogModel, ChatSummary, ChatThread, CodexStatus, CustomModel, CustomProviderKind, Job, Mode, ModelSchema, OrBalance, PublicCustomProvider, PublicSettings, Spend } from '../types'
import type { FinishSettings } from '../finish'
import type { Brief, FilmAbilities, PublicFilm, PublicShot } from '../films'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, { ...init, headers: init?.body instanceof FormData ? init.headers : { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  } catch (e) {
    if (init?.signal?.aborted) throw e
    throw new ApiError('The studio server isn’t responding. Is it still running?', 0)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `Request failed (${res.status}).`, res.status)
  return body as T
}

const schemaCache = new Map<string, Promise<ModelSchema>>()
let catalogCache: Promise<{ fetchedAt: number; models: CatalogModel[] }> | null = null

export type ProviderPreset = { id: string; name: string; kind: CustomProviderKind; baseUrl: string; keyUrl: string; models: Pick<CustomModel, 'id' | 'mode'>[] }
type ProviderInput = { name?: string; kind?: CustomProviderKind; baseUrl?: string; key?: string; models?: CustomModel[] }

export type FilmAction = 'make' | 'pause' | 'resume' | 'stop' | 'retry' | 'replan'
export type ShotEdit = { line?: string; picture?: string; action?: string; move?: string; video?: boolean; redo?: 'picture' | 'voice' | 'motion' | 'all'; drop?: true }

export type LocalVoice = { id: string; name: string; lang: string; quality: 'premium' | 'enhanced' | 'standard' }
export type VoiceSpeed = 'slow' | 'normal' | 'fast'
type Made = { job: Job; ref: string }

export const api = {
  /** Sounds made on this computer: beats, sound effects, voiceovers and recordings. Nothing is charged. */
  audio: {
    beat: (spec: unknown, seconds: number, signal?: AbortSignal) => call<Made>('/api/audio/beat', { method: 'POST', body: JSON.stringify({ spec, seconds }), signal }),
    effect: (effect: string, signal?: AbortSignal) => call<Made>('/api/audio/effect', { method: 'POST', body: JSON.stringify({ effect }), signal }),
    voices: (fresh = false) => call<{ voices: LocalVoice[]; maxChars: number }>(fresh ? '/api/audio/voice?fresh=1' : '/api/audio/voice'),
    voice: (text: string, voice: string | undefined, speed: VoiceSpeed, signal?: AbortSignal) => call<Made>('/api/audio/voice', { method: 'POST', body: JSON.stringify({ text, voice, speed }), signal }),
    /** The words read aloud, to listen to before keeping them. */
    hear: async (text: string, voice: string | undefined, speed: VoiceSpeed, signal?: AbortSignal): Promise<Blob> => {
      let res: Response
      try {
        res = await fetch('/api/audio/voice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, speed, preview: true }), signal })
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e
        throw new ApiError('The studio server isn’t responding. Is it still running?', 0)
      }
      if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status}).`, res.status)
      return res.blob()
    },
    record: (url: string, signal?: AbortSignal) => call<Made>('/api/audio/record', { method: 'POST', body: JSON.stringify({ url }), signal }),
  },
  films: {
    list: () => call<{ films: PublicFilm[]; can: FilmAbilities }>('/api/films'),
    create: (brief: Brief) => call<PublicFilm>('/api/films', { method: 'POST', body: JSON.stringify(brief) }),
    get: (id: string) => call<PublicFilm>(`/api/films/${encodeURIComponent(id)}`),
    act: (id: string, body: { action?: FilmAction; budget?: number; title?: string }) => call<PublicFilm>(`/api/films/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
    editShot: (id: string, shot: string, edit: ShotEdit) => call<PublicShot | { ok: true }>(`/api/films/${encodeURIComponent(id)}/shots/${encodeURIComponent(shot)}`, { method: 'PATCH', body: JSON.stringify(edit) }),
    remove: (id: string, library = false) => call<{ ok: true }>(`/api/films/${encodeURIComponent(id)}${library ? '?library=1' : ''}`, { method: 'DELETE' }),
  },
  assistants: {
    list: (fresh = false) => call<{ assistants: AssistantStatus[] }>(`/api/assistants${fresh ? '?fresh=1' : ''}`),
    act: (id: AssistantId, action: 'install' | 'update' | 'login' | 'logout' | 'autoUpdate', on?: boolean) =>
      call<AssistantStatus>(`/api/assistants/${id}`, { method: 'POST', body: JSON.stringify({ action, on }) }),
  },
  setup: {
    mac: (fresh = false) => call<MacSetup>(`/api/setup${fresh ? '?fresh=1' : ''}`),
    updateTool: (tool: 'blender' | 'ffmpeg') => call<MacSetup>('/api/setup', { method: 'POST', body: JSON.stringify({ action: 'update', tool }) }),
    autoUpdate: (on: boolean) => call<MacSetup>('/api/setup', { method: 'POST', body: JSON.stringify({ action: 'autoUpdate', on }) }),
    blender: (fresh = false) => call<BlenderSetup>(`/api/setup/blender${fresh ? '?fresh=1' : ''}`),
    blenderAction: (action: 'install' | 'test') => call<BlenderSetup>('/api/setup/blender', { method: 'POST', body: JSON.stringify({ action }) }),
    update: (fresh = false) => call<AppUpdate>(`/api/app/update${fresh ? '?fresh=1' : ''}`),
    updateAction: (action: 'prepare' | 'restart' | 'back') => call<AppUpdate | { ok: true }>('/api/app/update', { method: 'POST', body: JSON.stringify({ action }) }),
    updateAuto: (on: boolean) => call<AppUpdate>('/api/app/update', { method: 'POST', body: JSON.stringify({ action: 'auto', on }) }),
  },
  providers: {
    list: () => call<{ providers: PublicCustomProvider[]; presets: ProviderPreset[] }>('/api/providers'),
    add: (p: ProviderInput) => call<PublicCustomProvider>('/api/providers', { method: 'POST', body: JSON.stringify(p) }).finally(() => { catalogCache = null }),
    change: (id: string, p: ProviderInput) => call<PublicCustomProvider>(`/api/providers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(p) }).finally(() => { catalogCache = null }),
    remove: (id: string) => call<{ ok: true }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }).finally(() => { catalogCache = null }),
    discover: (id: string) => call<{ models: { id: string; mode: CustomModel['mode'] | null }[] }>(`/api/providers/${encodeURIComponent(id)}/models`),
  },
  codex: {
    status: (fresh = false) => call<CodexStatus>(`/api/codex/status${fresh ? '?fresh=1' : ''}`),
    login: (method: 'browser' | 'device') => call<NonNullable<CodexStatus['login']>>('/api/codex/login', { method: 'POST', body: JSON.stringify({ method }) }),
    cancelLogin: () => call<{ ok: true }>('/api/codex/login', { method: 'DELETE' }),
    logout: () => call<{ ok: true }>('/api/codex/logout', { method: 'POST' }),
    update: () => call<CodexStatus>('/api/codex/update', { method: 'POST' }),
    chats: () => call<ChatSummary[]>('/api/codex/chats'),
    chat: (id: string) => call<ChatThread>(`/api/codex/chats/${encodeURIComponent(id)}`),
    send: (id: string | null, body: { text: string; images?: string[]; context?: string; model?: string; effort?: string; assistant?: AssistantId }) =>
      call<ChatThread>(id ? `/api/codex/chats/${encodeURIComponent(id)}` : '/api/codex/chats', { method: 'POST', body: JSON.stringify(body) }),
    stop: (id: string) => call<{ ok: true }>(`/api/codex/chats/${encodeURIComponent(id)}?stop=1`, { method: 'DELETE' }),
    remove: (id: string) => call<{ ok: true }>(`/api/codex/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    brain: () => call<{ notes: { id: string; text: string; at: number; by: 'you' | 'director' }[]; board: { endpoint: string; title: string; made: number; kept: number; trashed: number; failed: number }[] }>('/api/codex/brain'),
    remember: (text: string) => call<{ id: string }>('/api/codex/brain', { method: 'POST', body: JSON.stringify({ text }) }),
    forget: (id: string) => call<{ ok: true }>(`/api/codex/brain?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  catalog: (refresh = false) => {
    if (refresh || !catalogCache) {
      catalogCache = call<{ fetchedAt: number; models: CatalogModel[] }>(`/api/catalog${refresh ? '?refresh=1' : ''}`)
      catalogCache.catch(() => { catalogCache = null })
    }
    return catalogCache
  },
  schema: (id: string) => {
    if (!schemaCache.has(id)) {
      const p = call<ModelSchema>(`/api/schema?id=${encodeURIComponent(id)}`)
      p.catch(() => schemaCache.delete(id))
      schemaCache.set(id, p)
    }
    return schemaCache.get(id)!
  },
  generate: (body: { endpoint: string; modelTitle: string; mode: Mode; prompt: string; input: Record<string, unknown>; estCost: number | null; batchId?: string }) =>
    call<Job>('/api/generate', { method: 'POST', body: JSON.stringify(body) }),
  jobs: (q: { mode?: Mode; trash?: boolean; limit?: number } = {}) => {
    const p = new URLSearchParams()
    if (q.mode) p.set('mode', q.mode)
    if (q.trash) p.set('trash', '1')
    if (q.limit) p.set('limit', String(q.limit))
    return call<Job[]>(`/api/jobs?${p}`)
  },
  job: (id: string) => call<Job>(`/api/jobs/${encodeURIComponent(id)}`),
  activeJobs: () => call<Job[]>('/api/jobs?active=1'),
  patchJob: (id: string, patch: { favorite?: boolean; trashed?: boolean }) => call<Job>(`/api/jobs/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteJob: (id: string) => call<{ ok: true }>(`/api/jobs/${id}`, { method: 'DELETE' }),
  retryJob: (id: string) => call<Job>(`/api/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  /** The pictures, clips and voice lines a film or action shot was made from. */
  piecesOf: (id: string) => call<Job[]>(`/api/jobs?of=${encodeURIComponent(id)}`),
  collections: {
    list: () => call<Collection[]>('/api/collections'),
    create: (name: string, jobIds: string[] = []) => call<Collection>('/api/collections', { method: 'POST', body: JSON.stringify({ name, jobIds }) }),
    change: (id: string, change: { name?: string; add?: string[]; remove?: string[] }) => call<Collection>(`/api/collections/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(change) }),
    remove: (id: string) => call<{ ok: true }>(`/api/collections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  cancelJob: (id: string) => call<Job>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  cutout: (url: string) => call<{ url: string; width: number; height: number }>('/api/cutout', { method: 'POST', body: JSON.stringify({ url }) }),
  finish: (id: string, index: number, settings: FinishSettings, textPng: string | null) => call<Job>(`/api/jobs/${id}/finish`, { method: 'POST', body: JSON.stringify({ index, settings, textPng }) }),
  ledExport: (id: string, index: number, size: string, fit: 'fill' | 'fit') => call<{ url: string; fileName: string }>(`/api/jobs/${id}/led`, { method: 'POST', body: JSON.stringify({ index, size, fit }) }),
  upload: (file: File, signal?: AbortSignal) => {
    const form = new FormData()
    form.append('file', file)
    return call<{ url: string; kind: string; name: string }>('/api/upload', { method: 'POST', body: form, signal })
  },
  settings: () => call<PublicSettings>('/api/settings'),
  saveSettings: (patch: Record<string, unknown>) => call<PublicSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  spend: () => call<Spend>('/api/spend'),
  balance: (fresh = false) => call<{ openrouter: OrBalance | null }>(`/api/balance${fresh ? '?fresh=1' : ''}`),
  enhance: (prompt: string, mode: Mode) => call<{ prompt: string }>('/api/enhance', { method: 'POST', body: JSON.stringify({ prompt, mode }) }),
  cast: () => call<CastMember[]>('/api/cast'),
  saveCast: (c: { id?: string; name: string; images: string[] }) => call<CastMember>('/api/cast', { method: 'POST', body: JSON.stringify(c) }),
  deleteCast: (id: string) => call<{ ok: true }>(`/api/cast?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
