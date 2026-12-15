import 'server-only'
import { execFile, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { apply, describe, HISTORY, MIN_CLIP, starts, toFrame, type Author, type Clip, type ProjectFile, type SeamCheck, type Source, type Stack, type Take } from '../editor/model'
import type { Job } from '../types'
import { getModel } from './catalog'
import { estimateFor } from './estimate'
import { startGeneration } from './generate'
import { brandEnv } from '../brand'
import { falKey } from './fal'
import { hfKey } from './higgsfield'
import { orKey } from './openrouter'
import { PROVIDER_LABEL, providerOfId } from '../featured'
import { refreshJob } from './jobs'
import { announce, editDir, locked, readFile, resolveSource, takeOp, view, writeFile, type ProjectView } from './projects'
import { cancel } from './providers'
import { getJob, getSettings, mediaFile, newId, patchJob } from './store'

const run = promisify(execFile)
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status })

/**
 * "Redo these seconds". A span of a clip is remade by a video model and spliced back so you can't see
 * the joins:
 * - Bridge: the frame just before the span and the frame just after it become the start and end
 *   frames of a new shot, so the new seconds meet the old ones exactly.
 * - Rework: the span itself goes to a video-edit model with your change, so its motion is kept.
 * Each take is cut to the span, colour-matched to the frames around it and blended in over a few
 * frames, with the original sound kept. Then a free check on your Claude plan looks at the seams.
 */

// ---------- Engines ----------
type EngineKind = 'bridge' | 'rework'
type Engine = {
  id: string
  kind: EngineKind
  title: string
  blurb: string
  endpoint: string
  /** Whole seconds the model can make. */
  min: number
  max: number
  /** Output sizes to choose from; "source" when the model keeps the clip's own size. */
  resolutions: string[]
  /** The shorter side of the footage, in pixels, the model needs at least. */
  minSide?: number
  input: (a: { prompt: string; first: string | null; last: string | null; clip: string | null; seconds: number; resolution: string; aspect: string }) => Record<string, unknown>
}

/**
 * Each way of redoing has the same model on every service that sells it (and, for Rework, the model each service has
 * for it). The quote offers the cheapest one the person can use, so no single service is required.
 */
const ENGINES: Engine[] = [
  ...(['fal', 'openrouter', 'higgsfield'] as const).map((on): Engine => ({
    id: 'bridge', kind: 'bridge', title: 'Bridge', blurb: 'Best match. Builds new seconds between the frame before and the frame after.',
    endpoint: { fal: 'bytedance/seedance-2.5/image-to-video', openrouter: 'openrouter:bytedance/seedance-2.5', higgsfield: 'higgsfield:bytedance/seedance-2.5/image-to-video' }[on],
    min: 4, max: 30, resolutions: ['480p', '720p', '1080p'],
    input: a => ({
      prompt: a.prompt, image_url: a.first, ...(a.last ? { end_image_url: a.last } : {}), resolution: a.resolution, generate_audio: false,
      // fal lists the seconds as words, OpenRouter as numbers and needs the frame's shape.
      duration: on === 'fal' ? String(a.seconds) : a.seconds, ...(on === 'openrouter' ? { aspect_ratio: a.aspect } : {}),
    }),
  })),
  ...(['fal', 'higgsfield'] as const).map((on): Engine => ({
    id: 'bridge-quick', kind: 'bridge', title: 'Quick bridge', blurb: 'Cheapest, and works on shorter spans. A little softer.',
    endpoint: on === 'fal' ? 'alibaba/wan-3.0/image-to-video' : 'higgsfield:alibaba/wan-3.0/image-to-video', min: 2, max: 30, resolutions: ['480p', '720p', '1080p'],
    input: a => ({
      prompt: a.prompt, [on === 'fal' ? 'start_image_url' : 'image_url']: a.first, ...(a.last ? { end_image_url: a.last } : {}),
      duration: a.seconds, resolution: a.resolution, aspect_ratio: 'adaptive', ...(on === 'fal' ? { audio: false } : { generate_audio: false }),
    }),
  })),
  {
    id: 'rework', kind: 'rework', title: 'Rework', blurb: 'Keeps the motion and changes what you ask.',
    endpoint: 'fal-ai/kling-video/o3/standard/video-to-video/edit', min: 3, max: 15, resolutions: ['source'], minSide: 720,
    input: a => ({ prompt: `Edit @Video1. ${a.prompt}`, video_url: a.clip, keep_audio: false }),
  },
  {
    id: 'rework', kind: 'rework', title: 'Rework', blurb: 'Keeps the motion and changes what you ask.',
    endpoint: 'higgsfield:bytedance/seedance-2.5/video-edit', min: 2, max: 15, resolutions: ['480p', '720p', '1080p'],
    input: a => ({ prompt: a.prompt, video_url: a.clip, resolution: a.resolution, generate_audio: false }),
  },
]

/** The frame shapes a model may be asked for, nearest to the footage's own. */
const ASPECTS: [string, number][] = [['16:9', 16 / 9], ['4:3', 4 / 3], ['1:1', 1], ['3:4', 3 / 4], ['9:16', 9 / 16], ['21:9', 21 / 9]]
const aspectOf = (src: Source) => ASPECTS.reduce((a, b) => Math.abs(Math.log(b[1] * src.height / src.width)) < Math.abs(Math.log(a[1] * src.height / src.width)) ? b : a)[0]

/** Seconds of the original either side of the span that are remade too, so the joins can be blended. */
const PAD = 0.25
/** How much a bridge may be sped up or slowed down to fit its span. */
const STRETCH = 1.3

export type EngineQuote = {
  id: string
  kind: EngineKind
  title: string
  blurb: string
  modelTitle: string
  available: boolean
  /** Why it can't be used for this span. */
  reason?: string
  /** The seconds (into the clip's file) it replaces, padded for the blend. */
  from: number
  to: number
  /** Seconds the model makes and is billed for. */
  seconds: number
  /** The service and model it runs on. */
  endpoint: string
  resolutions: string[]
  resolution: string
  costs: Record<string, number | null>
}

export type Quote = {
  clipId: string
  /** The span asked for, seconds into the clip's file. */
  selection: { from: number; to: number }
  stack: string | null
  basePrompt: string
  engines: EngineQuote[]
}

type Plan = { engine: Engine; from: number; to: number; seconds: number; first: boolean; last: boolean; reason?: string }

/** Where an engine would cut, and why it can't, for a span of a clip. A stack's span is fixed. */
function plan(engine: Engine, clip: Clip, src: Source, a: number, b: number, fixed: boolean): Plan {
  const f = 1 / src.fps
  const snap = (t: number) => toFrame(t, src.fps)
  let from: number, to: number
  // A bridge starts from the frame before the span, so at the very start of a file it leaves a moment.
  const floor = engine.kind === 'bridge' && clip.in < f ? clip.in + MIN_CLIP : clip.in
  if (fixed) { from = a; to = b } else {
    from = snap(Math.max(floor, a - PAD))
    to = snap(Math.min(clip.out, b + PAD))
    // A bridge's frames are whole seconds: widen the span to fit them, evenly, inside the clip.
    const want = engine.kind === 'bridge' ? Math.min(engine.max, Math.max(engine.min, Math.ceil(to - from + f - 1e-6))) - f : Math.max(engine.min, to - from)
    let extra = want - (to - from)
    if (extra > 0) {
      const left = Math.max(0, Math.min(extra / 2, from - floor))
      from -= left; extra -= left
      const right = Math.min(extra, clip.out - to)
      to += right; extra -= right
      from = Math.max(floor, from - extra)
      from = snap(from); to = snap(to)
    }
    if (from < floor - 1e-6) from = Math.ceil(floor * src.fps - 1e-6) / src.fps
    // No slivers: a leftover shorter than a clip can be joins the span.
    if (from - clip.in < MIN_CLIP && floor === clip.in) from = clip.in
    if (clip.out - to < MIN_CLIP) to = clip.out
  }
  const w = to - from
  const first = from - f >= -1e-6
  const last = to + f <= src.duration + 1e-6
  const seconds = engine.kind === 'bridge' ? Math.min(engine.max, Math.max(engine.min, Math.round(w + f))) : Math.max(1, Math.ceil(w - 0.02))
  // The span only stays short when there's no more clip to widen it into.
  const short = (n: number) => fixed ? `${engine.title} needs about ${n} seconds; these are ${w.toFixed(1)} s.` : `This clip is only ${(clip.out - clip.in).toFixed(1)} s long; ${engine.title} needs about ${n} s.`
  let reason: string | undefined
  if (from > a + 1e-6 || to < b - 1e-6) reason = engine.kind === 'bridge' && from > a ? 'Needs a moment of video before the span. Use Rework, or start the span a little later.' : `${engine.title} can’t cover all of these seconds.`
  else if (engine.kind === 'bridge') {
    if (!first) reason = 'Needs a moment of video before the span. Use Rework, or start the span a little later.'
    else if (w + f > engine.max * STRETCH) reason = `Redo at most ${engine.max} seconds at a time with ${engine.title}.`
    else if (seconds / (w + f) > STRETCH) reason = short(Math.ceil(engine.min / STRETCH))
  } else if (w > engine.max) reason = `Redo at most ${engine.max} seconds at a time with ${engine.title}.`
  else if (w < engine.min - 1e-6) reason = short(engine.min)
  return { engine, from, to, seconds, first, last, reason }
}

/** Which services can run a take now: why none can, or the ones that can. */
async function servicesReady(): Promise<{ blocked: string } | { usable: Set<string> }> {
  const s = await getSettings()
  if (s.planOnly) return { blocked: 'Redoing seconds is charged per run, and Kinomend is set to use your plans only.' }
  const [fal, or, hf] = await Promise.all([falKey(), orKey(), hfKey()])
  const usable = new Set([fal.key && 'fal', or.key && 'openrouter', hf.key && 'higgsfield'].filter((x): x is string => !!x))
  if (!usable.size) return { blocked: 'Add a fal key in Settings to redo seconds.' }
  return { usable }
}

/** The original prompt behind a library clip, so a take continues the same shot. */
async function promptOf(src: Source): Promise<string> {
  const m = src.ref.match(/^job:([\w-]+)/)
  if (!m) return ''
  const job = await getJob(m[1])
  return job?.prompt?.trim() ?? ''
}

/** The full prompt sent for a take: the original words plus only this take's change. */
function promptFor(kind: EngineKind, base: string, change: string): string {
  const c = change.trim()
  if (kind === 'rework') return [c || 'Clean up this shot and keep everything else the same.', base && `The shot: ${base}`, 'Keep the people, objects, camera, lighting and colours the same, and keep the motion.'].filter(Boolean).join(' ')
  return [base || 'Continue this shot naturally.', c && `In this moment: ${c}.`, 'Start exactly on the first frame and end exactly on the last frame given; keep the camera, lighting and colours the same.'].filter(Boolean).join(' ')
}

const clipInfo = (f: ProjectFile, clipId: string) => {
  const i = f.project.clips.findIndex(c => c.id === clipId)
  if (i < 0) throw fail('That clip isn’t in the project any more.', 404)
  const clip = f.project.clips[i]
  return { clip, index: i, start: starts(f.project)[i] }
}

/**
 * The engines, their spans and their prices for redoing `from`–`to` (timeline seconds) of a clip, or
 * for another take of a clip that's already being redone.
 */
export async function quote(projectId: string, req: { clipId: string; from?: number; to?: number }): Promise<Quote> {
  return (await quoteAll(projectId, req)).quote
}

/** The quote, plus every service's version of every way, so a take runs on the one that was offered. */
async function quoteAll(projectId: string, req: { clipId: string; from?: number; to?: number }): Promise<{ quote: Quote; variants: EngineQuote[] }> {
  const f = await readFile(projectId)
  const { clip, start } = clipInfo(f, req.clipId)
  const stack = clip.stack ? f.stacks?.[clip.stack] : undefined
  const src = stack?.source ?? clip.source
  if (src.kind !== 'video') throw fail('Only video seconds can be redone. Pick a video clip.')
  let a: number, b: number
  if (stack) { a = stack.from; b = stack.to } else {
    if (req.from === undefined || req.to === undefined) throw fail('Choose the seconds to redo.')
    a = Math.max(clip.in, clip.in + (Math.min(req.from, req.to) - start))
    b = Math.min(clip.out, clip.in + (Math.max(req.from, req.to) - start))
    if (b - a < 1 / src.fps) throw fail('Choose at least a frame or two to redo.')
  }
  const ready = await servicesReady()
  const basePrompt = stack?.basePrompt ?? await promptOf(src)
  const short = Math.min(src.height, src.width)
  const quoteOne = async (e: Engine): Promise<EngineQuote> => {
    const pl = plan(e, clip, src, a, b, !!stack)
    const model = await getModel(e.endpoint)
    const costs: Record<string, number | null> = {}
    for (const r of e.resolutions) costs[r] = await estimateFor(e.endpoint, { ...e.input({ prompt: 'x', first: 'x', last: 'x', clip: 'x', seconds: pl.seconds, resolution: r, aspect: aspectOf(src) }), duration: pl.seconds }).catch(() => null)
    // 720p by default: sharp enough beside 1080p footage at well under half the price.
    const resolution = short < 720 ? e.resolutions[0] : e.resolutions.includes('720p') ? '720p' : e.resolutions[0]
    const service = PROVIDER_LABEL[providerOfId(e.endpoint)]
    const reason = 'blocked' in ready ? ready.blocked
      : !ready.usable.has(providerOfId(e.endpoint)) ? `Add a ${service} key in Settings to use ${e.title}.`
      : !model ? 'This model isn’t available right now.'
      : e.minSide && short < e.minSide ? `${e.title} needs footage at least ${e.minSide} pixels on its short side. Try Quick bridge.`
      : pl.reason
    return { id: e.id, kind: e.kind, title: e.title, blurb: e.blurb, modelTitle: `${model?.title ?? e.endpoint}, on ${service}`, endpoint: e.endpoint, available: !reason, reason, from: pl.from, to: pl.to, seconds: pl.seconds, resolutions: e.resolutions, resolution, costs } satisfies EngineQuote
  }
  // One row per way of redoing: the cheapest service that can do it, else the one whose reason helps most (a service
  // with a key says what's wrong with the span; without one, which key to add).
  const variants = await Promise.all(ENGINES.map(quoteOne))
  const engines = [...new Set(ENGINES.map(e => e.id))].map(id => {
    const all = variants.filter(q => q.id === id)
    const open = cheapestFirst(all.filter(q => q.available))
    const keyed = 'usable' in ready ? all.filter(q => ready.usable.has(providerOfId(q.endpoint))) : []
    return open[0] ?? keyed[0] ?? all[0]
  })
  return { quote: { clipId: clip.id, selection: { from: a, to: b }, stack: stack?.id ?? null, basePrompt, engines }, variants }
}

/**
 * The service a take runs on: the one the quote offered when it's named (and nowhere else, so the price shown is the
 * price charged), else the cheapest one that can run it at the quality asked for. May be unavailable, with its reason.
 */
export function pickTake(variants: EngineQuote[], req: Pick<TakeRequest, 'engine' | 'endpoint' | 'resolution'>): EngineQuote {
  const mine = variants.filter(v => v.id === req.engine)
  if (!mine.length) throw fail('Choose how to redo it.')
  if (req.endpoint) return mine.find(v => v.endpoint === req.endpoint) ?? (() => { throw fail('That way of redoing it changed. Check the price and try again.', 409) })()
  const open = cheapestFirst(mine.filter(v => v.available), req.resolution)
  // None can: the one whose reason is about the span says more than one asking for a key.
  return open[0] ?? mine.find(v => !/key in Settings/.test(v.reason ?? '')) ?? mine[0]
}

/** Cheapest first at each one's own quality, or at `resolution` where it has it; unpriced last. */
const cheapestFirst = (qs: EngineQuote[], resolution?: string) => {
  const at = (q: EngineQuote) => q.costs[resolution && q.resolutions.includes(resolution) ? resolution : q.resolution] ?? Infinity
  return [...qs].sort((x, y) => at(x) - at(y))
}

// ---------- Making a take ----------
const ff = (args: string[], timeout = 180_000) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout, maxBuffer: 64 * 1024 * 1024 })
const fileOfUrl = async (url: string) => {
  const m = url.match(/^\/api\/media\/(.+)$/)
  const file = m && await mediaFile(m[1].split('/').map(decodeURIComponent))
  if (!file) throw fail('That file isn’t in the library any more.', 404)
  return file
}
const urlOf = (projectId: string, name: string) => `/api/media/edit-${projectId}/${name}`
const t6 = (n: number) => Math.max(0, n).toFixed(6)

/** One exact frame (by number) as a PNG. */
async function frameAt(file: string, fps: number, t: number, out: string) {
  const n = Math.max(0, Math.round(t * fps))
  // Seek to a whole number of frames before it, then pick the frame by number so it's exact.
  const k = Math.min(n, Math.round(fps))
  const from = (n - k) / fps
  await ff(['-ss', t6(from - (from > 0 ? 0.25 / fps : 0)), '-i', file, '-vf', `select=eq(n\\,${k})`, '-frames:v', '1', '-fps_mode', 'passthrough', out])
  await fs.access(out).catch(() => { throw fail('Couldn’t read that frame of the video.', 422) })
}

export type TakeRequest = {
  clipId: string; from?: number; to?: number; engine: string; resolution?: string; change?: string; author: Author; maxCost?: number
  /** The service and model the quote offered. The take runs there or not at all, never quietly somewhere else. */
  endpoint?: string
}

/** Starts a take: sends the frames (or the span) to the engine and adds the take to the clip's stack. */
export async function makeTake(projectId: string, req: TakeRequest): Promise<ProjectView & { take: Take }> {
  const { quote: q, variants } = await quoteAll(projectId, req)
  const eq = (() => { try { return pickTake(variants, req) } catch (e) { throw Object.assign(e as Error, { quote: q }) } })()
  const engine = ENGINES.find(e => e.endpoint === eq.endpoint)
  if (!engine) throw fail('Choose how to redo it.')
  if (!eq.available) throw Object.assign(fail(eq.reason ?? 'That way of redoing it isn’t available.'), { quote: q })
  const resolution = req.resolution && eq.resolutions.includes(req.resolution) ? req.resolution : eq.resolution
  const cost = eq.costs[resolution] ?? null
  if (req.maxCost !== undefined && (cost == null || cost > req.maxCost + 1e-9)) {
    throw Object.assign(fail(cost == null ? 'This take can’t be priced, so it wasn’t started.' : `This take costs about $${cost.toFixed(2)}, over the $${req.maxCost.toFixed(2)} allowed.`, 402), { quote: q })
  }
  const f0 = await readFile(projectId)
  const { clip } = clipInfo(f0, req.clipId)
  const stack0 = clip.stack ? f0.stacks?.[clip.stack] : undefined
  const src = stack0?.source ?? clip.source
  const file = await fileOfUrl(src.url)
  const takeId = newId('t')
  const dir = editDir(projectId)
  await fs.mkdir(dir, { recursive: true })
  const fr = 1 / src.fps
  let first: string | null = null, last: string | null = null, span: string | null = null
  if (engine.kind === 'bridge') {
    await frameAt(file, src.fps, eq.from - fr, path.join(dir, `${takeId}-first.png`))
    first = urlOf(projectId, `${takeId}-first.png`)
    if (eq.to + fr <= src.duration + 1e-6) {
      await frameAt(file, src.fps, eq.to, path.join(dir, `${takeId}-last.png`)).then(() => { last = urlOf(projectId, `${takeId}-last.png`) }).catch(() => {})
    }
  } else {
    await ff(['-ss', t6(eq.from - 0.25 * fr), '-i', file, '-t', t6(eq.to - eq.from), '-an', '-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(dir, `${takeId}-span.mp4`)])
    span = urlOf(projectId, `${takeId}-span.mp4`)
  }
  const basePrompt = q.basePrompt
  const change = (req.change ?? '').trim().slice(0, 1000)
  const prompt = promptFor(engine.kind, basePrompt, change)
  const model = await getModel(engine.endpoint)
  const job = await startGeneration({
    endpoint: engine.endpoint, modelTitle: model?.title ?? engine.title, mode: 'video', prompt,
    input: engine.input({ prompt, first, last, clip: span, seconds: eq.seconds, resolution, aspect: aspectOf(src) }),
    estCost: cost, billSeconds: eq.seconds, source: req.author === 'claude' ? 'claude' : 'studio',
  })

  // Saved as one step: the span becomes its own clip (an Undo step) and the take joins its stack.
  const out = await locked(projectId, async () => {
    const f = await readFile(projectId)
    const cur = f.project.clips.find(c => c.id === req.clipId)
    if (!cur || (stack0 ? cur.stack !== stack0.id : !!cur.stack)) {
      await cancel(job).catch(() => {})
      await patchJob(job.id, { status: 'canceled', finishedAt: Date.now() })
      throw fail('That clip changed while the take was being sent, so it was stopped. Try again.', 409)
    }
    f.stacks ??= {}
    let stack = stack0 ? f.stacks[stack0.id] : undefined
    if (!stack) {
      stack = { id: newId('s'), source: src, from: eq.from, to: eq.to, basePrompt, takes: [], createdAt: Date.now() }
      f.stacks[stack.id] = stack
      const op = { type: 'span' as const, clipId: cur.id, from: eq.from, to: eq.to, stack: stack.id }
      f.undo = [...f.undo, { label: describe(op, f.project), author: req.author, at: Date.now(), before: f.project }].slice(-HISTORY)
      f.redo = []
      f.project = apply(f.project, op)
    }
    const take: Take = {
      id: takeId, n: stack.takes.length + 1, engine: engine.id, model: engine.endpoint, modelTitle: model?.title ?? engine.title,
      change, prompt, resolution, state: 'making', jobId: job.id, cost: job.estCost, author: req.author, createdAt: Date.now(),
    }
    // What the clip shows now: the finished take replaces it, unless you've picked another one by then.
    take.over = f.project.clips.find(c => c.id === cur.id)?.take ?? 'original'
    stack.takes.push(take)
    await writeFile(f)
    return { ...announce(f), take }
  })
  watch(projectId, out.take.id)
  return out
}

/** Stops a take that's still being made. */
export async function stopTake(projectId: string, takeId: string): Promise<ProjectView> {
  const { take } = await findTake(projectId, takeId)
  if (take.state !== 'making' || !take.jobId) return view(await readFile(projectId))
  const job = await getJob(take.jobId)
  if (job && (job.status === 'queued' || job.status === 'running')) {
    await cancel(job).catch(() => {})
    await patchJob(job.id, { status: 'canceled', finishedAt: Date.now() }, j => j.status === 'queued' || j.status === 'running')
  }
  return setTake(projectId, takeId, t => { t.state = 'failed'; t.error = 'Stopped.'; t.finishedAt = Date.now() })
}

async function findTake(projectId: string, takeId: string) {
  const f = await readFile(projectId)
  for (const stack of Object.values(f.stacks ?? {})) {
    const take = stack.takes.find(t => t.id === takeId)
    if (take) return { f, stack, take }
  }
  throw fail('That take isn’t in this project.', 404)
}

/** Changes a single take, saves and tells open editors. */
function setTake(projectId: string, takeId: string, fn: (t: Take, s: Stack, f: ProjectFile) => void | Promise<void>): Promise<ProjectView> {
  return locked(projectId, async () => {
    const f = await readFile(projectId)
    for (const stack of Object.values(f.stacks ?? {})) {
      const t = stack.takes.find(x => x.id === takeId)
      if (t) { await fn(t, stack, f); await writeFile(f); return announce(f) }
    }
    return view(f)
  })
}

// ---------- Watching, finishing, checking ----------
const g = globalThis as unknown as { __takes?: Set<string> }
const watching = (g.__takes ??= new Set())

/** Picks up takes that were being made or finished when the server last stopped. */
export async function resumeTakes(projectId: string) {
  const f = await readFile(projectId).catch(() => null)
  for (const stack of Object.values(f?.stacks ?? {})) {
    for (const t of stack.takes) {
      if (t.state === 'making' || t.state === 'finishing') watch(projectId, t.id)
      else if (t.state === 'ready' && t.check?.state === 'looking') void check(projectId, t.id)
    }
  }
}

function watch(projectId: string, takeId: string) {
  const key = `${projectId}:${takeId}`
  if (watching.has(key)) return
  watching.add(key)
  void (async () => {
    try {
      for (;;) {
        const { take } = await findTake(projectId, takeId)
        if (take.state !== 'making' && take.state !== 'finishing') return
        const job = take.jobId ? await refreshJob(take.jobId) : undefined
        if (!job) { await setTake(projectId, takeId, t => { t.state = 'failed'; t.error = 'The run for this take was deleted from the library.' }); return }
        if (job.status === 'failed' || job.status === 'canceled') {
          await setTake(projectId, takeId, t => { t.state = 'failed'; t.error = job.status === 'canceled' ? 'Stopped.' : job.error ?? 'The model couldn’t make this take.'; t.finishedAt = Date.now(); t.cost = job.status === 'canceled' ? t.cost : job.estCost })
          return
        }
        if (job.status === 'done') { await finish(projectId, takeId, job); return }
        await new Promise(r => setTimeout(r, 4000))
      }
    } catch (e) {
      // Our own messages are for people; a tool's raw output goes to the server log only.
      const plain = (e as { status?: number }).status ? (e as Error).message : 'This take couldn’t be put together. Make it again, or try another way.'
      if (!(e as { status?: number }).status) console.error('[editor] take', takeId, e)
      await setTake(projectId, takeId, t => { t.state = 'failed'; t.error = plain }).catch(() => {})
    } finally { watching.delete(key) }
  })()
}

type Rgb = { mean: number[]; std: number[] }
async function stats(file: string, t: number): Promise<Rgb> {
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', t6(t), '-i', file, '-frames:v', '1', '-vf', 'scale=96:-2,format=rgb24', '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 60_000 })
  const b = stdout as unknown as Buffer
  const sum = [0, 0, 0], sq = [0, 0, 0]
  const n = Math.floor(b.length / 3)
  if (!n) throw new Error('empty frame')
  for (let i = 0; i < n * 3; i++) { sum[i % 3] += b[i]; sq[i % 3] += b[i] * b[i] }
  const mean = sum.map(s => s / n)
  return { mean, std: sq.map((s, c) => Math.sqrt(Math.max(1, s / n - mean[c] ** 2))) }
}

/** How alike two pictures are, 0–1 (SSIM). */
async function likeness(a: string, b: string): Promise<number> {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-i', a, '-i', b, '-lavfi', '[0:v]scale=320:180,format=gray[a];[1:v]scale=320:180,format=gray[b];[a][b]ssim', '-f', 'null', '-'], { timeout: 60_000 })
  const m = String(stderr).match(/All:([\d.]+)/)
  return m ? Math.round(Number(m[1]) * 1000) / 1000 : 0
}

/** Cuts the model's video to the span, matches its colour, blends the joins and keeps the original sound. */
async function finish(projectId: string, takeId: string, job: Job) {
  await setTake(projectId, takeId, t => { t.state = 'finishing'; t.cost = job.estCost })
  const { stack, take } = await findTake(projectId, takeId)
  const engine = ENGINES.find(e => e.id === take.engine)!
  const out = job.outputs.find(o => o.kind === 'video')
  if (!out) throw new Error('The model finished without a video.')
  const gen = await fileOfUrl(out.url)
  const genSrc = await resolveSource(out.url)
  const src = stack.source
  const orig = await fileOfUrl(src.url)
  const fps = src.fps
  const fr = 1 / fps
  const w = stack.to - stack.from
  // Where the span sits in the model's video: a bridge starts on the frame before the span.
  const lead = engine.kind === 'bridge' ? fr : 0
  const k = (w + lead) / Math.max(0.1, genSrc.duration)
  const blend = Math.max(2 * fr, Math.min(PAD, w / 4))
  // Colour: match the new frames to the original at both ends of the span.
  const at = [blend, Math.max(blend, w - blend - fr)]
  let lut = ''
  try {
    const pairs = await Promise.all(at.map(async t => [await stats(orig, stack.from + t), await stats(gen, (t + lead) / k)] as const))
    const ch = [0, 1, 2].map(c => {
      const so = (pairs[0][0].std[c] + pairs[1][0].std[c]) / 2, sg = (pairs[0][1].std[c] + pairs[1][1].std[c]) / 2
      const mo = (pairs[0][0].mean[c] + pairs[1][0].mean[c]) / 2, mg = (pairs[0][1].mean[c] + pairs[1][1].mean[c]) / 2
      const gain = Math.max(0.85, Math.min(1.18, so / sg))
      const off = Math.max(-25, Math.min(25, mo - mg * gain))
      return { gain, off }
    })
    if (ch.some(c => Math.abs(c.gain - 1) > 0.01 || Math.abs(c.off) > 1)) {
      const e = (c: { gain: number; off: number }) => `clip(val*${c.gain.toFixed(4)}+${c.off.toFixed(2)}\\,0\\,255)`
      lut = `,format=rgb24,lutrgb=r='${e(ch[0])}':g='${e(ch[1])}':b='${e(ch[2])}'`
    }
  } catch { /* no colour match; the blend still hides most of it */ }
  const dir = editDir(projectId)
  await fs.mkdir(dir, { recursive: true })
  const final = path.join(dir, `${takeId}.mp4`)
  const W = src.width, H = src.height
  const graph = [
    `[0:v]trim=duration=${t6(w)},setpts=PTS-STARTPTS,fps=${fps},scale=${W}:${H},setsar=1,format=yuv420p,settb=AVTB[o]`,
    `[1:v]setpts=PTS*${k.toFixed(6)},fps=${fps},trim=start=${t6(lead)}:duration=${t6(w)},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1${lut},format=yuv420p,settb=AVTB[g]`,
    // Original frames fade into the new ones over the padding at the start, and back at the end.
    `[o][g]blend=all_expr='A+(B-A)*clip(min(T/${blend.toFixed(4)}\\,(${t6(w)}-T)/${blend.toFixed(4)})\\,0\\,1)':shortest=1[v]`,
  ].join(';')
  const args = ['-ss', t6(stack.from - 0.25 * fr), '-t', t6(w + 2 * fr), '-i', orig, '-i', gen, '-filter_complex', graph, '-map', '[v]']
  if (src.hasAudio) args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k')
  args.push('-t', t6(w), '-c:v', 'libx264', '-crf', '16', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', `${final}.part.mp4`)
  await ff(args, 600_000)
  await fs.rename(`${final}.part.mp4`, final)
  const url = urlOf(projectId, `${takeId}.mp4`)

  // Ready: it replaces what the clip showed when it was asked for, unless you picked another take since.
  await locked(projectId, async () => {
    const f = await readFile(projectId)
    const s = f.stacks?.[stack.id]
    const t = s?.takes.find(x => x.id === takeId)
    if (!s || !t) return
    t.state = 'ready'; t.url = url; t.finishedAt = Date.now(); t.check = { state: 'looking' }
    const over = t.over ?? 'original'
    const showing = f.project.clips.filter(c => c.stack === s.id && c.take === over)
    if (showing.length) {
      const before = f.project
      for (const c of showing) f.project = apply(f.project, await takeOp(s, c.id, t.id))
      f.undo = [...f.undo, { label: `Use take ${t.n}`, author: t.author, at: Date.now(), before }].slice(-HISTORY)
      f.redo = []
    }
    await writeFile(f)
    announce(f)
  })
  void check(projectId, takeId)
}

/** The free seam check: measures the joins, then asks Claude (on your plan) to look at them. */
export async function check(projectId: string, takeId: string): Promise<void> {
  const key = `check:${projectId}:${takeId}`
  if (watching.has(key)) return
  watching.add(key)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'kinomend-check-'))
  try {
    const { stack, take } = await findTake(projectId, takeId)
    if (!take.url) return
    await setTake(projectId, takeId, t => { t.check = { state: 'looking' } })
    const src = stack.source
    const orig = await fileOfUrl(src.url)
    const made = await fileOfUrl(take.url)
    const fr = 1 / src.fps
    const w = stack.to - stack.from
    const blend = Math.max(2 * fr, Math.min(PAD, w / 4))
    const pics = {
      before: path.join(tmp, '1-before.png'), start: path.join(tmp, '2-new-start.png'), middle: path.join(tmp, '3-new-middle.png'),
      end: path.join(tmp, '4-new-end.png'), after: path.join(tmp, '5-after.png'),
    }
    await frameAt(orig, src.fps, Math.max(0, stack.from - fr), pics.before)
    await frameAt(made, src.fps, Math.min(w - fr, blend), pics.start)
    await frameAt(made, src.fps, w / 2, pics.middle)
    await frameAt(made, src.fps, Math.max(0, w - blend - fr), pics.end)
    const hasAfter = stack.to + fr <= src.duration + 1e-6
    if (hasAfter) await frameAt(orig, src.fps, stack.to, pics.after)
    const match = { start: await likeness(pics.before, pics.start), end: hasAfter ? await likeness(pics.end, pics.after) : 1 }
    await setTake(projectId, takeId, t => { t.check = { state: 'looking', match } })
    const images = [pics.before, pics.start, pics.middle, pics.end, ...(hasAfter ? [pics.after] : [])]
    const ask = [
      `You are checking a video edit for the user. Seconds ${stack.from.toFixed(2)} to ${stack.to.toFixed(2)} of a clip were remade by an AI video model and spliced back in.`,
      `The pictures, in order: 1 the last original frame before the new part; 2, 3 and 4 the start, middle and end of the new part${hasAfter ? '; 5 the first original frame after it' : ''}.`,
      stack.basePrompt ? `The clip was made from: "${stack.basePrompt.slice(0, 600)}".` : '',
      take.change ? `What was asked for these seconds: "${take.change}".` : 'Nothing specific was asked; it should simply look right.',
      'Check: do the new frames match the original around them (same people, objects, look, colour, lighting and camera)? Any AI glitch (melting, warped hands or text, things appearing or vanishing)? Did it do what was asked?',
      'Answer with only a JSON object: {"verdict": "good" | "small" | "redo", "advice": "one or two short, plain sentences for the user, naming what to look at"}. "small" means usable with a small flaw.',
    ].filter(Boolean).join('\n')
    const answer = await askClaude(ask, images, tmp)
    const verdict = (['good', 'small', 'redo'] as const).find(v => v === answer.verdict)
    const advice = typeof answer.advice === 'string' ? answer.advice.slice(0, 400) : undefined
    await setTake(projectId, takeId, t => { t.check = { state: verdict ? 'done' : 'failed', match, verdict, advice, error: verdict ? undefined : 'The check didn’t give a clear answer.' } })
  } catch (e) {
    const plain = (e as { status?: number }).status ? (e as Error).message : 'The check couldn’t run. Try it again.'
    if (!(e as { status?: number }).status) console.error('[editor] check', takeId, e)
    await setTake(projectId, takeId, t => {
      const prev: SeamCheck | undefined = t.check
      t.check = { ...prev, state: 'failed', error: plain }
    }).catch(() => {})
  } finally {
    watching.delete(key)
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

/** Runs Claude Code on the user's own plan, read-only, able to open only these pictures. */
function askClaude(prompt: string, images: string[], cwd: string): Promise<Record<string, unknown>> {
  // The user's own CLI login pays (their plan), never a key or session inherited from where this server started.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ANTHROPIC_') && !k.startsWith('CLAUDE_') && k !== 'CLAUDECODE')) as NodeJS.ProcessEnv
  const cli = brandEnv('CLAUDE_CLI') || path.join(os.homedir(), '.local/bin/claude')
  const args = ['-p', '--output-format', 'json', '--restricted', '--tools', 'Read', '--allowedTools', ...images.map(i => `Read(/${i})`),
    '--permission-mode', 'dontAsk', '--strict-mcp-config', '--', `${prompt}\n\nLook at these pictures with the Read tool before answering:\n${images.join('\n')}`]
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let out = '', errText = ''
    child.stdout.on('data', d => { out += d })
    child.stderr.on('data', d => { errText += d })
    const timer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* gone */ } }, 240_000)
    child.on('error', () => { clearTimeout(timer); reject(fail('Claude Code isn’t installed on this Mac, so the seam check was skipped.')) })
    child.on('close', code => {
      clearTimeout(timer)
      let result = ''
      try { result = String((JSON.parse(out) as { result?: unknown }).result ?? '') } catch { result = out }
      if (code) {
        const limit = /hit your (\w+ )?limit|usage limit|rate limit/i.test(result + errText)
        reject(fail(limit ? 'Your Claude plan’s usage limit is reached. Check again later.' : 'Claude couldn’t look at this take.'))
        return
      }
      const m = result.match(/\{[\s\S]*\}/)
      try { resolve(m ? JSON.parse(m[0]) as Record<string, unknown> : {}) } catch { resolve({}) }
    })
  })
}

export const engineIds = [...new Set(ENGINES.map(e => e.id))]
