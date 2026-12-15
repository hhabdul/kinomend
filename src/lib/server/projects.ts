import 'server-only'
import { execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { apply, cleanText, describe, resized, EDITOR_ENDPOINT, emptyProject, hasContent, HISTORY, projectLength, type Author, type Op, type PiecePatch, type Project, type ProjectFile, type Source, type Stack } from '../editor/model'
import { ALIGNS, DEFAULT_BRAND, LAYOUTS, PRESETS, textStyle, type AlignHow, type Box, type FillSpec, type Key, type Layout, type Preset, type TextSpec } from '../editor/pieces'
import type { AudioSource, TrackPatch } from '../editor/sound'
import { isMarkerColor, isMarkerId, MARKER_COLORS, type MarkerColor } from '../editor/marks'
import type { Job } from '../types'
import { beatsOf } from './beats'
import { LOUDNESS, measure } from './films/render'
import { getBrand } from './brand'
import { cardUrl } from './cards'
import { renderGraph } from './compose'
import { cutout } from './finish'
import { DATA_DIR, getJob, MEDIA_DIR, mediaFile, newId, saveJob } from './store'
import { missingProgram } from './platform'

const run = promisify(execFile)
const DIR = path.join(DATA_DIR, 'projects')
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })

export type HistoryItem = { label: string; author: Author; at: number }
/** What the editor needs: the project plus the labels of what Undo and Redo would do. */
export type ProjectView = { project: Project; undo: HistoryItem[]; redo: HistoryItem[]; trashedAt?: number; stacks: Record<string, Stack> }
export const view = (f: ProjectFile): ProjectView => {
  const items = (steps: ProjectFile['undo']) => steps.slice(-30).map(({ label, author, at }) => ({ label, author, at }))
  return { project: f.project, undo: items(f.undo), redo: items(f.redo), trashedAt: f.trashedAt, stacks: f.stacks ?? {} }
}

type G = { __strips?: Map<string, Promise<void>>; __renderStarts?: Map<string, Promise<RenderState>>; __projLocks?: Map<string, Promise<unknown>>; __projEvents?: EventEmitter; __probe?: Map<string, Promise<Probe>>; __renders?: Map<string, RenderState> }
const g = globalThis as unknown as G
const events = (g.__projEvents ??= new EventEmitter().setMaxListeners(100))
const locks = (g.__projLocks ??= new Map())

/** Live updates: the browser listens, so edits from Claude show up as they happen. */
/** Tells every open editor about a change that was saved. */
export const announce = (f: ProjectFile) => { const v = view(f); events.emit(f.project.id, v); return v }

export function onProjectChange(id: string, fn: (v: ProjectView) => void) {
  events.on(id, fn)
  return () => { events.off(id, fn) }
}

/** One change at a time per project. */
export function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  locks.set(id, next)
  return next
}

/** Where a project's takes, and the frames and clips sent to make them, are kept. */
export const editDir = (id: string) => path.join(MEDIA_DIR, `edit-${id}`)

export const fileOf = (id: string) => {
  if (!/^p[a-z0-9]{6,30}$/.test(id)) throw fail('That project doesn’t exist.', 404)
  return path.join(DIR, `${id}.json`)
}

export async function readFile(id: string): Promise<ProjectFile> {
  try { return JSON.parse(await fs.readFile(fileOf(id), 'utf8')) as ProjectFile } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail('That project doesn’t exist.', 404)
    throw e
  }
}

export async function writeFile(f: ProjectFile) {
  await fs.mkdir(DIR, { recursive: true })
  const file = fileOf(f.project.id)
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(f))
  await fs.rename(tmp, file)
}

export type ProjectSummary = Pick<Project, 'id' | 'name' | 'updatedAt' | 'createdAt' | 'canvas'> & { length: number; clips: number; poster: string | null; trashedAt?: number }

export async function listProjects(): Promise<ProjectSummary[]> {
  const names = await fs.readdir(DIR).catch(() => [] as string[])
  const out: ProjectSummary[] = []
  for (const n of names.filter(n => n.endsWith('.json'))) {
    try {
      const f = JSON.parse(await fs.readFile(path.join(DIR, n), 'utf8')) as ProjectFile
      const p = f.project
      const first = p.clips[0]?.source
      out.push({ id: p.id, name: p.name, updatedAt: p.updatedAt, createdAt: p.createdAt, canvas: p.canvas, length: projectLength(p), clips: p.clips.length, poster: first ? (first.kind === 'image' ? first.url : stripUrl(first.ref)) : null, trashedAt: f.trashedAt })
    } catch { /* a half-written file: skip */ }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getProject(id: string): Promise<ProjectView> {
  return view(await readFile(id))
}

export async function createProject(name: string, sources: Source[] = []): Promise<Project> {
  const id = newId('p')
  let p = emptyProject(id, name.trim().slice(0, 80) || 'Untitled project')
  for (const s of sources) p = apply(p, { type: 'add', source: s })
  p = { ...p, version: 1 }
  await writeFile({ project: p, undo: [], redo: [] })
  return p
}

/**
 * Applies edits made against `baseVersion`. If someone else (you or Claude) changed the project in
 * between, the edit is refused with the current project so it can be redone on top.
 */
export function editProject(id: string, ops: Op[], opts: { author: Author; baseVersion?: number; label?: string }): Promise<ProjectView> {
  return locked(id, async () => {
    const f = await readFile(id)
    if (opts.baseVersion !== undefined && opts.baseVersion !== f.project.version) {
      throw Object.assign(fail('The project changed while you were editing. Showing the latest version.', 409), { view: view(f) })
    }
    if (!ops.length) return view(f)
    let p = f.project
    for (const op of ops) p = apply(p, op)
    const label = opts.label ?? (ops.length === 1 ? describe(ops[0], f.project) : `${ops.length} edits`)
    f.undo = [...f.undo, { label, author: opts.author, at: Date.now(), before: f.project }].slice(-HISTORY)
    f.redo = []
    f.project = p
    await writeFile(f)
    const v = view(f)
    events.emit(id, v)
    return v
  })
}

/** Steps back (or forward) through the history. Undo and Redo themselves are versions too. */
export function stepHistory(id: string, dir: 'undo' | 'redo', expect?: number): Promise<ProjectView & { label: string | null }> {
  return locked(id, async () => {
    const f = await readFile(id)
    const from = dir === 'undo' ? f.undo : f.redo
    // An Undo on a note means that change: if something else happened since, say so instead.
    if (expect !== undefined && from.at(-1)?.at !== expect) throw Object.assign(fail('Something else changed since. Use Undo in the toolbar to step back through the history.', 409), { view: view(f) })
    const step = from.pop()
    if (!step) return { ...view(f), label: null }
    const to = dir === 'undo' ? f.redo : f.undo
    to.push({ ...step, before: f.project })
    f.project = { ...step.before, version: f.project.version + 1, updatedAt: Date.now() }
    await writeFile(f)
    const v = view(f)
    events.emit(id, v)
    return { ...v, label: step.label }
  })
}

export function setTrashed(id: string, trashed: boolean) {
  return locked(id, async () => {
    const f = await readFile(id)
    f.trashedAt = trashed ? Date.now() : undefined
    await writeFile(f)
  })
}

export function deleteProject(id: string) {
  return locked(id, async () => {
    const f = await readFile(id)
    if (!f.trashedAt) throw fail('Move it to the trash first.', 409)
    await fs.rm(fileOf(id), { force: true })
    // Its takes and the frames sent for them (the runs themselves stay in the library).
    await fs.rm(editDir(id), { recursive: true, force: true })
  })
}

// ---------- Sources ----------
type Probe = { duration: number; width: number; height: number; fps: number; hasAudio: boolean }

function fpsOf(rate: string | undefined) {
  const [a, b] = String(rate ?? '').split('/').map(Number)
  const v = b ? a / b : a
  return Number.isFinite(v) && v > 0 && v <= 240 ? Math.round(v * 1000) / 1000 : 30
}

function probe(file: string, mtime: number): Promise<Probe> {
  const cache = (g.__probe ??= new Map())
  const key = `${file}:${mtime}`
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:stream_tags=rotate:stream_side_data=rotation:format=duration', '-of', 'json', file]).catch(e => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(missingProgram('ffmpeg'), 500)
        throw fail('That file couldn’t be read.', 422)
      })
      const j = JSON.parse(stdout) as { streams?: { codec_type?: string; width?: number; height?: number; r_frame_rate?: string; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[]; format?: { duration?: string } }
      const v = j.streams?.find(s => s.codec_type === 'video')
      if (!v?.width || !v.height) throw fail('That file has no picture.', 422)
      // Phone videos are often stored sideways with a "turn this" note: use the size as shown.
      const turn = Math.abs(Number(v.side_data_list?.find(d => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)) % 180 === 90
      return { duration: Number(j.format?.duration) || 0, width: turn ? v.height : v.width, height: turn ? v.width : v.height, fps: fpsOf(v.r_frame_rate), hasAudio: !!j.streams?.some(s => s.codec_type === 'audio') }
    })())
    cache.get(key)!.catch(() => cache.delete(key))
  }
  return cache.get(key)!
}

/** "job:<id>#<n>" (1-based) or a /api/media URL, turned into a timeline source with its real length and size. */
export async function resolveSource(ref: string): Promise<Source> {
  let job: Job | undefined
  let index = 0
  let url = ref
  const m = ref.match(/^job:([\w-]+)(?:#(\d+))?$/)
  if (m) {
    job = await getJob(m[1])
    if (!job) throw fail('That creation isn’t in the library any more.', 404)
    index = Math.max(0, Number(m[2] ?? 1) - 1)
    const o = job.outputs[index]
    if (!o) throw fail('That creation has no file at that number.', 404)
    url = o.url
  }
  const mm = url.match(/^\/api\/media\/(.+)$/)
  if (!mm) throw fail('Add files from your library.')
  const file = await mediaFile(mm[1].split('/').map(decodeURIComponent))
  if (!file) throw fail('That file isn’t in the library any more.', 404)
  const st = await fs.stat(file)
  const kind = job?.outputs[index]?.kind ?? (/\.(png|jpe?g|webp|gif)$/i.test(file) ? 'image' : /\.(mp4|mov|webm|m4v)$/i.test(file) ? 'video' : null)
  if (kind !== 'video' && kind !== 'image') throw fail('Only videos and images can go on the timeline for now.')
  const p = await probe(file, st.mtimeMs)
  if (kind === 'video' && !(p.duration > 0)) throw fail('That video couldn’t be read.', 422)
  return {
    ref: job ? `job:${job.id}#${index + 1}` : url,
    url,
    kind,
    duration: kind === 'video' ? Math.round(p.duration * 1000) / 1000 : 60,
    width: p.width,
    height: p.height,
    fps: p.fps,
    hasAudio: kind === 'video' && p.hasAudio,
    title: job?.modelTitle ?? path.basename(file),
  }
}

/** The library file a music ref names: "job:<id>#<n>" or a /api/media URL. */
async function soundFile(ref: string): Promise<{ job?: Job; index: number; url: string; file: string }> {
  let job: Job | undefined
  let index = 0
  let url = ref
  const m = ref.match(/^job:([\w-]+)(?:#(\d+))?$/)
  if (m) {
    job = await getJob(m[1])
    if (!job) throw fail('That creation isn’t in the library any more.', 404)
    index = Math.max(0, Number(m[2] ?? 1) - 1)
    const o = job.outputs[index]
    if (!o) throw fail('That creation has no file at that number.', 404)
    url = o.url
  }
  const mm = url.match(/^\/api\/media\/(.+)$/)
  if (!mm) throw fail('Add music from your library or your computer.')
  const file = await mediaFile(mm[1].split('/').map(decodeURIComponent))
  if (!file) throw fail('That file isn’t in the library any more.', 404)
  return { job, index, url, file }
}

/** A picture of a sound's loudness over its whole length (white on clear, 1600 × 64), cached next to it. */
export async function waveform(ref: string): Promise<string> {
  const { file } = await soundFile(ref)
  const out = path.join(path.dirname(file), `wave-${path.parse(file).name}.png`)
  const [s, o] = await Promise.all([fs.stat(file), fs.stat(out).catch(() => null)])
  if (o && o.mtimeMs >= s.mtimeMs && o.size > 0) return out
  const busy = (g.__strips ??= new Map())
  if (!busy.has(out)) {
    const tmp = `${out}.${process.pid}.${Date.now()}.part.png`
    busy.set(out, run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x64:colors=white:scale=sqrt', '-frames:v', '1', tmp], { timeout: 120_000 })
      .then(() => fs.rename(tmp, out))
      .catch(async e => {
        await fs.rm(tmp, { force: true })
        throw (e as NodeJS.ErrnoException).code === 'ENOENT' ? fail(missingProgram('ffmpeg'), 500) : fail('That sound file couldn’t be read.', 422)
      })
      .finally(() => busy.delete(out)))
  }
  await busy.get(out)
  return out
}

/** Sound files the music lane takes (any video with sound works too). */
const SOUND_FILE = /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|aiff?|caf)$/i

/**
 * "job:<id>#<n>" or a /api/media URL, turned into music for the music lane: its real length, and the
 * beats in it (found by listening, on this computer). A video gives its sound.
 */
export async function resolveAudio(ref: string, title?: string): Promise<{ source: AudioSource; bpm?: number; beats: number[] }> {
  const { job, index, url, file } = await soundFile(ref)
  const kind = job?.outputs[index]?.kind
  if (kind !== 'audio' && kind !== 'video' && !SOUND_FILE.test(file) && !/\.(mp4|mov|webm|m4v|mkv)$/i.test(file)) throw fail('That isn’t a sound file. Use WAV, MP3, M4A, AAC, FLAC, OGG or Opus, or a video with sound.')
  const st = await fs.stat(file)
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file]).catch(e => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(missingProgram('ffmpeg'), 500)
    throw fail('That sound file couldn’t be read.', 422)
  })
  const j = JSON.parse(stdout) as { streams?: { codec_type?: string }[]; format?: { duration?: string } }
  if (!j.streams?.some(x => x.codec_type === 'audio')) throw fail('That file has no sound in it.', 422)
  const duration = Math.round((Number(j.format?.duration) || 0) * 1000) / 1000
  if (!(duration >= 0.2)) throw fail('That sound is too short to use.', 422)
  const found = await beatsOf(file, st.mtimeMs)
  return {
    source: { ref: job ? `job:${job.id}#${index + 1}` : url, url, duration, title: (title?.trim() || (kind === 'audio' ? job?.prompt?.trim() : undefined) || job?.modelTitle || path.basename(file)).slice(0, 80) },
    bpm: found.bpm,
    beats: found.beats,
  }
}

// ---------- Filmstrips (the pictures inside each clip on the timeline) ----------
export const STRIP_FRAMES = 16

const stripUrl = (ref: string) => `/api/editor/strip?ref=${encodeURIComponent(ref)}`

/** A row of 16 evenly spaced frames, 72 px tall, cached next to the video. */
export async function filmstrip(ref: string): Promise<string> {
  const src = await resolveSource(ref)
  const file = await mediaFile(src.url.replace(/^\/api\/media\//, '').split('/').map(decodeURIComponent))
  if (!file) throw fail('That file isn’t in the library any more.', 404)
  if (src.kind === 'image') return file
  const out = path.join(path.dirname(file), `strip-${path.parse(file).name}.jpg`)
  const [s, o] = await Promise.all([fs.stat(file), fs.stat(out).catch(() => null)])
  if (o && o.mtimeMs >= s.mtimeMs && o.size > 0) return out
  // Two windows asking at once share one ffmpeg run.
  const busy = (g.__strips ??= new Map())
  if (!busy.has(out)) {
    const rate = STRIP_FRAMES / Math.max(0.1, src.duration)
    const tmp = `${out}.${process.pid}.${Date.now()}.part.jpg`
    busy.set(out, run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', `fps=${rate.toFixed(5)},scale=-2:72,tile=${STRIP_FRAMES}x1`, '-frames:v', '1', '-q:v', '5', tmp], { timeout: 120_000 })
      .then(() => fs.rename(tmp, out))
      .catch(async e => { await fs.rm(tmp, { force: true }); throw e })
      .finally(() => busy.delete(out)))
  }
  await busy.get(out)
  return out
}

// ---------- Rendering ----------
export type RenderState = { id: string; projectId: string; version: number; progress: number; state: 'running' | 'done' | 'failed'; job?: Job; error?: string; startedAt: number }
const renders = (g.__renders ??= new Map())

export function renderStatus(projectId: string): RenderState | null {
  return [...renders.values()].filter(r => r.projectId === projectId).sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
}

/**
 * Renders the timeline to one MP4 in the library: every clip trimmed, fitted to the project size
 * (black bars if its shape differs), at the project frame rate, with its sound (or silence).
 * Runs in the background; progress comes from ffmpeg's own clock.
 */
export function startRender(projectId: string): Promise<RenderState> {
  const running = renderStatus(projectId)
  if (running?.state === 'running') return Promise.resolve(running)
  // A double click (or you and Claude together) gets the same export, not two.
  const starts = (g.__renderStarts ??= new Map())
  if (!starts.has(projectId)) starts.set(projectId, beginRender(projectId).finally(() => starts.delete(projectId)))
  return starts.get(projectId)!
}

async function beginRender(projectId: string): Promise<RenderState> {
  const { project: p } = await readFile(projectId)
  if (!hasContent(p)) throw fail('Add a clip or a piece before exporting.')
  const id = newId('j')
  const dir = path.join(MEDIA_DIR, id)
  await fs.mkdir(dir, { recursive: true })
  let built: { args: string[]; graph: string[] }
  try { built = await renderGraph(p, dir) } catch (e) { await fs.rm(dir, { recursive: true, force: true }); throw e }
  const { args, graph } = built
  const total = projectLength(p)
  const { width: W, height: H } = p.canvas
  const out = path.join(dir, '01.mp4')
  args.push('-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-tag:v', 'avc1', `${out}.part.mp4`)

  const state: RenderState = { id, projectId, version: p.version, progress: 0, state: 'running', startedAt: Date.now() }
  renders.set(id, state)
  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  proc.stdout.on('data', (b: Buffer) => {
    const m = b.toString().match(/out_time_us=(\d+)/g)
    if (m) state.progress = Math.min(0.99, Number(m[m.length - 1].split('=')[1]) / 1e6 / Math.max(0.1, total))
  })
  proc.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-2000) })
  proc.on('error', e => { state.state = 'failed'; state.error = (e as NodeJS.ErrnoException).code === 'ENOENT' ? missingProgram('ffmpeg') : e.message })
  proc.on('close', async code => {
    if (state.state === 'failed') { await fs.rm(dir, { recursive: true, force: true }); return }
    try {
      if (code !== 0) throw new Error(err.trim().split('\n').pop() || `ffmpeg stopped (${code})`)
      if (await levelLoudness(`${out}.part.mp4`, `${out}.level.mp4`)) await fs.rename(`${out}.level.mp4`, `${out}.part.mp4`)
      await fs.rename(`${out}.part.mp4`, out)
      await fs.rm(path.join(dir, 'work'), { recursive: true, force: true })
      const now = Date.now()
      state.job = await saveJob({
        id, endpoint: EDITOR_ENDPOINT, modelTitle: p.name, mode: 'video', prompt: '',
        input: { project: p.id, projectVersion: p.version, clips: p.clips.length, pieces: p.pieces?.length ?? 0 },
        status: 'done', source: 'studio', createdAt: state.startedAt, finishedAt: now, estCost: 0,
        outputs: [{ kind: 'video', url: `/api/media/${id}/01.mp4`, contentType: 'video/mp4', width: W, height: H, fileName: '01.mp4' }],
      })
      state.progress = 1
      state.state = 'done'
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true })
      state.state = 'failed'
      state.error = `The export didn’t finish: ${(e as Error).message}`
    }
    setTimeout(() => renders.delete(id), 30 * 60_000).unref?.()
  })
  return state
}

/**
 * Sets an export's loudness to what video sites play at (−14 LUFS, true peak under −1.5 dB): measure
 * once, then one fixed gain and a limiter, with the picture copied untouched. False when it's silent
 * or already there.
 */
async function levelLoudness(file: string, out: string): Promise<boolean> {
  const m = await measure(file)
  if (!Number.isFinite(m.I) || m.I < -60) return false
  // A very quiet recording is lifted only so far, so its hiss doesn't come up with it.
  const gain = Math.max(-20, Math.min(12, LOUDNESS.I - m.I))
  if (Math.abs(gain) < 0.5 && Number.isFinite(m.TP) && m.TP <= LOUDNESS.TP) return false
  const af = `volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=${LOUDNESS.TP - 0.5}dB:level=0:attack=1:release=60:latency=1,aresample=48000`
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-map', '0:v', '-map', '0:a', '-c:v', 'copy', '-af', af,
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-tag:v', 'avc1', out], { timeout: 30 * 60_000 })
  return true
}

// ---------- Edits sent over HTTP (from the editor or Claude) ----------
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * Checks edits sent from outside and turns them into Ops. An "add" names its file by `ref`
 * ("job:<id>#<n>" or a library URL); its length, size and sound are read from the file itself.
 */
export async function opsFromWire(raw: unknown, projectId?: string): Promise<Op[]> {
  const list = Array.isArray(raw) ? raw : [raw]
  if (!list.length || list.length > 100) throw fail('Send between 1 and 100 edits at a time.')
  const out: Op[] = []
  // Words and colours as they stand (so a change can name only what's different, like the price).
  let current: Map<string, { text?: TextSpec; fill?: FillSpec; url?: string }> | null = null
  const known = async () => {
    if (!current) {
      current = new Map()
      if (projectId) for (const k of (await readFile(projectId).catch(() => null))?.project.pieces ?? []) current.set(k.id, { text: k.text, fill: k.fill, url: k.source.url })
    }
    return current
  }
  // New words start in the brand's text style, sized for this frame; missing fields come from it.
  let fresh: { text: TextSpec; color: string } | null = null
  const brandBase = async () => {
    if (!fresh) {
      const brand = await getBrand().catch(() => DEFAULT_BRAND)
      const canvas = (projectId && (await readFile(projectId).catch(() => null))?.project.canvas) || { width: 1920, height: 1080 }
      fresh = { text: textStyle('body', canvas, brand), color: brand.colors[0] ?? '#e8c27a' }
    }
    return fresh
  }
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 100) : [])
  for (const r of list as Record<string, unknown>[]) {
    const need = <T>(v: T | undefined, what: string): T => { if (v === undefined) throw fail(`That ${r?.type ?? ''} edit needs ${what}.`); return v }
    switch (r?.type) {
      case 'add': {
        const ref = str(r.ref) ?? str((r.source as Record<string, unknown> | undefined)?.ref)
        out.push({ type: 'add', source: await resolveSource(need(ref, 'a ref like "job:<id>"')), index: num(r.index), in: num(r.in), out: num(r.out) })
        break
      }
      case 'split': out.push({ type: 'split', at: need(num(r.at), 'a time in seconds (at)') }); break
      case 'trim': out.push({ type: 'trim', clipId: need(str(r.clipId), 'a clipId'), in: num(r.in), out: num(r.out) }); break
      case 'move': out.push({ type: 'move', clipId: need(str(r.clipId), 'a clipId'), index: need(num(r.index), 'an index') }); break
      case 'remove': out.push({ type: 'remove', clipId: need(str(r.clipId), 'a clipId') }); break
      case 'duplicate': out.push({ type: 'duplicate', clipId: need(str(r.clipId), 'a clipId') }); break
      case 'rename': out.push({ type: 'rename', name: need(str(r.name), 'a name') }); break
      case 'canvas': {
        const wall = r.wall === null ? null : obj(r.wall) ? { across: num(obj(r.wall)!.across) ?? 1, down: num(obj(r.wall)!.down) ?? 1 } : undefined
        out.push({ type: 'canvas', width: num(r.width), height: num(r.height), fps: num(r.fps), background: str(r.background), wall })
        break
      }
      case 'piece.add': {
        const text = obj(r.text) ? textOf(obj(r.text)!, (await brandBase()).text) : undefined
        const fill = !text && obj(r.fill) ? fillOf(obj(r.fill)!, { color: (await brandBase()).color, angle: 90 }) : undefined
        const source = text || fill ? await cardSource(text ? { text } : { fill: fill! }) : await resolveSource(need(str(r.ref), 'a ref like "job:<id>", or text, or fill'))
        const id = pieceIdOf(r.id)
        if (id) (await known()).set(id, { text, fill, url: source.url })
        out.push({ type: 'piece.add', source, id, start: num(r.start), length: num(r.length), in: num(r.in), out: num(r.out), box: boxOf(r.box), loop: typeof r.loop === 'boolean' ? r.loop : undefined, text, fill })
        break
      }
      case 'piece.centre': {
        const pieceId = need(str(r.pieceId), 'a pieceId')
        const url = (await known()).get(pieceId)?.url
        if (!url) throw fail('That piece isn’t in the project any more.')
        const at = await subjectOf(url)
        out.push({ type: 'piece.centre', pieceId, x: at.x, y: at.y })
        break
      }
      case 'group': out.push({ type: 'group', pieceIds: ids(r.pieceIds) }); break
      case 'ungroup': out.push({ type: 'ungroup', pieceIds: ids(r.pieceIds) }); break
      case 'align': {
        const how = str(r.how) as AlignHow | undefined
        if (!how || !ALIGNS.some(a => a.id === how)) throw fail(`Choose how to line them up: ${ALIGNS.map(a => a.id).join(', ')}.`)
        out.push({ type: 'align', pieceIds: ids(r.pieceIds), how })
        break
      }
      case 'reveal': {
        const preset = str(r.preset) as Preset | undefined
        if (!preset || !PRESETS.some(x => x.id === preset)) throw fail(`Choose a motion: ${PRESETS.map(x => x.id).join(', ')}.`)
        out.push({ type: 'reveal', pieceIds: ids(r.pieceIds), preset, step: num(r.step) })
        break
      }
      case 'piece.set': {
        const pieceId = need(str(r.pieceId), 'a pieceId')
        const raw = (r.set && typeof r.set === 'object' ? r.set : {}) as Record<string, unknown>
        const set = patchOf(raw)
        const ref = str(raw.ref)
        // A new file on words or a colour makes it a picture or video.
        if (ref) { set.source = await resolveSource(ref); set.text = undefined; set.fill = undefined; (await known()).set(pieceId, { url: set.source.url }) }
        // New words or colour: drawn again, merged over what the piece has now.
        const was = (await known()).get(pieceId)
        if (obj(raw.text) && !ref) {
          set.text = textOf(obj(raw.text)!, was?.text ?? textOf({}, DEFAULT_TEXT))
          set.source = await cardSource({ text: set.text })
          ;(await known()).set(pieceId, { ...was, text: set.text, url: set.source.url })
        } else if (obj(raw.fill) && !ref) {
          set.fill = fillOf(obj(raw.fill)!, was?.fill ?? { color: '#e8c27a', angle: 90 })
          set.source = await cardSource({ fill: set.fill })
          ;(await known()).set(pieceId, { ...was, fill: set.fill, url: set.source.url })
        }
        if (!Object.keys(set).length) throw fail('That piece edit doesn’t change anything. Send fields in "set", like { box: { x: 100 } }.')
        out.push({ type: 'piece.set', pieceId, set, label: str(r.label)?.slice(0, 40) })
        break
      }
      case 'piece.remove': out.push({ type: 'piece.remove', pieceId: need(str(r.pieceId), 'a pieceId') }); break
      case 'piece.duplicate': out.push({ type: 'piece.duplicate', pieceId: need(str(r.pieceId), 'a pieceId'), id: pieceIdOf(r.id) }); break
      case 'piece.order': out.push({ type: 'piece.order', pieceId: need(str(r.pieceId), 'a pieceId'), index: need(num(r.index), 'an index (0 is the back)') }); break
      case 'piece.split': out.push({ type: 'piece.split', pieceId: need(str(r.pieceId), 'a pieceId'), at: need(num(r.at), 'a time in seconds (at)'), id: pieceIdOf(r.id) }); break
      case 'arrange': {
        const ids = Array.isArray(r.pieceIds) ? r.pieceIds.filter((x): x is string => typeof x === 'string') : []
        const boxes = Array.isArray(r.boxes) ? r.boxes.map(boxOf).filter((b): b is Box => !!b).slice(0, 40) : []
        const layout = boxes.length ? 'saved' : str(r.layout) as Layout | undefined
        if (!layout || (layout !== 'saved' && !LAYOUTS.some(l => l.id === layout))) throw fail(`Choose a layout: ${LAYOUTS.map(l => l.id).join(', ')}, or send boxes (fractions of the frame).`)
        out.push({ type: 'arrange', pieceIds: need(ids.length ? ids : undefined, 'pieceIds'), layout, gap: num(r.gap), margin: num(r.margin), ...(boxes.length ? { boxes } : {}) })
        break
      }
      case 'motion': {
        const preset = str(r.preset) as Preset | undefined
        if (!preset || !PRESETS.some(x => x.id === preset)) throw fail(`Choose a motion: ${PRESETS.map(x => x.id).join(', ')}.`)
        out.push({ type: 'motion', pieceId: need(str(r.pieceId), 'a pieceId'), preset, delay: num(r.delay) })
        break
      }
      case 'take': {
        const clipId = need(str(r.clipId), 'a clipId')
        const take = need(str(r.take), 'a take ("original" or a take id)')
        if (!projectId) throw fail('Choose a project first.')
        const f = await readFile(projectId)
        const clip = f.project.clips.find(c => c.id === clipId)
        const stack = clip?.stack ? f.stacks?.[clip.stack] : undefined
        if (!clip || !stack) throw fail('That clip has no takes.')
        out.push(await takeOp(stack, clipId, take))
        break
      }
      case 'music.add': {
        const ref = need(str(r.ref) ?? str((r.source as Record<string, unknown> | undefined)?.ref), 'a ref like "job:<id>" or a library URL')
        const { source, bpm, beats } = await resolveAudio(ref, str(r.title))
        out.push({ type: 'music.add', source, bpm, beats, id: trackIdOf(r.id), start: num(r.start), in: num(r.in), out: num(r.out), volume: num(r.volume), fadeIn: num(r.fadeIn), fadeOut: num(r.fadeOut), duck: typeof r.duck === 'boolean' ? r.duck : undefined, voice: r.voice === true ? true : undefined })
        break
      }
      case 'music.set': {
        const raw = obj(r.set) ?? {}
        const set: TrackPatch = { name: typeof raw.name === 'string' ? raw.name : undefined, start: num(raw.start), in: num(raw.in), out: num(raw.out), volume: num(raw.volume), fadeIn: num(raw.fadeIn), fadeOut: num(raw.fadeOut), duck: typeof raw.duck === 'boolean' ? raw.duck : undefined }
        for (const k of Object.keys(set) as (keyof TrackPatch)[]) if (set[k] === undefined) delete set[k]
        if (!Object.keys(set).length) throw fail('That music.set edit changes nothing. Send name, start, in, out, volume, fadeIn, fadeOut or duck.')
        out.push({ type: 'music.set', trackId: need(str(r.trackId), 'a trackId'), set, label: str(r.label)?.slice(0, 40) })
        break
      }
      case 'music.remove': out.push({ type: 'music.remove', trackId: need(str(r.trackId), 'a trackId') }); break
      case 'mix': out.push({ type: 'mix', clipVolume: need(num(r.clipVolume), 'clipVolume (0 silent, 1 as recorded, up to 2)') }); break
      case 'beat.cut': out.push({ type: 'beat.cut', trackId: need(str(r.trackId), 'a trackId'), every: num(r.every) }); break
      case 'marker.add': {
        const color = r.color === undefined ? undefined : isMarkerColor(r.color) ? r.color : badColor()
        out.push({ type: 'marker.add', t: need(num(r.t), 'a time in seconds (t)'), name: str(r.name), color, id: isMarkerId(r.id) ? r.id : undefined })
        break
      }
      case 'marker.set': {
        const raw = obj(r.set) ?? {}
        const set: { t?: number; name?: string; color?: MarkerColor } = {}
        const t = num(raw.t)
        if (t !== undefined) set.t = t
        if (typeof raw.name === 'string') set.name = raw.name
        if (raw.color !== undefined) set.color = isMarkerColor(raw.color) ? raw.color : badColor()
        if (!Object.keys(set).length) throw fail('That marker.set edit changes nothing. Send t, name or color in "set".')
        out.push({ type: 'marker.set', markerId: need(str(r.markerId), 'a markerId'), set })
        break
      }
      case 'marker.remove': out.push({ type: 'marker.remove', markerId: need(str(r.markerId), 'a markerId') }); break
      default: throw fail(`Unknown edit "${String(r?.type)}". Use add, split, trim, move, remove, duplicate, rename, canvas, take, piece.add, piece.set, piece.remove, piece.duplicate, piece.order, piece.split, piece.centre, arrange, motion, group, ungroup, align, reveal, music.add, music.set, music.remove, mix, beat.cut, marker.add, marker.set or marker.remove.`)
    }
  }
  return out
}

const badColor = (): never => { throw fail(`Choose a marker colour: ${MARKER_COLORS.join(', ')}.`) }
/** Your own track id, so later edits in the same call can name it. */
const trackIdOf = (v: unknown) => (typeof v === 'string' && /^m[a-z0-9]{4,30}$/.test(v) ? v : undefined)
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined)
const pieceIdOf = (v: unknown) => (typeof v === 'string' && /^k[a-z0-9]{4,30}$/.test(v) ? v : undefined)
function boxOf(v: unknown): Box | undefined {
  const b = obj(v)
  if (!b) return undefined
  const [x, y, w, h] = [num(b.x), num(b.y), num(b.w), num(b.h)]
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined ? { x, y, w, h } : undefined
}
/** Only the fields a piece has, each of the right type; the model keeps the values in range. */
function patchOf(r: Record<string, unknown>): PiecePatch {
  const set: PiecePatch = {}
  const sub = <T extends string>(v: unknown, keys: readonly T[]) => {
    const o = obj(v)
    if (!o) return undefined
    const out: Partial<Record<T, number>> = {}
    for (const k of keys) { const n = num(o[k]); if (n !== undefined) out[k] = n }
    return Object.keys(out).length ? out : undefined
  }
  for (const k of ['in', 'out', 'start', 'length', 'rotation', 'opacity', 'zoom', 'radius', 'volume'] as const) { const n = num(r[k]); if (n !== undefined) set[k] = n }
  if (typeof r.loop === 'boolean') set.loop = r.loop
  if (typeof r.hidden === 'boolean') set.hidden = r.hidden
  if (typeof r.locked === 'boolean') set.locked = r.locked
  if (typeof r.backdrop === 'boolean') set.backdrop = r.backdrop
  const sh = obj(r.shadow)
  if (sh) set.shadow = { x: num(sh.x) ?? 0, y: num(sh.y) ?? 24, blur: num(sh.blur) ?? 48, color: typeof sh.color === 'string' ? sh.color : '#000000', opacity: num(sh.opacity) ?? 0.55 }
  else if (r.shadow === null) set.shadow = undefined
  if (typeof r.name === 'string') set.name = r.name
  if (r.fit === 'fill' || r.fit === 'fit') set.fit = r.fit
  if (r.shape === 'rect' || r.shape === 'circle') set.shape = r.shape
  if (typeof r.blend === 'string') set.blend = r.blend as PiecePatch['blend']
  const box = sub(r.box, ['x', 'y', 'w', 'h'] as const); if (box) set.box = box as Box
  const focus = sub(r.focus, ['x', 'y'] as const); if (focus) set.focus = focus as PiecePatch['focus']
  const feather = sub(r.feather, ['l', 'r', 't', 'b'] as const); if (feather) set.feather = feather as PiecePatch['feather']
  const border = obj(r.border)
  if (border) set.border = { ...(num(border.width) !== undefined ? { width: num(border.width)! } : {}), ...(typeof border.color === 'string' ? { color: border.color } : {}) } as PiecePatch['border']
  if (Array.isArray(r.keys)) set.keys = r.keys.slice(0, 60).map(k => obj(k) ?? {}).map(k => ({ t: num(k.t) ?? 0, dx: num(k.dx) ?? 0, dy: num(k.dy) ?? 0, scale: num(k.scale) ?? 1, rotation: num(k.rotation) ?? 0, opacity: num(k.opacity) ?? 1, ease: (typeof k.ease === 'string' ? k.ease : 'smooth') as Key['ease'] }))
  else if (r.keys === null) set.keys = []
  return set
}

/** The edit that shows a single take (or the original) in a redone clip. */
export async function takeOp(stack: Stack, clipId: string, take: string): Promise<Op> {
  if (take === 'original') return { type: 'take', clipId, take, source: stack.source, in: stack.from, out: stack.to, label: 'the original' }
  const t = stack.takes.find(x => x.id === take)
  if (!t) throw fail('That take isn’t in this clip.')
  if (t.state !== 'ready' || !t.url) throw fail(t.state === 'failed' ? 'That take didn’t work out. Make another one.' : 'That take is still being made.')
  const src = await resolveSource(t.url)
  return { type: 'take', clipId, take, source: { ...src, title: `${stack.source.title}, take ${t.n}` }, in: 0, out: Math.min(src.duration, stack.to - stack.from), label: `take ${t.n}` }
}

/**
 * Pictures of the finished canvas (main video, every piece, blends and motion) at timeline times, made
 * by the same graph as the export, so what Claude looks at is exactly what would be exported.
 */
export async function canvasFrames(projectId: string, times: number[], max = 960): Promise<{ t: number; jpg: Buffer }[]> {
  const { project: full } = await readFile(projectId)
  if (!hasContent(full)) return []
  // Drawn at the size it's shown at, not 4K: the same picture, many times faster.
  const p = shrink(full, Math.min(1, max / full.canvas.width))
  const fps = p.canvas.fps
  const total = projectLength(p)
  const frames = [...new Set(times.slice(0, 12).map(t => Math.max(0, Math.min(Math.round(total * fps) - 1, Math.floor(t * fps + 1e-6)))))].sort((a, b) => a - b)
  const dir = path.join(DATA_DIR, 'tmp', newId('f'))
  await fs.mkdir(dir, { recursive: true })
  try {
    const { args, graph } = await renderGraph(p, dir)
    const pick = frames.map(n => `eq(n\\,${n})`).join('+')
    graph.push(`[v]select='${pick}',scale='min(${max},iw)':-2:flags=lanczos[pick]`, '[a]anullsink')
    args.push('-filter_complex', graph.join(';'), '-map', '[pick]', '-fps_mode', 'passthrough', '-t', ((frames.at(-1)! + 1) / fps + 0.001).toFixed(6), '-q:v', '3', path.join(dir, 'f%02d.jpg'))
    await run('ffmpeg', args, { timeout: 120_000, maxBuffer: 1 << 24 })
    return await Promise.all(frames.map(async (n, i) => ({ t: n / fps, jpg: await fs.readFile(path.join(dir, `f${String(i + 1).padStart(2, '0')}.jpg`)) })))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** The same project drawn smaller: canvas, places, motion, corners, soft edges and borders all scaled. */
function shrink(p: Project, s: number): Project {
  if (s >= 0.999) return p
  const r = (n: number) => Math.round(n * s)
  const even = (n: number) => Math.max(2, Math.round(n * s / 2) * 2)
  return {
    ...p,
    canvas: { ...p.canvas, width: even(p.canvas.width), height: even(p.canvas.height) },
    pieces: p.pieces?.map(k => ({
      ...k,
      box: { x: r(k.box.x), y: r(k.box.y), w: Math.max(2, r(k.box.w)), h: Math.max(2, r(k.box.h)) },
      radius: k.radius * s,
      feather: { l: k.feather.l * s, r: k.feather.r * s, t: k.feather.t * s, b: k.feather.b * s },
      border: { ...k.border, width: k.border.width > 0 ? Math.max(1, k.border.width * s) : 0 },
      keys: k.keys?.map(x => ({ ...x, dx: x.dx * s, dy: x.dy * s })),
    })),
  }
}

const DEFAULT_TEXT: TextSpec = { text: 'Text', font: 'SF Pro', weight: 600, size: 72, color: '#ffffff', align: 'left', line: 1.2, tracking: 0, width: 0, caps: false }

/** Text fields from the wire laid over a base, so a change can send only what's different. */
function textOf(r: Record<string, unknown>, base: TextSpec): TextSpec {
  const t: TextSpec = { ...base }
  if (typeof r.text === 'string') t.text = r.text
  if (typeof r.font === 'string') t.font = r.font
  if (typeof r.color === 'string') t.color = r.color
  if (r.align === 'left' || r.align === 'center' || r.align === 'right') t.align = r.align
  for (const k of ['weight', 'size', 'line', 'tracking', 'width'] as const) { const n = num(r[k]); if (n !== undefined) t[k] = n }
  if (typeof r.caps === 'boolean') t.caps = r.caps
  const bg = obj(r.bg)
  if (bg) t.bg = { color: typeof bg.color === 'string' ? bg.color : base.bg?.color ?? '#000000', padX: num(bg.padX) ?? base.bg?.padX ?? Math.round(t.size * 0.4), padY: num(bg.padY) ?? base.bg?.padY ?? Math.round(t.size * 0.18), radius: num(bg.radius) ?? base.bg?.radius ?? Math.round(t.size * 0.3) }
  else if (r.bg === null) delete t.bg
  const st = obj(r.stroke)
  if (st) t.stroke = { width: num(st.width) ?? base.stroke?.width ?? 2, color: typeof st.color === 'string' ? st.color : base.stroke?.color ?? '#000000' }
  else if (r.stroke === null) delete t.stroke
  return cleanText(t)
}
function fillOf(r: Record<string, unknown>, base: FillSpec): FillSpec {
  const f: FillSpec = { ...base }
  if (typeof r.color === 'string') f.color = r.color
  if (typeof r.color2 === 'string') f.color2 = r.color2
  else if (r.color2 === null) delete f.color2
  const a = num(r.angle); if (a !== undefined) f.angle = a
  return f
}

/** The picture for words or a colour, as a piece's source (titled by its first line). */
async function cardSource(job: { text: TextSpec } | { fill: FillSpec }): Promise<Source> {
  const src = await resolveSource(await cardUrl(job))
  const title = 'text' in job ? job.text.text.split('\n')[0].trim().slice(0, 40) || 'Text' : job.fill.color2 ? 'Gradient' : 'Colour'
  return { ...src, title }
}

/** Where the dish (the main subject) sits in a picture, as fractions across and down, from the free cutout. */
async function subjectOf(url: string): Promise<{ x: number; y: number }> {
  if (!/\.(png|jpe?g|webp)$/i.test(url)) throw fail('Centring on the dish works on pictures. For a video, move the picture inside its box by hand.')
  const cut = await cutout(url)
  const file = await mediaFile(cut.url.replace(/^\/api\/media\//, '').split('/'))
  if (!file) throw fail('The cutout went missing. Try again.')
  const N = 64
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${N}:${N}:flags=area,format=rgba,alphaextract`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', maxBuffer: 1 << 20 }) as unknown as { stdout: Buffer }
  let sum = 0, sx = 0, sy = 0
  for (let i = 0; i < N * N && i < stdout.length; i++) { const a = stdout[i]; sum += a; sx += a * ((i % N) + 0.5); sy += a * (Math.floor(i / N) + 0.5) }
  if (sum < 255) throw fail('Couldn’t find a dish in that picture.')
  return { x: Math.round(sx / sum / N * 1000) / 1000, y: Math.round(sy / sum / N * 1000) / 1000 }
}

/** A copy of the project for another size (its own project, so each size keeps its own tweaks). */
export async function resizedCopy(id: string, width: number, height: number, name?: string): Promise<Project> {
  const f = await readFile(id)
  const { project } = f
  let p = resized(project, width, height)
  // Words are drawn again at their new size; the box takes the new picture's size where they line up.
  p = { ...p, pieces: await Promise.all((p.pieces ?? []).map(async k => {
    if (!k.text) return k
    const source = await cardSource({ text: k.text })
    const b = k.box
    const x = k.text.align === 'left' ? b.x : k.text.align === 'right' ? b.x + b.w - source.width : b.x + (b.w - source.width) / 2
    return { ...k, source, box: { x: Math.round(x), y: Math.round(b.y + (b.h - source.height) / 2), w: source.width, h: source.height } }
  })) }
  const nid = newId('p')
  // Redone seconds come along: their files are copied, so each project keeps its own.
  const moved = <T>(v: T): T => JSON.parse(JSON.stringify(v).split(`/api/media/edit-${id}/`).join(`/api/media/edit-${nid}/`))
  const stacks = f.stacks ? moved(f.stacks) : undefined
  for (const st of Object.values(stacks ?? {})) for (const t of st.takes) {
    if (t.state === 'making' || t.state === 'finishing') { t.state = 'failed'; t.error = 'It was still being made in the original project. Make it again here.' }
    if (t.check?.state === 'looking') t.check = { ...t.check, state: 'failed' }
  }
  await fs.cp(editDir(id), editDir(nid), { recursive: true }).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e })
  const copy: Project = { ...moved(p), id: nid, name: (name?.trim() || `${project.name}, ${p.canvas.width}×${p.canvas.height}`).slice(0, 80), version: 1, createdAt: Date.now(), updatedAt: Date.now() }
  await writeFile({ project: copy, undo: [], redo: [], ...(stacks ? { stacks } : {}) })
  return copy
}
