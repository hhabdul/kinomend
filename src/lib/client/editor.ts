'use client'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { PiecePatch, Project, Stack } from '../editor/model'
import type { AlignHow, Box, Brand, FillSpec, Layout, Preset, SavedLayout, TextSpec } from '../editor/pieces'
import type { TrackPatch } from '../editor/sound'
import type { MarkerColor } from '../editor/marks'
import type { Job } from '../types'
import { ApiError } from './api'

export type HistoryItem = { label: string; author: 'you' | 'claude'; at: number }
export type ProjectView = { project: Project; undo: HistoryItem[]; redo: HistoryItem[]; trashedAt?: number; stacks: Record<string, Stack> }

export type EngineQuote = {
  id: string; kind: 'bridge' | 'rework'; title: string; blurb: string; modelTitle: string
  /** The service and model it runs on; sent back with the take so it runs there. */
  endpoint: string
  available: boolean; reason?: string
  /** Seconds into the clip's file it replaces (padded so the joins blend), and the seconds it bills. */
  from: number; to: number; seconds: number
  resolutions: string[]; resolution: string; costs: Record<string, number | null>
}
export type Quote = { clipId: string; selection: { from: number; to: number }; stack: string | null; basePrompt: string; engines: EngineQuote[] }
export type TakeBody = { clipId: string; from?: number; to?: number; engine: string; endpoint?: string; resolution?: string; change?: string; maxCost?: number }
export type ProjectSummary = Pick<Project, 'id' | 'name' | 'updatedAt' | 'createdAt' | 'canvas'> & { length: number; clips: number; poster: string | null; trashedAt?: number }
export type RenderState = { id: string; projectId: string; version: number; progress: number; state: 'running' | 'done' | 'failed'; job?: Job; error?: string; startedAt: number }

/** An edit as sent to the server: "add" names its file by ref ("job:<id>#1"). */
export type WireOp =
  | { type: 'add'; ref: string; index?: number; in?: number; out?: number }
  | { type: 'split'; at: number }
  | { type: 'trim'; clipId: string; in?: number; out?: number }
  | { type: 'move'; clipId: string; index: number }
  | { type: 'remove'; clipId: string }
  | { type: 'duplicate'; clipId: string }
  | { type: 'rename'; name: string }
  | { type: 'canvas'; width?: number; height?: number; fps?: number; background?: string; wall?: { across: number; down: number } | null }
  | { type: 'take'; clipId: string; take: string }
  /** A picture or video by `ref`, or words (`text`) or a colour (`fill`), drawn by the server. */
  | { type: 'piece.add'; ref?: string; text?: TextSpec; fill?: FillSpec; id?: string; start?: number; length?: number; in?: number; out?: number; box?: Box; loop?: boolean }
  | { type: 'piece.centre'; pieceId: string }
  | { type: 'group'; pieceIds: string[] }
  | { type: 'ungroup'; pieceIds: string[] }
  | { type: 'align'; pieceIds: string[]; how: AlignHow }
  | { type: 'reveal'; pieceIds: string[]; preset: Preset; step?: number }
  /** `set.ref` swaps the file and keeps everything else. */
  | { type: 'piece.set'; pieceId: string; set: Omit<PiecePatch, 'source'> & { ref?: string }; label?: string }
  | { type: 'piece.remove'; pieceId: string }
  | { type: 'piece.duplicate'; pieceId: string; id?: string }
  | { type: 'piece.order'; pieceId: string; index: number }
  | { type: 'piece.split'; pieceId: string; at: number; id?: string }
  | { type: 'arrange'; pieceIds: string[]; layout: Layout | 'saved'; gap?: number; margin?: number; boxes?: Box[] }
  | { type: 'motion'; pieceId: string; preset: Preset; delay?: number }
  /** Music by `ref` (a library creation or an uploaded file); `title` names an uploaded file. */
  | { type: 'music.add'; ref: string; title?: string; id?: string; start?: number; in?: number; out?: number; volume?: number; fadeIn?: number; fadeOut?: number; duck?: boolean; voice?: boolean }
  | { type: 'music.set'; trackId: string; set: TrackPatch; label?: string }
  | { type: 'music.remove'; trackId: string }
  | { type: 'mix'; clipVolume: number }
  | { type: 'beat.cut'; trackId: string; every?: number }
  | { type: 'marker.add'; t: number; name?: string; color?: MarkerColor; id?: string }
  | { type: 'marker.set'; markerId: string; set: { t?: number; name?: string; color?: MarkerColor } }
  | { type: 'marker.remove'; markerId: string }

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try { res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } }) } catch {
    throw new ApiError('The studio server isn’t responding. Is it still running?', 0)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new ApiError((body as { error?: string }).error ?? `Request failed (${res.status}).`, res.status), { view: (body as { view?: ProjectView }).view })
  return body as T
}

const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) })

export const editorApi = {
  list: () => call<ProjectSummary[]>('/api/projects'),
  create: (refs: string[], name?: string) => call<Project>('/api/projects', post({ refs, name })),
  get: (id: string) => call<ProjectView>(`/api/projects/${id}`),
  trash: (id: string, trashed: boolean) => call<ProjectView>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ trashed }) }),
  remove: (id: string) => call<{ ok: true }>(`/api/projects/${id}`, { method: 'DELETE' }),
  edit: (id: string, ops: WireOp[], baseVersion?: number, label?: string) => call<ProjectView>(`/api/projects/${id}/ops`, post({ ops, baseVersion, author: 'you', label })),
  /** A copy laid out for another size. */
  resize: (id: string, width: number, height: number) => call<Project>(`/api/projects/${id}/resize`, post({ width, height })),
  brand: () => call<Brand>('/api/brand'),
  setBrand: (change: Partial<Brand>) => call<Brand>('/api/brand', { method: 'PUT', body: JSON.stringify(change) }),
  layouts: () => call<SavedLayout[]>('/api/layouts'),
  saveLayout: (name: string, boxes: Box[]) => call<SavedLayout>('/api/layouts', post({ name, boxes })),
  renameLayout: (id: string, name: string) => call<SavedLayout>(`/api/layouts/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  removeLayout: (id: string) => call<{ ok: true }>(`/api/layouts/${id}`, { method: 'DELETE' }),
  /** `expect`: the step's "at", so an Undo on a note only undoes that change. */
  history: (id: string, step: 'undo' | 'redo', expect?: number) => call<ProjectView & { label: string | null }>(`/api/projects/${id}/history`, post({ step, expect })),
  render: (id: string) => call<RenderState>(`/api/projects/${id}/render`, post({})),
  /** What redoing those seconds would replace and cost, per engine. Spends nothing. */
  quote: (id: string, body: { clipId: string; from?: number; to?: number }) => call<Quote>(`/api/projects/${id}/redo`, post(body)),
  /** Starts a paid take. */
  makeTake: (id: string, body: TakeBody) => call<ProjectView>(`/api/projects/${id}/takes`, post({ ...body, author: 'you' })),
  takeAction: (id: string, takeId: string, action: 'stop' | 'check') => call<ProjectView>(`/api/projects/${id}/takes/${takeId}`, post({ action })),
  renderStatus: (id: string) => call<{ render: RenderState | null; freeBytes: number | null }>(`/api/projects/${id}/render`),
}

export const stripUrl = (ref: string) => `/api/editor/strip?ref=${encodeURIComponent(ref)}`
export const waveUrl = (ref: string) => `/api/editor/wave?ref=${encodeURIComponent(ref)}`

const LAST = 'kinomend.editor.last'
export const lastProject = {
  get: () => { try { return localStorage.getItem(LAST) } catch { return null } },
  set: (id: string | null) => { try { if (id) localStorage.setItem(LAST, id); else localStorage.removeItem(LAST) } catch { /* private mode */ } },
}

/**
 * One project, kept live: edits go to the server one at a time (each against the version it was
 * made on), and changes from elsewhere (Claude, another window) arrive over Server-Sent Events.
 */
export function useProject(id: string | null, onError: (message: string) => void) {
  const [view, setView] = useState<ProjectView | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const latest = useRef<ProjectView | null>(null)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const errorRef = useRef(onError)
  useEffect(() => { errorRef.current = onError }, [onError])

  const adopt = useCallback((v: ProjectView) => {
    if (latest.current && latest.current.project.id === v.project.id && v.project.version < latest.current.project.version) return
    latest.current = v
    setView(v)
  }, [])

  useEffect(() => {
    if (!id) return
    let alive = true
    latest.current = null
    editorApi.get(id).then(v => { if (alive) { setMissing(null); adopt(v) } }).catch(e => { if (alive) setMissing((e as Error).message) })
    const es = new EventSource(`/api/projects/${id}/events`)
    es.onmessage = e => { try { adopt(JSON.parse(e.data) as ProjectView) } catch { /* a partial message */ } }
    return () => { alive = false; es.close() }
  }, [id, adopt])

  /** Runs after every edit already sent, so each one is made on top of the last. */
  const queue = useCallback(<T,>(fn: () => Promise<T>) => {
    const next = chain.current.catch(() => {}).then(fn)
    chain.current = next
    setBusy(true)
    next.finally(() => { if (chain.current === next) setBusy(false) }).catch(() => {})
    return next
  }, [])

  const edit = useCallback((ops: WireOp[], label?: string) => queue(async () => {
    const cur = latest.current
    if (!cur) return null
    try {
      const v = await editorApi.edit(cur.project.id, ops, cur.project.version, label)
      adopt(v)
      setFailed(false)
      return v
    } catch (e) {
      const fresh = (e as { view?: ProjectView }).view
      if (fresh) adopt(fresh)
      // A clash just means something else saved first; anything else left this edit unsaved.
      else setFailed(true)
      errorRef.current((e as Error).message)
      return null
    }
  }), [queue, adopt])

  const step = useCallback((dir: 'undo' | 'redo', expect?: number) => queue(async () => {
    const cur = latest.current
    if (!cur) return null
    try {
      const v = await editorApi.history(cur.project.id, dir, expect)
      adopt(v)
      setFailed(false)
      return v.label
    } catch (e) {
      const fresh = (e as { view?: ProjectView }).view
      if (fresh) adopt(fresh)
      errorRef.current((e as Error).message)
      return null
    }
  }), [queue, adopt])

  /** Any other call that answers with the project (a take started, stopped or checked). */
  const send = useCallback((fn: (projectId: string) => Promise<ProjectView>) => queue(async () => {
    const cur = latest.current
    if (!cur) return null
    try {
      const v = await fn(cur.project.id)
      adopt(v)
      return v
    } catch (e) {
      const fresh = (e as { view?: ProjectView }).view
      if (fresh) adopt(fresh)
      errorRef.current((e as Error).message)
      return null
    }
  }), [queue, adopt])

  return { view: id && view?.project.id === id ? view : null, missing: id ? missing : null, busy, failed: id ? failed : false, edit, step, send }
}

/**
 * The playhead: a tiny store so the timecode and the playhead line can follow playback at 60 fps
 * without re-rendering the whole editor.
 */
export class Clock {
  t = 0
  playing = false
  /** Goes up with every jump (a click on the ruler, a frame step), as opposed to playback moving on. */
  jumps = 0
  private subs = new Set<() => void>()
  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn) } }
  set(t: number, playing = this.playing) {
    if (t === this.t && playing === this.playing) return
    this.t = t
    this.playing = playing
    for (const fn of this.subs) fn()
  }
  seek(t: number) {
    this.jumps++
    this.set(Math.max(0, t))
    for (const fn of this.subs) fn()
  }
  play(playing: boolean) { this.set(this.t, playing) }
  /** Tells everyone to look again without moving (the clips moved under a still playhead). */
  refresh() { for (const fn of this.subs) fn() }
}

export function useClock(clock: Clock) {
  const t = useSyncExternalStore(clock.subscribe, () => clock.t, () => 0)
  const playing = useSyncExternalStore(clock.subscribe, () => clock.playing, () => false)
  return { t, playing }
}

export const formatBytes = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`
