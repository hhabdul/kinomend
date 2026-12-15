import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isActive, motionBy, type Brief, type Character, type Film, type FilmWithShots, type Shot } from '@/lib/films'
import type { Job } from '@/lib/types'
import { onPlan } from '../codex/account'
import { modeFor } from '../estimate'
import { startGeneration } from '../generate'
import { PlanOnlyError } from '../planOnly'
import { DATA_DIR, getJob, listJobs, MEDIA_DIR, mediaFile, newId, saveJob } from '../store'
import { getFilm, getShots, note, patchFilm, patchShot, setShots } from './db'
import { FPS, freeBytes, jobFile, probe, sleep, waitJob } from './ff'
import { clipSeconds, DEFAULT_NARRATOR, motionInput, musicInput, musicSeconds, PLAN_PRICES, priceOf, stillInput, voiceInput } from './models'
import { writeOutline, writeScene, type Outline } from './planner'
import { assemble, cues, filmSize, fmt, framesFor, inspect, loopMusic, renderPicture, renderSound, srt } from './render'
import { makeScene3d, MAX_SCENE_SECONDS, sceneBlender, Scene3dError, writeFigures } from './scene3d'
import { speakLocal, toWav } from './voice'

/**
 * The film engine. It runs inside the studio's server, survives restarts (every step is saved in
 * films.db before and after it runs), and never spends past the film's budget.
 *
 *   planning   -> the writer makes the outline, then every scene's shots (3 scenes at a time)
 *   review     -> waits for the user to read the plan and its price, and press Make
 *   making     -> cast reference pictures first, then every shot: voice, picture, motion, render
 *   assembling -> joins, mixes, sets loudness, checks the result, adds it to the library
 *
 * Paid runs are library jobs tagged "film:<film>:<shot>:<kind>", so after a restart a run that was
 * already sent is found and waited on, never paid for twice.
 */

type State = { running: Map<string, AbortController>; started?: boolean }
const g = globalThis as unknown as { __films?: State }
const state: State = (g.__films ??= { running: new Map() })

class Gate {
  private active = 0
  private queue: (() => void)[] = []
  constructor(private size: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) await new Promise<void>(r => this.queue.push(r))
    this.active++
    try { return await fn() } finally { this.active--; this.queue.shift()?.() }
  }
}

// Shared by all films: the ChatGPT plan, paid services and this Mac's processor each have a limit.
const gates = ((globalThis as unknown as { __filmGates?: Record<string, Gate> }).__filmGates ??= {
  write: new Gate(3), plan: new Gate(2), paid: new Gate(4), motion: new Gate(3), voice: new Gate(3), render: new Gate(2),
})
// 3D scenes: two written and checked at a time (plan runs), one Blender render at a time (it uses the whole computer).
gates.scene ??= new Gate(2)
gates.blender ??= new Gate(1)

class BudgetError extends Error {}
/** A step charged per run while Take One is set to plans only: retrying can't help, so the film pauses and says why. */
const pauseFor = (e: unknown) => e instanceof PlanOnlyError ? new BudgetError(`Paused: ${e.message}`) : e

/** Film ids are `f` plus base-36 (newId('f')); anything else could point a folder path elsewhere. */
export const isFilmId = (id: string) => /^f[a-z0-9]{6,40}$/.test(id)
function filmId(id: string) {
  if (!isFilmId(id)) throw new Error('That isn’t a film id.')
  return id
}
export const workDir = (id: string) => path.join(DATA_DIR, 'films', filmId(id))
export const outDir = (id: string) => path.join(MEDIA_DIR, `film-${filmId(id)}`)

// ---------- Control ----------

/** How many films are being worked on right now. */
export const filmsRunning = () => state.running.size

/** Starts (or resumes) work on a film if it needs any. Safe to call any number of times. */
export function kick(id: string) {
  if (state.running.has(id)) return
  const f = getFilm(id)
  if (!f || f.paused || !isActive(f)) return
  const ctl = new AbortController()
  state.running.set(id, ctl)
  void run(id, ctl.signal).finally(() => {
    if (state.running.get(id) === ctl) state.running.delete(id)
  })
}

/** Stops work on a film now (runs already sent to a service finish in the library). */
export function halt(id: string) {
  state.running.get(id)?.abort()
  state.running.delete(id)
}

/** Picks up every unfinished film after the studio starts. */
export function resumeAll() {
  if (state.started) return
  state.started = true
  void (async () => {
    const { listFilms } = await import('./db')
    for (const f of listFilms()) if (isActive(f) && !f.paused) kick(f.id)
  })().catch(e => console.error('[films] resume failed:', e))
}

async function run(id: string, signal: AbortSignal) {
  try {
    for (;;) {
      const f = getFilm(id)
      if (!f || f.paused || !isActive(f) || signal.aborted) return
      if (f.status === 'planning') await plan(f, signal)
      else if (f.status === 'making') await make(f, signal)
      else if (f.status === 'assembling') await finish(f, signal)
    }
  } catch (e) {
    if (signal.aborted) return
    const err = e as Error
    if (err instanceof BudgetError) {
      patchFilm(id, () => ({ paused: true, stage: err.message }))
      note(id, err.message)
      return
    }
    console.error(`[films] ${id}:`, err)
    patchFilm(id, () => ({ status: 'failed', error: err.message, stage: 'Stopped by a problem' }))
    note(id, `Stopped: ${err.message}`)
  }
}

// ---------- Planning ----------

async function plan(f: Film, signal: AbortSignal) {
  if (!f.scenes.length) {
    patchFilm(f.id, () => ({ stage: 'Writing the outline' }))
    const o = await writeOutline(f.brief, signal)
    patchFilm(f.id, () => ({
      title: o.title, bible: o.bible,
      characters: o.characters.map(c => ({ ...c, status: 'pending' as const })),
      scenes: o.scenes.map(s => ({ ...s, id: newId('c') })),
      stage: `Writing scene 1 of ${o.scenes.length}`,
    }))
    note(f.id, `Outline: “${o.title}”, ${o.scenes.length} scenes, ${o.characters.length} recurring characters.`)
    f = getFilm(f.id)!
  }
  const outline: Outline = { title: f.title, bible: f.bible, characters: f.characters, scenes: f.scenes }
  const written = new Set(getShots(f.id).map(s => s.scene))
  const todo = f.scenes.map((_, i) => i).filter(i => !written.has(i))
  let done = f.scenes.length - todo.length
  await Promise.all(todo.map(i => gates.write.run(async () => {
    if (signal.aborted) throw new Error('Canceled.')
    const planned = await writeScene(f.brief, outline, i, i ? `${f.scenes[i - 1].title}: ${f.scenes[i - 1].summary}` : '', signal)
    const fresh: Shot[] = planned.map((p, k) => ({ ...p, id: newId('s'), scene: i, order: k, status: 'pending', tries: 0 }))
    const all = [...getShots(f.id).filter(s => s.scene !== i), ...fresh].sort((a, b) => a.scene - b.scene || a.order - b.order)
    setShots(f.id, all.map((s, n) => ({ ...s, order: n })))
    done++
    patchFilm(f.id, () => ({ stage: `Wrote ${done} of ${f.scenes.length} scenes`, progress: { done, total: f.scenes.length } }))
  })))
  const shots = getShots(f.id)
  const estimate = await estimateFilm({ ...getFilm(f.id)!, shots })
  patchFilm(f.id, () => ({ status: 'review', stage: 'Ready for you to check', estimate, progress: { done: 0, total: shots.length } }))
  note(f.id, `Plan ready: ${shots.length} shots. Estimated cost ${money(estimate.low)}${estimate.high > estimate.low ? `–${money(estimate.high)}` : ''}.`)
}

/** What the plan should cost, before anything paid starts. */
export async function estimateFilm(f: FilmWithShots): Promise<{ low: number; high: number; pictures?: number }> {
  const planPictures = await onPlan()
  // A 3D shot needs no picture: its poster is a frame of the render.
  const drawn = f.shots.filter(s => motionBy(f.brief, s) !== '3d')
  const toDraw = drawn.filter(s => !s.keyframe).length + f.characters.filter(c => c.status !== 'ready').length
  const stills = planPictures ? 0 : (drawn.length + f.characters.length) * PLAN_PRICES.stillPaid
  const motion = f.shots.filter(s => motionBy(f.brief, s) === 'paid').reduce((sum, s) => sum + clipSeconds(s.seconds) * PLAN_PRICES.motionPerSecond, 0)
  const voice = f.brief.voice === 'studio' ? f.shots.reduce((n, s) => n + s.line.length, 0) / 1000 * PLAN_PRICES.voicePerKchar : 0
  const total = f.shots.reduce((n, s) => n + s.seconds, 0)
  const music = f.brief.makeMusic && !f.brief.music ? Math.ceil(musicSeconds(total) / 60) * PLAN_PRICES.musicPerMinute : 0
  const low = stills + motion + voice + music
  // Narration often runs a little longer than planned, and a failed run is sometimes retried.
  return { low: round(low), high: round(low * 1.25), ...(planPictures ? { pictures: toDraw } : {}) }
}

// ---------- Making ----------

async function make(f: Film, signal: AbortSignal) {
  const shots = getShots(f.id)
  const need = 400 * 1024 * 1024 + f.brief.minutes * 60 * 3 * 1024 * 1024
  const free = await freeBytes(DATA_DIR)
  if (free != null && free < need) {
    throw new BudgetError(`Paused: this film needs about ${gb(need)} of free disk space and this Mac has ${gb(free)}. Free some space, then press Resume.`)
  }
  const plan = await onPlan()
  patchFilm(f.id, () => ({ stage: f.characters.some(c => c.status !== 'ready') ? 'Drawing the cast' : 'Making the shots' }))
  await Promise.all(f.characters.filter(c => c.status !== 'ready').map(c => castPicture(f, c, plan, signal)))
  f = getFilm(f.id)!
  patchFilm(f.id, () => ({ stage: 'Making the shots', progress: { done: shots.filter(s => s.status === 'ready').length, total: shots.length } }))
  const first = (s: Shot, i: number) => i === 0 || shots[i - 1].scene !== s.scene
  const last = (s: Shot, i: number) => i === shots.length - 1 || shots[i + 1].scene !== s.scene
  await Promise.all(shots.map((s, i) => s.status === 'ready' ? null : makeShot(f, s.id, { plan, firstInScene: first(s, i), lastInScene: last(s, i), filmStart: i === 0, filmEnd: i === shots.length - 1 }, signal)))
  const after = getShots(f.id)
  const failed = after.filter(s => s.status !== 'ready')
  if (failed.length) {
    patchFilm(f.id, () => ({ paused: true, stage: `${failed.length} shot${failed.length === 1 ? '' : 's'} need${failed.length === 1 ? 's' : ''} you: retry, change or drop ${failed.length === 1 ? 'it' : 'them'}` }))
    return
  }
  patchFilm(f.id, () => ({ status: 'assembling', stage: 'Putting the film together' }))
}

async function castPicture(f: Film, c: Character, plan: boolean, signal: AbortSignal) {
  const refs = f.characters[0]?.id === c.id ? f.brief.references ?? [] : []
  const prompt = [
    refs.length ? 'Image 1: the real subject. Keep their face, build and features exactly.' : '',
    `Character reference sheet for a film: ${c.name}. ${c.look}`,
    'Full figure, face clearly visible, three-quarter view, natural neutral pose, even soft light, plain neutral grey background.',
    `Look: ${f.bible}`,
    'Avoid: text, letters, logos, watermarks, borders, extra people.',
  ].filter(Boolean).join('\n')
  try {
    patchFilm(f.id, x => ({ characters: x.characters.map(y => y.id === c.id ? { ...y, status: 'making' as const, error: undefined } : y) }))
    const req = stillInput({ prompt, refs, aspect: '9:16' as never, plan })
    const job = await runJob(f.id, `film:${f.id}:cast-${c.id}:ref`, req, c.refJob, id => patchFilm(f.id, x => ({ characters: x.characters.map(y => y.id === c.id ? { ...y, refJob: id } : y) })), plan ? gates.plan : gates.paid, signal)
    const url = job.outputs[0]?.url
    patchFilm(f.id, x => ({ characters: x.characters.map(y => y.id === c.id ? { ...y, status: 'ready' as const, ref: url } : y) }))
  } catch (e) {
    if (signal.aborted || e instanceof BudgetError) throw e
    if (e instanceof PlanOnlyError) throw pauseFor(e)
    // Shots still name the character in words; a missing reference only loosens the likeness.
    patchFilm(f.id, x => ({ characters: x.characters.map(y => y.id === c.id ? { ...y, status: 'failed' as const, error: (e as Error).message } : y) }))
    note(f.id, `Couldn’t draw ${c.name}: ${(e as Error).message}`)
  }
}

type Place = { plan: boolean; firstInScene: boolean; lastInScene: boolean; filmStart: boolean; filmEnd: boolean }

async function makeShot(f: Film, id: string, place: Place, signal: AbortSignal) {
  for (;;) {
    let s = getShots(f.id).find(x => x.id === id)
    if (!s || s.status === 'ready') return
    try {
      patchShot(f.id, id, () => ({ status: 'working', error: undefined }))
      s = await stepVoice(f, s, signal)
      s = await stepStill(f, s, place.plan, signal)
      s = await stepClip(f, s, signal)
      await stepRender(f, s, place, signal)
      // A shot changed while it was being made (the route set it back to pending) goes round again with the change.
      const done = patchShot(f.id, id, x => x.status === 'working' ? { status: 'ready', step: undefined, error: undefined } : undefined)
      if (done?.status !== 'ready') continue
      patchFilm(f.id, x => ({ progress: { done: Math.min(x.progress.total, x.progress.done + 1), total: x.progress.total } }))
      return
    } catch (e) {
      if (signal.aborted || e instanceof BudgetError) throw e
      if (e instanceof PlanOnlyError) throw pauseFor(e)
      // A run that failed after the shot was changed (set back to pending) was making the old version: try the new one.
      if (e instanceof ShotChanged || getShots(f.id).find(x => x.id === id)?.status !== 'working') continue
      const tries = (s.tries ?? 0) + 1
      const error = (e as Error).message
      // A 3D scene has already had its own fixes (or can't start without Blender): it stops here for the user.
      if (tries >= 3 || e instanceof Scene3dError) {
        patchShot(f.id, id, () => ({ status: 'failed', tries, error, step: undefined }))
        note(f.id, e instanceof Scene3dError ? `Shot ${s.order + 1}: ${error}` : `Shot ${s.order + 1} failed after 3 tries: ${error}`)
        return
      }
      patchShot(f.id, id, () => ({ tries, error, step: 'Trying again' }))
      await sleep(4000 * tries, signal)
    }
  }
}

const step = (f: Film, s: Shot, text: string) => patchShot(f.id, s.id, () => ({ step: text }))!

async function stepVoice(f: Film, s: Shot, signal: AbortSignal): Promise<Shot> {
  if (!s.line || f.brief.voice === 'none' || (s.voice && s.voiceSeconds)) return s
  const out = path.join(workDir(f.id), 'voices', `${s.id}.wav`)
  await fs.mkdir(path.dirname(out), { recursive: true })
  step(f, s, 'Recording the voice')
  if (f.brief.voice === 'mac') {
    await gates.voice.run(() => speakLocal(s.line, out, signal))
  } else {
    const job = await runJob(f.id, `film:${f.id}:${s.id}:voice`, voiceInput(s.line, f.brief.narrator || DEFAULT_NARRATOR), s.voiceJob, id => patchShot(f.id, s.id, () => ({ voiceJob: id })), gates.paid, signal)
    const file = await jobFile(job)
    if (!file) throw new Error('The voice run finished without a sound file.')
    await toWav(file, out, signal)
  }
  const seconds = (await probe(out)).seconds
  if (!seconds) throw new Error('The voice came back empty.')
  return patchShot(f.id, s.id, () => ({ voice: out, voiceSeconds: seconds }))!
}

/** Character ids become names, and any id-like token the writer invented ("box_carrier_2") becomes plain words. */
function plainWords(text: string, cast: Character[]) {
  let out = text
  for (const c of cast) out = out.replace(new RegExp(`\\b${c.id.replace(/[^a-z0-9-]/g, '')}\\b`, 'gi'), c.name)
  return out.replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/gi, m => m.split('_').filter(w => !/^\d+$/.test(w)).join(' '))
}

const LENS: Record<string, string> = { aerial: 'aerial view, 24mm', wide: 'wide shot, 28mm lens', medium: 'medium shot, 45mm lens', close: 'close-up, 85mm lens', detail: 'extreme close-up detail, 100mm macro' }

/**
 * A shot's picture prompt and the reference pictures it carries, built the way the GPT Image and
 * Nano Banana guides advise: each reference numbered with what to copy from it, the shot described like
 * a photographer's brief, the cast and look repeated word for word, and a consistency line.
 */
function pictureRequest(f: Film, s: Shot) {
  const cast = f.characters.filter(c => s.characters.includes(c.id))
  const refs: { url: string; label: string }[] = []
  for (const c of cast) if (c.ref) refs.push({ url: c.ref, label: `identity reference for ${c.name}: copy face, hair, skin, build and clothing only; ignore its background, lighting and pose` })
  if (f.brief.references?.length && (s.characters.length || !f.characters.length)) {
    for (const url of f.brief.references.slice(0, Math.max(1, 5 - refs.length))) refs.push({ url, label: 'reference for the film’s main subject: keep it exactly as it looks here' })
  }
  const used = refs.slice(0, 5)
  const prompt = [
    ...used.map((r, i) => `Image ${i + 1}: ${r.label}.`),
    `Shot: ${LENS[s.size] ?? 'medium shot'}, ${f.brief.aspect === '9:16' ? 'vertical 9:16' : '16:9'} frame.`,
    `Subject: ${plainWords(s.picture, f.characters)}`,
    ...cast.map(c => `${c.name}: ${c.look}`),
    `Look: ${f.bible}`,
    cast.length ? 'Consistency: keep every character’s face, hair, build and outfit exactly as described and as in their reference images. Do not redesign anyone.' : '',
    'Avoid: text, letters, numbers, captions, subtitles, signs, logos, watermarks, borders, split panels, extra people.',
  ].filter(Boolean).join('\n')
  return { prompt, refs: used.map(r => r.url) }
}

async function stepStill(f: Film, s: Shot, plan: boolean, signal: AbortSignal): Promise<Shot> {
  if (s.keyframe || motionBy(f.brief, s) === '3d') return s
  step(f, s, 'Waiting its turn')
  const { prompt, refs } = pictureRequest(f, s)
  const req = stillInput({ prompt, refs, aspect: f.brief.aspect, plan })
  const job = await runJob(f.id, `film:${f.id}:${s.id}:keyframe`, req, s.keyframeJob, id => patchShot(f.id, s.id, () => ({ keyframeJob: id })), plan ? gates.plan : gates.paid, signal, () => step(f, s, 'Drawing the picture'))
  const url = job.outputs.find(o => o.kind === 'image')?.url
  if (!url) throw new Error('The picture run finished without an image.')
  return patchShot(f.id, s.id, () => ({ keyframe: url }))!
}

const MOVE_WORDS: Record<string, string> = {
  push_in: 'slow push in', pull_out: 'slow pull back', pan_left: 'slow pan left', pan_right: 'slow pan right',
  tilt_up: 'slow tilt up', tilt_down: 'slow tilt down', drift: 'gentle handheld drift', static: 'locked-off camera',
}

async function stepClip(f: Film, s: Shot, signal: AbortSignal): Promise<Shot> {
  const by = motionBy(f.brief, s)
  if (by === '3d') return step3d(f, s, signal)
  // Under plans only a paid clip never starts (motionInput's run is refused); a plan film never gets here.
  if (by !== 'paid' || s.clip || !s.keyframe) return s
  step(f, s, 'Waiting to film')
  const seconds = s.voiceSeconds ? s.voiceSeconds + 0.6 : s.seconds
  const prompt = `${s.action || s.picture} Camera: ${MOVE_WORDS[s.move] ?? 'steady'}. Keep every person, object and the look exactly as in the first frame. Natural, physically real motion. No text.`
  // A shot planned as real motion is only ever real motion: when filming fails, the shot fails and says why
  // (the film then waits for a retry, a change or a drop) rather than quietly becoming a moving still.
  try {
    const job = await runJob(f.id, `film:${f.id}:${s.id}:clip`, motionInput({ prompt, image: s.keyframe, seconds, aspect: f.brief.aspect }), s.clipJob, id => patchShot(f.id, s.id, () => ({ clipJob: id })), gates.motion, signal, () => step(f, s, 'Filming the motion'))
    const url = job.outputs.find(o => o.kind === 'video')?.url
    if (!url) throw new Error('The motion run finished without a video.')
    return patchShot(f.id, s.id, () => ({ clip: url }))!
  } catch (e) {
    if (signal.aborted || e instanceof BudgetError || e instanceof PlanOnlyError) throw e
    throw new Error(`The motion couldn’t be filmed: ${(e as Error).message}`, { cause: e })
  }
}

// ---------- 3D scenes (plan films) ----------

/** The shot was edited while its 3D scene was being made: the old take is dropped and the shot goes round again. */
class ShotChanged extends Error {}

const figureRuns = ((globalThis as unknown as { __filmFigures?: Map<string, { p: Promise<void>; signal: AbortSignal }> }).__filmFigures ??= new Map())

/** The film's characters as 3D figures, made once (one plan run for the whole cast) and kept on the film. */
async function ensureFigures(film: string, ids: string[], signal: AbortSignal) {
  const missing = () => getFilm(film)!.characters.filter(c => ids.includes(c.id) && !c.figure)
  if (!missing().length) return
  // A run started for a make that has since been stopped isn't waited on: a new one starts with this make's signal.
  let run = figureRuns.get(film)
  if (!run || run.signal.aborted) {
    const p: Promise<void> = (async () => {
      const f = getFilm(film)!
      const figures = await gates.write.run(() => writeFigures(f, f.characters.filter(c => !c.figure), signal))
      patchFilm(film, x => ({ characters: x.characters.map(c => figures[c.id] ? { ...c, figure: figures[c.id] } : c) }))
      const n = Object.keys(figures).length
      if (n) note(film, `Designed the cast in 3D: ${n} figure${n === 1 ? '' : 's'}.`)
    })().finally(() => { if (figureRuns.get(film)?.p === p) figureRuns.delete(film) })
    run = { p, signal }
    figureRuns.set(film, run)
  }
  await run.p
  // Missing from the plan's answer: worth another try, like any plan run that came back incomplete.
  const still = missing()
  if (still.length) throw new Error(`Your ChatGPT plan didn’t design ${still.map(c => c.name).join(' and ')} in 3D.`)
}

/** The scene script of the nearest earlier 3D shot in the same scene, so its set carries on into this one. */
async function neighbourScene(f: Film, s: Shot): Promise<string | undefined> {
  const before = getShots(f.id).filter(x => x.scene === s.scene && x.order < s.order && x.video && x.clip).sort((a, b) => b.order - a.order)
  for (const x of before) {
    const dir = path.join(workDir(f.id), 'scenes', x.id)
    // The scene that made that shot's clip: its file is named by the key in the clip's name.
    const key = x.clip?.match(/-([0-9a-f]{12})\.mp4$/)?.[1]
    const script = key ? await fs.readFile(path.join(dir, `${key}.py`), 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return undefined; throw e }) : undefined
    if (script) return script
  }
  return undefined
}

/** A plan film's moving shot: a 3D scene Codex writes and this computer renders. Its poster frame is its picture. */
async function step3d(f: Film, s: Shot, signal: AbortSignal): Promise<Shot> {
  if (s.clip) {
    // A made scene whose file has gone (cleared up, or a library move) is made again rather than failing every retry.
    if (await localOf(s.clip).then(() => true, () => false)) return s
    s = patchShot(f.id, s.id, () => ({ clip: undefined, keyframe: undefined, keyframeJob: undefined })) ?? s
  }
  const blender = await sceneBlender()
  if ('why' in blender) throw new Scene3dError(`${blender.why} Then retry the shot.`)
  // Long enough for the narration and its pauses (the render trims it to the exact length), so it never ends on a
  // frozen frame; a line too long for one scene says so rather than holding the last frame.
  const frames = framesFor({ voiceSeconds: s.voiceSeconds, planned: s.seconds, lead: 0.45, tail: 0.9 })
  if (frames > MAX_SCENE_SECONDS * FPS) throw new Scene3dError(`This shot runs ${Math.round(frames / FPS)} seconds, and a 3D scene can be at most ${MAX_SCENE_SECONDS}. Split the narration across two shots, or shorten it.`)
  step(f, s, 'Waiting for the 3D stage')
  await ensureFigures(f.id, s.characters, signal)
  const { W, H } = filmSize(f.brief.aspect)
  const made = await gates.scene.run(async () => {
    // Read once it's this shot's turn, so the shot before it in the scene has had the chance to finish its set.
    const film = getFilm(f.id)
    if (!film) throw new Error('The film was deleted.')
    const neighbour = await neighbourScene(film, s)
    return makeScene3d({
      film, shot: s, frames, size: [W, H], dir: path.join(workDir(f.id), 'scenes', s.id), neighbour, signal,
      blender: fn => gates.blender.run(fn), onStep: text => step(f, s, text),
    })
  })
  // Kept only when the shot is still the one this scene was made for. The poster replaces any drawn picture, so
  // turning motion off later draws a fresh one rather than keeping a frame of this scene.
  const same = (x: Shot) => x.status === 'working' && x.video && (x.take ?? 0) === (s.take ?? 0) && x.picture === s.picture && (x.action ?? '') === (s.action ?? '') && x.move === s.move && x.size === s.size && x.voiceSeconds === s.voiceSeconds
  const next = patchShot(f.id, s.id, x => same(x) ? { clip: made.clip, keyframe: made.poster, keyframeJob: undefined } : undefined)
  if (!next || next.clip !== made.clip) throw new ShotChanged('The shot changed while its 3D scene was being made.')
  return next
}

async function localOf(url: string): Promise<string> {
  if (!url.startsWith('/api/media/')) throw new Error('A shot’s file isn’t in the library.')
  const file = await mediaFile(url.slice('/api/media/'.length).split('/').map(decodeURIComponent))
  if (!file) throw new Error('A shot’s file is missing from the library. Retry the shot to make it again.')
  return file
}

async function stepRender(f: Film, s: Shot, p: Place, signal: AbortSignal) {
  const dir = path.join(workDir(f.id), 'pieces')
  await fs.mkdir(dir, { recursive: true })
  const lead = s.voiceSeconds ? (p.firstInScene ? 0.45 : 0.15) : 0
  const tail = s.voiceSeconds ? (p.lastInScene ? 0.9 : 0.35) : 0
  const frames = framesFor({ voiceSeconds: s.voiceSeconds, planned: s.seconds, lead, tail })
  const picture = path.join(dir, `${s.id}.mp4`), sound = path.join(dir, `${s.id}.wav`)
  step(f, s, 'Rendering')
  await gates.render.run(async () => {
    if (s.video && !s.clip) throw new Error('The shot’s motion is missing. Retry the shot to film it again.')
    const clip = s.video && s.clip ? await localOf(s.clip) : undefined
    const still = !clip && s.keyframe ? await localOf(s.keyframe) : undefined
    await renderPicture({
      frames, size: filmSize(f.brief.aspect), clip, still, move: s.move, settle: p.firstInScene || p.lastInScene,
      fadeIn: p.filmStart ? 1 : p.firstInScene ? 0.4 : 0,
      fadeOut: p.filmEnd ? 1.6 : p.lastInScene ? 0.4 : 0,
    }, picture, signal)
    await renderSound({ frames, voice: s.voice, lead }, sound, signal)
  })
  patchShot(f.id, s.id, () => ({ segment: picture, sound, frames }))
}

// ---------- Paid and plan runs ----------

/**
 * A run sent just before a restart, whose id wasn't saved yet, is picked up rather than sent twice. Only one still in
 * flight for the same words counts: a finished one is a past take, and a redo must not get it back.
 */
export function inFlightRun(jobs: Pick<Job, 'id' | 'batchId' | 'status' | 'trashedAt' | 'input'>[], key: string, input: Record<string, unknown>) {
  const words = (i: Record<string, unknown>) => String(i.prompt ?? i.text ?? '')
  return jobs.find(j => j.batchId === key && (j.status === 'queued' || j.status === 'running') && !j.trashedAt && words(j.input) === words(input))
}

/**
 * Runs one library job for the film, or picks up the one already sent for this step. Money is
 * reserved against the budget before anything is sent, and given back if the run fails.
 */
async function runJob(film: string, key: string, req: { endpoint: string; input: Record<string, unknown> }, existing: string | undefined, save: (id: string | undefined) => unknown, gate: Gate, signal: AbortSignal, onStart?: () => void): Promise<Job> {
  let id = existing
  if (id) {
    const j = await getJob(id)
    if (!j || j.status === 'failed' || j.status === 'canceled') id = undefined
  }
  if (!id) id = inFlightRun(await listJobs(), key, req.input)?.id
  let reserved = 0
  return gate.run(async () => {
    onStart?.()
    if (!id) {
      if (signal.aborted) throw new Error('Canceled.')
      const input = Object.fromEntries(Object.entries(req.input).filter(([, v]) => v !== undefined))
      const cost = await priceOf(req.endpoint, input)
      if (cost > 0) { reserve(film, cost); reserved = cost }
      try {
        const job = await startGeneration({ endpoint: req.endpoint, modelTitle: '', mode: await modeFor(req.endpoint), input, estCost: cost || undefined, batchId: key, source: 'film' })
        id = job.id
      } catch (e) {
        if (reserved) refund(film, reserved)
        throw e
      }
      save(id)
      if (cost > 0) note(film, `Sent ${key.split(':').slice(2).join(' ')} (${money(cost)})`, cost)
    }
    const done = await waitJob(id, signal)
    if (done.status !== 'done') {
      if (reserved) refund(film, reserved)
      save(undefined)
      throw new Error(done.error || 'The run didn’t finish.')
    }
    return done
  })
}

function reserve(film: string, cost: number) {
  let over: Film | null = null
  patchFilm(film, f => {
    if (f.spent + cost > f.brief.budget + 1e-6) { over = f; return }
    return { spent: round(f.spent + cost) }
  })
  if (over) {
    const f = over as Film
    throw new BudgetError(`Paused at your ${money(f.brief.budget)} budget (${money(f.spent)} used). Raise the budget to finish the film.`)
  }
}

function refund(film: string, cost: number) {
  patchFilm(film, f => ({ spent: round(Math.max(0, f.spent - cost)) }))
}

// ---------- Finishing ----------

async function finish(f: Film, signal: AbortSignal) {
  const shots = getShots(f.id)
  const missing = shots.filter(s => s.status !== 'ready' || !s.segment || !s.sound || !s.frames)
  if (missing.length) {
    // Something was changed after it was made: go back and make it.
    patchFilm(f.id, () => ({ status: 'making' }))
    return
  }
  for (const s of shots) {
    const ok = await Promise.all([fs.stat(s.segment!), fs.stat(s.sound!)]).then(() => true, () => false)
    if (!ok) {
      patchShot(f.id, s.id, () => ({ status: 'pending', segment: undefined, sound: undefined, frames: undefined }))
      patchFilm(f.id, () => ({ status: 'making' }))
      return
    }
  }
  const total = shots.reduce((n, s) => n + s.frames!, 0) / FPS
  const out = outDir(f.id)
  await fs.mkdir(out, { recursive: true })

  // Music: the user's file, or one made for the film.
  let music: string | undefined
  if (f.brief.music) music = await localOf(f.brief.music)
  else if (f.brief.makeMusic) {
    if (!f.musicFile) {
      patchFilm(f.id, () => ({ stage: 'Composing the music' }))
      const mood = `Instrumental film score for “${f.title}”. ${f.brief.style === 'ambient' ? 'Slow, calm, spacious ambient' : f.brief.style === 'cinematic' ? 'Cinematic, emotive, building' : 'Understated documentary underscore that leaves room for a narrator'}. Mood and setting: ${f.bible.slice(0, 300)}. No vocals.`
      const job = await runJob(f.id, `film:${f.id}:film:music`, musicInput(mood, total), f.musicJob, id => patchFilm(f.id, () => ({ musicJob: id })), gates.paid, signal)
      const url = job.outputs.find(o => o.kind === 'audio')?.url
      if (!url) throw new Error('The music run finished without audio.')
      patchFilm(f.id, () => ({ musicFile: url }))
      f = getFilm(f.id)!
    }
    music = await localOf(f.musicFile!)
  }
  const work = path.join(workDir(f.id), 'work')
  await fs.mkdir(work, { recursive: true })
  if (music) music = await loopMusic(music, total, path.join(work, 'music.wav'), signal)

  // Subtitles from where each line is actually spoken.
  const narrated = f.brief.voice !== 'none' && shots.some(s => s.voice)
  let subtitles: string | undefined
  if (narrated) {
    let t = 0
    const lines: { start: number; seconds: number; text: string }[] = []
    shots.forEach((s, i) => {
      const firstInScene = i === 0 || shots[i - 1].scene !== s.scene
      if (s.voiceSeconds && s.line) lines.push({ start: t + (firstInScene ? 0.45 : 0.15), seconds: s.voiceSeconds, text: s.line })
      t += s.frames! / FPS
    })
    subtitles = path.join(out, 'film.srt')
    await fs.writeFile(subtitles, srt(cues(lines)))
  }

  const file = path.join(out, 'film.mp4')
  const seconds = await assemble({
    pictures: shots.map(s => s.segment!), sounds: shots.map(s => s.sound!), dir: work, out: file,
    mix: { music, narrated }, subtitles, title: f.title, signal,
    onStep: stage => patchFilm(f.id, () => ({ stage })),
  })
  patchFilm(f.id, () => ({ stage: 'Checking the film' }))
  const checks = await inspect(file, { expected: total, narrated, signal })
  const info = await probe(file)
  const url = `/api/media/film-${f.id}/film.mp4`
  const job: Job = {
    id: `film-${f.id}`, batchId: `film:${f.id}`, endpoint: 'take-one/long-video', modelTitle: 'Long video', mode: 'video',
    prompt: f.title, input: { idea: f.brief.idea, minutes: f.brief.minutes, style: f.brief.style }, status: 'done', source: 'film',
    createdAt: f.createdAt, finishedAt: Date.now(), estCost: f.spent,
    outputs: [{ kind: 'video', url, contentType: 'video/mp4', width: info.width, height: info.height, fileName: `${slugify(f.title)}.mp4` }],
  }
  await saveJob(job)
  patchFilm(f.id, () => ({
    status: 'done', stage: 'Done', output: url, outputJob: job.id, seconds, checks, error: undefined,
    subtitles: subtitles ? `/api/media/film-${f.id}/film.srt` : undefined,
  }))
  note(f.id, `Finished: ${fmt(seconds)}, ${checks.filter(c => c.ok).length} of ${checks.length} checks passed.`)
  // The pieces are only needed to rebuild the film; the shots' pictures and clips stay in the library.
  await fs.rm(work, { recursive: true, force: true })
}

// ---------- Creating ----------

export function newFilm(brief: Brief): Film {
  const now = Date.now()
  return {
    id: newId('f'), title: brief.idea.trim().slice(0, 80) || 'Untitled film', brief, status: 'planning', paused: false,
    stage: 'Starting', bible: '', characters: [], scenes: [], spent: 0, progress: { done: 0, total: 0 }, createdAt: now, updatedAt: now,
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000
const money = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'film'
