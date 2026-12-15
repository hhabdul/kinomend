import 'server-only'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { ACTIONS, blenderDraws, drawnBy, isWorking, type ActionBrief, type ActionShot, type Candidate, type DrawingRecord } from '@/lib/motion'
import type { Job } from '@/lib/types'
import { jobFile, sleep } from '../films/ff'
import { DATA_DIR, getJob, MEDIA_DIR, mediaFile, newId, saveJob } from '../store'
import { findBlender } from './blender'
import { LOCAL_REF } from './api'
import { composite } from './composite'
import { deleteShot, getShot, listShots, patchShot, saveShot } from './db'
import { backgroundPrompt, bestOverall, bestPassing, closestInSize, drawingPrompt, opaqueEdges, planImage, PlanLimitError, PlanUnavailableError, propPrompt, scoreRun, sheetPrompt } from './draw'
import { celSquares, cropGuides, frameName, groundReady, layoutFromGuides, renderGuides, GROUND_FAILED, GROUND_FILES, type Crop, type Layout, type SetRender } from './guides'
import { lightWords, plateLight } from './light.mjs'
import { DEFAULT_LOOK, lookFromWords } from './look'
import { clearPictureLimit } from '../codex/pictureLimit'
import { feetFor, loadPreset, type DrawingPlan, type Preset } from './presets'
import { anchorRefs, buildGrid, closestRedraw, cutCell, findCells, gridPlan, readGrid, redrawPrompt, shapeMatch, type GridItem } from './redraw'
import { gate, register } from './register'

/**
 * The action-shot engine. It runs inside the studio's server and survives restarts: every picture run is a library
 * job tagged "motion:<shot>:<step>", saved on the shot the moment it is sent, so after a restart it is waited on,
 * never sent twice. Every picture is made on the ChatGPT plan ($0 per run, checked before each one).
 *
 *   assets      -> model sheet, background and prop (or the user's own pictures, or an earlier shot's)
 *   guides      -> Blender renders the pose guides (only with pose guides on)
 *
 * A shot Blender draws (brief.drawnBy 'blender') takes a shorter road: assets paints only the background and reads the
 * character's look from the words; guides then draws every frame and the prop in Blender; then compositing. One
 * picture at most, none when the background is reused. A shot the plan redraws (brief.drawnBy 'redraw') goes the same
 * way through guides (Blender poses and draws every frame), then the drawings step sends Blender's frames to the plan
 * on 3x2 grids (the first six frames, then one finished drawing to match and five frames a picture) and cuts the
 * redrawn ones out again: 4 pictures for 17 frames, plus the background.
 *   heroes      -> the key drawings, the guard first (every other drawing copies their look)
 *   drawings    -> the rest, each scored against its guide and redrawn up to twice when it misses
 *   compositing -> camera, effects, light and sound in a separate process; the video goes to the library
 */

type Run = { ctl: AbortController; done: Promise<void> }
type State = { running: Map<string, Run>; started?: boolean }
const g = globalThis as unknown as { __motionRuns?: State; __motionGates?: Record<string, Gate>; __motion?: { running: Map<string, AbortController> } }
const state: State = (g.__motionRuns ??= { running: new Map() })
// Runs started by the first version of this engine (kept under `__motion`, still alive after a hot reload) are ended
// here; the shots they were working on are picked up again by `kick`.
if (g.__motion) { for (const c of g.__motion.running.values()) c.abort(); delete g.__motion }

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
// Shared by every shot: the plan draws two pictures at a time; Blender and the renderer use the whole Mac.
const gates = (g.__motionGates ??= { plan: new Gate(2), blender: new Gate(1), render: new Gate(1) })

const ROUNDS_GUIDED = 3 // the first drawing and at most two redraws
const LIMIT_WAIT = 20 * 60_000
const MAX_LIMIT_WAITS = 72 // a day of 20-minute waits with no picture made, then the shot stops and says so

export const isShotId = (id: string) => /^a[a-z0-9]{6,40}$/.test(id)
function shotId(id: string) {
  if (!isShotId(id)) throw new Error('That isn’t an action shot id.')
  return id
}
/** Full-size guides, render scratch files and the video before it is finished (private). */
const workDir = (id: string) => path.join(DATA_DIR, 'motion', shotId(id))
/** What the picture runs and the library read: the guide crops and the finished video. */
const mediaDir = (id: string) => path.join(MEDIA_DIR, `motion-${shotId(id)}`)
const mediaUrl = (id: string, ...parts: string[]) => `/api/media/motion-${shotId(id)}/${parts.join('/')}`
const canceled = () => new Error('Canceled.')

// ---------- Control ----------

export function newShot(brief: ActionBrief, title: string): ActionShot {
  const now = Date.now()
  const shot: ActionShot = {
    id: newId('a'), title, brief, status: 'working', stage: 'assets', note: 'Starting', createdAt: now, updatedAt: now,
    assets: { sheet: brief.sheet, background: brief.background }, assetJobs: {}, drawings: {}, usage: { runs: 0, pictures: 0, firstTry: 0, ms: 0 },
  }
  saveShot(shot)
  kick(shot.id)
  return shot
}

/** How many action shots are being worked on right now. */
export const shotsRunning = () => state.running.size

/**
 * Starts (or resumes) work on a shot if it needs any. Safe to call any number of times. A run that was just stopped
 * may still be finishing its last step (a drawing being scored), so a new run starts only once it has settled:
 * two runs never work on one shot at once.
 */
export function kick(id: string) {
  const cur = state.running.get(id)
  if (cur && !cur.ctl.signal.aborted) return
  const s = getShot(id)
  if (!s || !isWorking(s)) return
  const ctl = new AbortController()
  const done = (cur?.done ?? Promise.resolve())
    .then(() => run(id, ctl.signal))
    .catch(e => console.error(`[motion] ${id}: the run stopped unexpectedly:`, e))
    .finally(() => { if (state.running.get(id)?.ctl === ctl) state.running.delete(id) })
  state.running.set(id, { ctl, done })
}

export function stop(id: string) {
  state.running.get(id)?.ctl.abort()
  return patchShot(id, s => isWorking(s) ? { status: 'stopped', note: 'Stopped', waitingUntil: undefined } : undefined)
}

/** Carries on from the last saved step (after a stop or a problem), or now instead of after a plan-limit wait. */
export function retry(id: string) {
  let wasWaiting = false
  const s = patchShot(id, x => {
    if (x.status === 'done') return undefined
    wasWaiting = !!x.waitingUntil
    // Colours Blender filled in because the words couldn't be read are read again (and the frames drawn again).
    const reread = x.lookNote && drawnBy(x.brief) === 'blender' ? { look: undefined, lookNote: undefined, stage: 'assets' as const } : {}
    return { status: 'working', error: undefined, note: 'Carrying on', waitingUntil: undefined, limitWaits: 0, ...reread }
  })
  if (!s) return s
  // The user asked to try now: let one picture run go out even though the plan said no. If it is still used up,
  // the refusal sets the pause again with the plan's own reset time.
  if (wasWaiting) clearPictureLimit()
  // A run asleep in a limit wait would otherwise sleep on: wake it by ending it, and start again after it.
  if (wasWaiting) state.running.get(id)?.ctl.abort()
  kick(id)
  return s
}

export async function removeShot(id: string) {
  const r = state.running.get(id)
  stop(id)
  deleteShot(id)
  // Let a stopped run settle first, or its last step could write files back after they are deleted.
  await r?.done
  // The finished video stays in the library; the guides and work files go.
  await fs.rm(workDir(id), { recursive: true, force: true })
  await fs.rm(path.join(mediaDir(id), 'sq'), { recursive: true, force: true })
  await fs.rm(path.join(mediaDir(id), 'cel'), { recursive: true, force: true })
  await fs.rm(path.join(mediaDir(id), 'drawn'), { recursive: true, force: true })
  await fs.rm(path.join(mediaDir(id), 'grid'), { recursive: true, force: true })
  await fs.rm(path.join(mediaDir(id), 'prop.png'), { force: true })
}

/** Picks up every unfinished shot after the studio starts. */
export function resumeAll() {
  if (state.started) return
  try {
    for (const s of listShots()) if (isWorking(s)) kick(s.id)
    state.started = true
  } catch (e) {
    console.error('[motion] couldn’t resume action shots (tries again on the next visit):', e)
  }
}

/** Plain words for what is happening, only while the shot is being made (never over "Stopped"). */
const note = (id: string, text: string, patch: Partial<ActionShot> = {}) => patchShot(id, x => isWorking(x) ? { note: text, ...patch } : undefined)

async function run(id: string, signal: AbortSignal) {
  while (!signal.aborted) {
    // Each step gets its own signal, so when one drawing fails the others running beside it stop too (and are
    // picked up from their saved runs on the next pass) instead of carrying on unwatched.
    const ctl = new AbortController()
    const stopStep = () => ctl.abort()
    signal.addEventListener('abort', stopStep, { once: true })
    try {
      const s = getShot(id)
      if (!s || !isWorking(s)) return
      // In hour-long naps: a timer longer than about 24 days fires at once in Node.
      if (s.waitingUntil && s.waitingUntil > Date.now()) { await sleep(Math.min(s.waitingUntil - Date.now(), 3600_000), ctl.signal); continue }
      await step(s, ctl.signal)
    } catch (e) {
      ctl.abort()
      if (signal.aborted) return
      const err = e as Error
      if (err instanceof PlanLimitError) {
        // The plan's picture limit resets on its own; wait and carry on rather than fail the shot.
        // A run that hung is waited out the same way: it is what the plan does at its limit some of the time.
        console.warn(`[motion] ${id}: ${err.stalled ? 'the plan stopped answering' : 'the plan\'s picture limit is used up'}: ${err.message}`)
        const s = patchShot(id, x => {
          const waits = (x.limitWaits ?? 0) + 1
          if (waits > MAX_LIMIT_WAITS) return { status: 'failed', error: err.stalled ? 'Your ChatGPT plan stopped drawing pictures for a day. Press Try again later.' : 'Your ChatGPT plan’s picture limit stayed used up for a day. Press Try again once it resets.', note: 'Stopped by a problem', waitingUntil: undefined, limitReason: err.message }
          // A known reset time: wait until just after it. Otherwise check back every 20 minutes. Every wait counts,
          // so a limit that never lifts still ends the shot with a plain message instead of waiting for ever.
          const until = err.retryAt ? Math.max(err.retryAt + 60_000, Date.now() + 60_000) : Date.now() + LIMIT_WAIT
          return { note: err.stalled ? 'Your ChatGPT plan isn’t drawing pictures right now.' : 'Your ChatGPT plan’s picture limit is used up for now.', waitingUntil: until, limitWaits: waits, limitReason: err.message }
        })
        if (s?.status === 'failed') return
        continue
      }
      console.error(`[motion] ${id}:`, err)
      patchShot(id, () => ({ status: 'failed', error: err.message, note: 'Stopped by a problem', waitingUntil: undefined }))
      return
    } finally {
      signal.removeEventListener('abort', stopStep)
    }
  }
}

async function step(s: ActionShot, signal: AbortSignal) {
  if (s.waitingUntil) note(s.id, 'Carrying on', { waitingUntil: undefined })
  const preset = await loadPreset(s.brief.action)
  if (s.stage === 'assets') return assets(s, preset, signal)
  if (s.stage === 'guides') return guides(s, preset, signal)
  // Blender draws a cel shot's frames in the guides step; a missing drawing means drawing them again there.
  if ((s.stage === 'heroes' || s.stage === 'drawings') && drawnBy(s.brief) === 'blender') { patchShot(s.id, () => ({ stage: 'guides' })); return }
  if ((s.stage === 'heroes' || s.stage === 'drawings') && drawnBy(s.brief) === 'redraw') return redrawFrames(s, preset, signal)
  if (s.stage === 'heroes' || s.stage === 'drawings') return drawings(s, preset, signal)
  if (s.stage === 'compositing') return finish(s, preset, signal)
  patchShot(s.id, () => ({ status: 'done' }))
}

/**
 * Runs tasks side by side. The first failure stops the others, and this waits until every one has settled before
 * it throws that failure, so nothing keeps writing to the shot after its run has ended.
 */
async function allOrAbort<T>(signal: AbortSignal, tasks: ((signal: AbortSignal) => Promise<T>)[]): Promise<T[]> {
  const ctl = new AbortController()
  const up = () => ctl.abort()
  signal.addEventListener('abort', up, { once: true })
  let first: unknown = null
  try {
    const settled = await Promise.allSettled(tasks.map(t => t(ctl.signal).catch(e => { first ??= e; ctl.abort(); throw e })))
    if (first) throw first
    return settled.flatMap(r => r.status === 'fulfilled' ? [r.value] : [])
  } finally {
    signal.removeEventListener('abort', up)
  }
}

/** A picture was made: the plan is working again, so earlier limit waits no longer count. */
const ranOne = (x: ActionShot, pictures: number, firstTry = false): Partial<ActionShot> => ({
  usage: { ...x.usage, runs: x.usage.runs + 1, pictures: (x.usage.pictures ?? 0) + pictures, firstTry: x.usage.firstTry + (firstTry ? 1 : 0) }, limitWaits: 0, limitReason: undefined,
})

// ---------- Assets ----------

const ASSET_NAME = { sheet: 'character sheet', background: 'background', prop: 'prop' } as const
type AssetKind = keyof typeof ASSET_NAME

/**
 * The same picture an earlier shot already made: same words for the character (sheet), the setting (background), or
 * the action in that setting (prop). Reusing it costs no picture, and the character looks the same across shots.
 */
async function reusable(s: ActionShot, kind: AssetKind): Promise<string | null> {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const match = (o: ActionShot) => kind === 'sheet' ? !!s.brief.character && same(o.brief.character, s.brief.character)
    : kind === 'background' ? !!s.brief.setting && same(o.brief.setting, s.brief.setting)
    // A prop is lit and coloured for the background it was drawn against, so only that same background will do.
    : o.brief.action === s.brief.action && !!s.assets.background && o.assets.background === s.assets.background && drawnBy(o.brief) === drawnBy(s.brief)
  for (const o of listShots().sort((a, b) => b.updatedAt - a.updatedAt)) {
    const url = o.assets[kind]
    // Only pictures that shot made itself (not one the user picked for it), and only while they are in the library.
    if (o.id === s.id || !url || !o.assetJobs[kind] || !match(o)) continue
    if (await mediaPath(url)) return url
  }
  return null
}

async function assets(s: ActionShot, preset: Preset, signal: AbortSignal) {
  if (blenderDraws(drawnBy(s.brief))) return celAssets(s, signal)
  note(s.id, 'Drawing the character, the setting and the prop')
  const one = async (kind: AssetKind, prompt: string, input: Record<string, unknown>, sig: AbortSignal) => {
    if (sig.aborted) throw canceled()
    const cur = getShot(s.id)!
    if (cur.assets[kind]) return cur.assets[kind]!
    const again = cur.assetJobs[kind] ? null : await reusable(cur, kind)
    if (again) {
      patchShot(s.id, x => ({ assets: { ...x.assets, [kind]: again }, reused: [...new Set([...(x.reused ?? []), kind])] }))
      return again
    }
    const job = await gates.plan.run(() => planImage(`motion:${s.id}:${kind}`, prompt, input, cur.assetJobs[kind],
      jid => patchShot(s.id, x => ({ assetJobs: { ...x.assetJobs, [kind]: jid } })), sig))
    const url = job.outputs[0]?.url
    if (!url) throw new Error(`The ${ASSET_NAME[kind]} came back empty. Press Try again to draw it again.`)
    patchShot(s.id, x => ({ assets: { ...x.assets, [kind]: url }, ...ranOne(x, job.outputs.length) }))
    return url
  }
  const [, background] = await allOrAbort(signal, [
    sig => one('sheet', sheetPrompt(s.brief.character), { aspect_ratio: '16:9', num_images: 1 }, sig),
    sig => one('background', backgroundPrompt(s.brief.setting), { aspect_ratio: '9:16', num_images: 1 }, sig),
  ])
  await one('prop', propPrompt(preset.sheet.prop.prompt), { aspect_ratio: '9:16', num_images: 1, transparent_background: true, input_references: [background] }, signal)
  const needGuides = s.brief.poseGuides === 'blender' && !(await guidesReady(s.id))
  patchShot(s.id, () => ({ stage: needGuides ? 'guides' : 'heroes' }))
}

/** A Blender-drawn shot: the character's look from the words, and the background (painted, picked or reused). */
async function celAssets(s: ActionShot, signal: AbortSignal) {
  if (!getShot(s.id)!.look) {
    note(s.id, 'Reading the character’s colours')
    try {
      const look = await lookFromWords(s.brief.character, signal)
      patchShot(s.id, () => ({ look }))
    } catch (e) {
      if (signal.aborted) throw canceled()
      // The look is a few colours: a shot shouldn't stop over it. It is kept on the shot (and shown when it is done),
      // and Try again reads the words again.
      const why = (e as Error).message
      console.warn(`[motion] ${s.id}: couldn't read the character's colours:`, why)
      patchShot(s.id, () => ({ look: DEFAULT_LOOK, lookNote: `ChatGPT couldn’t read the character’s colours (${why.slice(0, 140)}), so Blender used its own.`, note: 'Couldn’t read the character’s colours, so Blender used its own' }))
    }
  }
  const cur = getShot(s.id)!
  if (!cur.assets.background) {
    const again = cur.assetJobs.background ? null : await reusable(cur, 'background')
    if (again) patchShot(s.id, x => ({ assets: { ...x.assets, background: again }, reused: [...new Set([...(x.reused ?? []), 'background' as const])] }))
    else {
      note(s.id, 'Painting the background')
      const job = await gates.plan.run(() => planImage(`motion:${s.id}:background`, backgroundPrompt(s.brief.setting), { aspect_ratio: '9:16', num_images: 1 }, cur.assetJobs.background,
        jid => patchShot(s.id, x => ({ assetJobs: { ...x.assetJobs, background: jid } })), signal))
      const url = job.outputs[0]?.url
      if (!url) throw new Error('The background came back empty. Press Try again to paint it again.')
      patchShot(s.id, x => ({ assets: { ...x.assets, background: url }, ...ranOne(x, job.outputs.length) }))
    }
  }
  patchShot(s.id, () => ({ stage: 'guides' }))
}

/**
 * Self-heal: every picture the shot is built on must still be in the library. A generated one that was deleted is
 * drawn again (back to the assets step); one the user picked can't be, so the shot says which to replace.
 * Returns true when the shot went back a step.
 */
async function assetsGone(s: ActionShot): Promise<boolean> {
  const gone: AssetKind[] = []
  for (const kind of ['sheet', 'background', 'prop'] as const) {
    const url = s.assets[kind]
    if (url && !(await mediaPath(url))) gone.push(kind)
  }
  if (!gone.length) return false
  if (blenderDraws(drawnBy(s.brief))) {
    // Blender draws the prop again with the frames; a painted background is painted again; a picked one can't be.
    if (gone.includes('background') && !s.assetJobs.background && !s.reused?.includes('background')) throw new Error('The background you picked was deleted from the library. Make the shot again with another one.')
    patchShot(s.id, x => {
      const assets = { ...x.assets }, assetJobs = { ...x.assetJobs }
      for (const k of gone) { delete assets[k]; delete assetJobs[k] }
      return { assets, assetJobs, stage: gone.includes('background') ? 'assets' : 'guides', reused: x.reused?.filter(k => !gone.includes(k)) }
    })
    return true
  }
  const picked = gone.find(k => !s.assetJobs[k] && !s.reused?.includes(k) && k !== 'prop')
  if (picked) throw new Error(`The ${ASSET_NAME[picked]} you picked was deleted from the library. Make the shot again with another one.`)
  patchShot(s.id, x => {
    const assets = { ...x.assets }, assetJobs = { ...x.assetJobs }
    for (const k of gone) { delete assets[k]; delete assetJobs[k] }
    return { assets, assetJobs, stage: 'assets', reused: x.reused?.filter(k => !gone.includes(k)) }
  })
  return true
}

// ---------- Guides ----------

type Placement = { layout: Layout; crop: Crop | null }

const layoutFile = (id: string) => path.join(workDir(id), 'layout.json')
const exists = (p: string) => fs.access(p).then(() => true, () => false)
const guidesReady = async (id: string) => (await exists(layoutFile(id))) && (await exists(path.join(mediaDir(id), 'sq', frameName(0))))
/** Blender's drawings of a cel shot: one per drawn frame, plus the prop. */
const celsReady = async (id: string, preset: Preset) => (await guidesReady(id)) && (await exists(path.join(mediaDir(id), 'prop.png')))
  && (await Promise.all(preset.sheet.drawings.map(d => exists(path.join(mediaDir(id), 'cel', frameName(d.frame)))))).every(Boolean)

async function placement(s: ActionShot, preset: Preset): Promise<Placement | null> {
  if (s.brief.poseGuides !== 'blender') return { layout: preset.layout, crop: null }
  if (!(blenderDraws(drawnBy(s.brief)) ? await celsReady(s.id, preset) : await guidesReady(s.id))) {
    // The guides were deleted (or never finished): make them again, then carry on from here.
    patchShot(s.id, () => ({ stage: 'guides' }))
    return null
  }
  const saved = JSON.parse(await fs.readFile(layoutFile(s.id), 'utf8')) as Layout
  return { layout: saved, crop: saved.crop }
}

async function guides(s: ActionShot, preset: Preset, signal: AbortSignal) {
  const blender = await findBlender()
  const cel = blenderDraws(drawnBy(s.brief))
  if (!blender) throw new Error(cel ? 'Blender isn’t on this Mac any more. Install Blender and press Try again, or make the shot again drawn by ChatGPT.' : 'Blender isn’t on this Mac any more. Install Blender, or make the shot again with pose guides off.')
  const look = getShot(s.id)!.look
  // The colours come from the words in the assets step; never draw the character with made-up ones.
  if (cel && !look) { patchShot(s.id, () => ({ stage: 'assets' })); return }
  note(s.id, 'Posing the 3D mannequin in Blender', { blender: blender.version })
  // Render into a fresh folder, then swap it in: a Blender left running by a restart can't write over this run's guides.
  await sweepRenders(s.id)
  const tmp = path.join(workDir(s.id), `guides-${Date.now()}`)
  const dir = path.join(workDir(s.id), 'guides')
  if (cel) note(s.id, drawnBy(s.brief) === 'redraw' ? 'Blender is posing every frame' : 'Blender is drawing every frame', { blender: blender.version })
  const frames = preset.sheet.drawings.map(d => d.frame)
  const set = await setFor(s, preset)
  const { setFailed } = await gates.blender.run(() => renderGuides(blender.path, preset.action, tmp, signal, { cel: cel && look ? { frames, look, prop: true } : undefined, set }))
  if (signal.aborted) throw canceled()
  await fs.rm(dir, { recursive: true, force: true })
  await fs.rename(tmp, dir)
  if (setFailed) await simpleShadows(s.id, dir, set.plate, setFailed)
  const crop = await cropGuides(dir, path.join(mediaDir(s.id), 'sq'))
  const layout = await layoutFromGuides(dir, preset.hipsZ0, crop)
  if (cel) {
    // Blender's drawings are final: cut them to the crop, keep the prop, and file one drawing per frame.
    await fs.rm(path.join(mediaDir(s.id), 'cel'), { recursive: true, force: true })
    await celSquares(dir, crop, path.join(mediaDir(s.id), 'cel'))
    await fs.copyFile(path.join(dir, 'prop.png'), path.join(mediaDir(s.id), 'prop.png'))
    await fs.writeFile(layoutFile(s.id), JSON.stringify(layout))
    if (drawnBy(s.brief) === 'redraw') {
      // The plan draws over these next. Blender's poses come out the same every time, so redraws already made stay;
      // anything else (a fallback to Blender's own frame) is drawn again, as a new attempt (new pictures).
      patchShot(s.id, x => {
        const drawings: Record<string, DrawingRecord> = {}
        for (const f of frames) {
          const r = x.drawings[String(f)]
          drawings[String(f)] = r?.chosen?.startsWith('drawn:') ? r : { frame: f, jobs: [], candidates: r?.candidates.filter(c => c.ref.startsWith('drawn:')) ?? [], attempt: r?.chosen ? (r.attempt ?? 0) + 1 : r?.attempt }
        }
        const prop = x.assets.prop?.includes('/drawn/') ? x.assets.prop : mediaUrl(s.id, 'prop.png')
        return { drawings, assets: { ...x.assets, prop }, stage: x.stage === 'guides' ? 'drawings' : x.stage, ...(isWorking(x) ? { note: `Blender posed ${frames.length} frames` } : {}) }
      })
      return
    }
    const place = { left: crop.left, top: crop.top, width: crop.size }
    const drawings: Record<string, DrawingRecord> = {}
    for (const f of frames) {
      const ref = `cel:${frameName(f)}`
      drawings[String(f)] = { frame: f, jobs: [], candidates: [{ ref, place, fails: [] }], chosen: ref }
    }
    patchShot(s.id, x => ({ drawings, assets: { ...x.assets, prop: mediaUrl(s.id, 'prop.png') }, stage: x.stage === 'guides' ? 'compositing' : x.stage, ...(isWorking(x) ? { note: `Blender drew ${frames.length} frames` } : {}) }))
    return
  }
  await fs.writeFile(layoutFile(s.id), JSON.stringify(layout))
  patchShot(s.id, x => ({ stage: x.stage === 'guides' ? 'heroes' : x.stage }))
}

/**
 * Removes Blender render folders left by a run that was killed before it could clean up (each holds a full set of
 * guides). Only ones older than Blender's 10 minute limit: a Blender still running from before a restart keeps its own.
 */
async function sweepRenders(id: string) {
  const dir = workDir(id)
  const names = await fs.readdir(dir).catch(() => [] as string[])
  for (const n of names) {
    const m = /^(?:guides|ground)-(\d+)$/.exec(n)
    if (m && Date.now() - Number(m[1]) > 15 * 60_000) await fs.rm(path.join(dir, n), { recursive: true, force: true }).catch(e => console.error(`[motion] ${id}: couldn’t remove ${n}:`, e))
  }
}

/**
 * The ground Blender builds round a guided shot: one sun read from the painted background (light.mjs), so the shadows,
 * Blender's own drawings and the compositor's rim light all agree with the picture.
 */
async function setFor(s: ActionShot, preset: Preset): Promise<SetRender> {
  const file = await localMedia(s.assets.background)
  const light = await plateLight(file).catch((e: unknown) => {
    console.error(`[motion] ${s.id}: couldn’t read the light of ${file}:`, e)
    throw new Error('The background picture couldn’t be read. Press Try again to paint it again.')
  })
  return {
    sun: { azimuth: light.azimuth, elevation: light.elevation }, frames: preset.sheet.drawings.map(d => d.frame),
    contact: preset.sheet.contact, bag: true, keySide: light.side < 0 ? -1 : 1, plate: s.assets.background!,
  }
}

/**
 * Blender couldn't build the set: the shot is finished with the compositor's 2D shadow instead, the user is told why,
 * and (with `remember`, for Blender's own error, which repeats) the reason is kept next to the guides so the same set
 * isn't tried again on every attempt (a new background clears it, since the set would be cast from a different sun).
 */
async function simpleShadows(id: string, dir: string, plate: string, why: string, remember = true) {
  console.error(`[motion] ${id}: Blender couldn’t build the set, using simple shadows: ${why}`)
  if (remember) await fs.writeFile(path.join(dir, GROUND_FAILED), JSON.stringify({ plate, why })).catch(e => console.error(`[motion] ${id}: couldn’t record the set failure:`, e))
  note(id, `Simple shadows: Blender couldn’t build the set (${why})`)
}

/**
 * The guide folder with the ground in it, or null for a shot without guides. A shot whose guides were made before the
 * ground existed gets it now: Blender renders the set alone into a fresh folder (the same poses every time, so the
 * drawings already made still fit) and its files join the guides.
 */
async function groundFor(s: ActionShot, preset: Preset, signal: AbortSignal): Promise<string | null> {
  if (s.brief.poseGuides !== 'blender') return null
  const dir = path.join(workDir(s.id), 'guides')
  const frames = preset.sheet.drawings.map(d => d.frame)
  const set = await setFor(s, preset)
  if (await groundReady(dir, frames, true, set.plate)) return dir
  // Already tried for this background and failed: keep the simple shadows (the user was told why).
  const failed = await fs.readFile(path.join(dir, GROUND_FAILED), 'utf8').then(t => JSON.parse(t) as { plate?: string }, () => null)
  if (failed?.plate === set.plate) return null
  const blender = await findBlender()
  if (!blender) {
    note(s.id, 'Simple shadows: Blender isn’t on this Mac any more (install it and press Try again for full shadows)')
    return null
  }
  note(s.id, 'Blender is grounding the shot')
  const look = getShot(s.id)!.look
  const cel = blenderDraws(drawnBy(s.brief)) && look ? { frames, look, prop: false } : undefined
  await sweepRenders(s.id)
  const tmp = path.join(workDir(s.id), `ground-${Date.now()}`)
  try {
    const { setFailed } = await gates.blender.run(() => renderGuides(blender.path, preset.action, tmp, signal, { cel, set }))
    if (signal.aborted) throw canceled()
    if (setFailed) { await simpleShadows(s.id, dir, set.plate, setFailed); return null }
    for (const sub of ['cast', 'contact']) {
      await fs.rm(path.join(dir, sub), { recursive: true, force: true })
      await fs.rename(path.join(tmp, sub), path.join(dir, sub))
    }
    // set.json last: it is what makes the ground count as ready, so a move cut short is rebuilt, never half used.
    for (const f of Object.values(GROUND_FILES).filter(f => f !== GROUND_FILES.set)) await fs.rename(path.join(tmp, f), path.join(dir, f))
    await fs.rename(path.join(tmp, GROUND_FILES.set), path.join(dir, GROUND_FILES.set))
    await fs.rm(path.join(dir, GROUND_FAILED), { force: true })
  } catch (e) {
    if (signal.aborted) throw canceled()
    // The shadows are polish: a set that can't be built never stops a shot whose drawings are done.
    // Not remembered: a crash or a disk error may not happen again, so the next attempt tries the set again.
    await simpleShadows(s.id, dir, set.plate, e instanceof Error ? e.message : String(e), false)
    return null
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
  return dir
}

// ---------- Drawings ----------

const REF = /^job:([^#]+)#(\d+)$/
/** The media link of a library reference ("job:<id>#n"), or null when it was deleted. */
async function refJob(ref: string): Promise<{ job: Job; index: number } | null> {
  const m = REF.exec(ref)
  if (!m) return null
  const job = await getJob(m[1])
  return job && !job.trashedAt ? { job, index: Number(m[2]) - 1 } : null
}
/** A drawing kept in the shot's own folder (Blender's "cel:0021.png", or a redraw "drawn:<job>-<cell>.png"): its file, while it is there. */
async function celFile(id: string, ref: string): Promise<string | null> {
  const m = LOCAL_REF.exec(ref)
  if (!m) return null
  const file = path.join(mediaDir(id), m[1], m[2])
  return (await exists(file)) ? file : null
}
async function refUrl(ref: string): Promise<string | null> {
  const r = await refJob(ref)
  return r?.job.outputs[r.index]?.url ?? null
}
/** The file of a library reference, or null when it was deleted. */
async function refFile(ref: string): Promise<string | null> {
  const r = await refJob(ref)
  return r ? jobFile(r.job, r.index) : null
}

/** Self-heal: drawings deleted from the library are drawn again. Returns how many went. */
async function dropDeleted(id: string): Promise<number> {
  const s = getShot(id)!
  const gone: string[] = []
  for (const [k, r] of Object.entries(s.drawings)) if (r.chosen && !(LOCAL_REF.test(r.chosen) ? await celFile(id, r.chosen) : await refFile(r.chosen))) gone.push(k)
  if (gone.length) {
    patchShot(id, x => {
      const drawings = { ...x.drawings }
      // Its candidate goes too: a fallback must never pick a file that isn't there.
      for (const k of gone) drawings[k] = { ...drawings[k], chosen: undefined, escalated: undefined, jobs: [], attempt: (drawings[k].attempt ?? 0) + 1, candidates: drawings[k].candidates.filter(c => c.ref !== drawings[k].chosen) }
      return { drawings }
    })
  }
  return gone.length
}

async function drawings(s: ActionShot, preset: Preset, signal: AbortSignal) {
  if (await assetsGone(s)) return
  const where = await placement(s, preset)
  if (!where) return
  await dropDeleted(s.id)
  const guided = s.brief.poseGuides === 'blender'
  const heroes = preset.sheet.heroes
  const plan = (f: number) => preset.sheet.drawings.find(d => d.frame === f)!
  const total = preset.sheet.drawings.length
  const progress = () => {
    const done = Object.values(getShot(s.id)!.drawings).filter(r => r.chosen).length
    note(s.id, `${done} of ${total} drawings`)
  }
  // Key drawings first, one at a time: the guard sets the look, the others copy it.
  patchShot(s.id, () => ({ stage: 'heroes' }))
  for (const f of heroes) { await gates.plan.run(() => drawOne(s.id, plan(f), preset, where, guided, signal)); progress() }
  patchShot(s.id, () => ({ stage: 'drawings' }))
  const rest = preset.sheet.drawings.filter(d => !heroes.includes(d.frame))
  await allOrAbort(signal, rest.map(d => sig => gates.plan.run(async () => { await drawOne(s.id, d, preset, where, guided, sig); progress() })))
  const escalated = Object.values(getShot(s.id)!.drawings).filter(r => r.escalated).length
  patchShot(s.id, () => ({ stage: 'compositing', note: escalated ? `${escalated} drawing${escalated > 1 ? 's' : ''} used the closest try` : guided ? 'All drawings passed' : 'All drawings made' }))
}

async function drawOne(id: string, d: DrawingPlan, preset: Preset, where: Placement, guided: boolean, signal: AbortSignal) {
  if (signal.aborted) throw canceled()
  const key = String(d.frame)
  const blank = (): DrawingRecord => ({ frame: d.frame, jobs: [], candidates: [] })
  const rec = (): DrawingRecord => getShot(id)!.drawings[key] ?? blank()
  const put = (fn: (r: DrawingRecord) => Partial<DrawingRecord>) => patchShot(id, x => {
    const r = x.drawings[key] ?? blank()
    return { drawings: { ...x.drawings, [key]: { ...r, ...fn(r) } } }
  })
  if (rec().chosen) return
  const shot = getShot(id)!
  const heroes = preset.sheet.heroes
  const isFirstKey = d.frame === heroes[0]
  const keyRef = isFirstKey ? undefined : shot.drawings[String(heroes.includes(d.frame) ? heroes[0] : d.hero)]?.chosen
  if (!isFirstKey && !keyRef) throw new Error(`Drawing ${d.frame} needs its key drawing first.`)
  const keyUrl = keyRef ? await refUrl(keyRef) : null
  if (keyRef && !keyUrl) throw new Error('A key drawing was deleted from the library. Press Try again to draw it again.')
  const refs = [
    ...(guided ? [mediaUrl(id, 'sq', frameName(d.frame))] : []),
    shot.assets.sheet!,
    ...(keyUrl ? [keyUrl] : []),
  ]
  const light = lightWords(await plateLight(await localMedia(getShot(id)!.assets.background)))
  const prompt = drawingPrompt(d, { guided, keyRef: !!keyRef, feet: feetFor(preset.sheet, d.frame), light })
  const guide = guided && where.crop ? { file: path.join(workDir(id), 'guides', 'guide', frameName(d.frame)), crop: where.crop } : null
  const first = shot.drawings[String(heroes[0])]
  const keyHeight = isFirstKey ? undefined : first?.candidates.find(c => c.ref === first.chosen)?.height
  const rounds = guided ? ROUNDS_GUIDED : 1
  const attempt = rec().attempt ?? 0
  for (let round = 0; round < rounds; round++) {
    const r = rec()
    const existing = r.jobs[round]
    if (existing && r.candidates.some(c => c.ref.startsWith(`job:${existing}#`))) continue // scored before a restart
    const runKey = `motion:${id}:${d.frame}:${attempt ? `${attempt}.` : ''}${round}`
    let job: Job
    try {
      job = await planImage(runKey, prompt, { aspect_ratio: '1:1', num_images: 2, transparent_background: true, input_references: refs }, existing,
        jid => put(x => ({ jobs: [...x.jobs.slice(0, round), jid] })), signal)
    } catch (e) {
      if (e instanceof PlanLimitError || e instanceof PlanUnavailableError || signal.aborted) throw e
      // A picture run that failed (refused, timed out) is a missed round, not a failed shot: the next round redraws.
      const why = (e as Error).message
      console.warn(`[motion] ${id}: drawing ${d.frame} round ${round + 1} failed: ${why}`)
      put(x => ({ candidates: [...x.candidates, { ref: `run:${runKey}`, fails: [`picture failed: ${why.slice(0, 200)}`] }] }))
      continue
    }
    const scored = await scoreRun(job, guide, d.smear)
    const pick = guide ? bestPassing(scored) : closestInSize(scored, keyHeight)
    put(x => {
      const fresh = scored.filter(c => !x.candidates.some(o => o.ref === c.ref))
      return { candidates: [...x.candidates, ...fresh], ...(pick ? { chosen: pick.ref, escalated: undefined, error: undefined } : {}) }
    })
    // "First time" means passed the gate on the first round, so it is only counted with guides (without them nothing is checked).
    patchShot(id, x => ranOne(x, job.outputs.length, !!pick && guided && round === 0))
    if (pick) return
  }
  // No candidate passed after every round: use the closest usable one and say so on the shot.
  const best = guided ? bestOverall(rec().candidates) : closestInSize(rec().candidates, keyHeight)
  if (!best) {
    // Every picture was empty, opaque or failed: the next try sends fresh runs instead of re-reading these.
    put(x => ({ jobs: [], attempt: (x.attempt ?? 0) + 1, error: 'Every try came back unusable.' }))
    throw new Error(`Drawing ${d.frame} came back unusable every time. Press Try again to draw it again.`)
  }
  put(() => ({ chosen: best.ref, escalated: true }))
}

// ---------- Redraw (Blender poses, the plan draws) ----------

const REDRAW_ROUNDS = 2 // a grid is sent again once when any of its frames misses its pose

/**
 * The plan redraws Blender's frames six to a picture. The first grid goes alone; every other grid carries one of its
 * finished drawings in its top-left cell, so the character looks the same from one picture to the next. Each cut-out
 * frame is registered on Blender's own frame and checked by the same gate as the plan's drawings.
 */
async function redrawFrames(s: ActionShot, preset: Preset, signal: AbortSignal) {
  if (await assetsGone(s)) return
  const where = await placement(s, preset)
  if (!where) return
  // Its pose guides are gone: pose it again in Blender, then carry on from here.
  if (!where.crop) { patchShot(s.id, () => ({ stage: 'guides' })); return }
  await dropDeleted(s.id)
  const frames = preset.sheet.drawings.map(d => d.frame).sort((a, b) => a - b)
  const grids = gridPlan(frames.map(f => ({ frame: f, file: path.join(mediaDir(s.id), 'cel', frameName(f)) })), path.join(mediaDir(s.id), 'prop.png'))
  patchShot(s.id, () => ({ stage: 'drawings' }))
  const total = frames.length
  const progress = () => note(s.id, `${Object.values(getShot(s.id)!.drawings).filter(r => r.chosen).length} of ${total} frames drawn`)
  progress()
  const ctx = { preset, crop: where.crop, grids, progress, light: lightWords(await plateLight(await localMedia(s.assets.background))) }
  await redrawGrid(s.id, 0, ctx, signal)
  await allOrAbort(signal, grids.slice(1).map((_, k) => sig => redrawGrid(s.id, k + 1, ctx, sig)))
  const records = frames.map(f => getShot(s.id)!.drawings[String(f)]).filter((r): r is DrawingRecord => !!r)
  if (!records.some(r => r.chosen?.startsWith('drawn:'))) {
    // ChatGPT drew nothing usable: a film of Blender's frames alone isn't what was asked for. Say why, and send fresh
    // pictures on Try again instead of re-reading these.
    const why = records.flatMap(r => r.candidates.flatMap(c => c.fails)).find(f => f.startsWith('picture failed') || f.startsWith('couldn’t cut')) ?? 'every drawing came back unusable'
    patchShot(s.id, x => {
      const drawings = { ...x.drawings }
      for (const f of frames) { const r = drawings[String(f)]; if (r) drawings[String(f)] = { ...r, chosen: undefined, escalated: undefined, jobs: [], attempt: (r.attempt ?? 0) + 1 } }
      return { drawings }
    })
    throw new Error(`ChatGPT couldn’t redraw the frames (${why.replace(/^picture failed: /, '')}). Press Try again.`)
  }
  const kept = records.filter(r => r.escalated && r.chosen?.startsWith('cel:')).length
  const closest = records.filter(r => r.escalated && r.chosen?.startsWith('drawn:')).length
  const words = [closest && `${closest} used the closest try`, kept && `${kept} kept Blender’s drawing`].filter(Boolean).join(', ')
  patchShot(s.id, () => ({ stage: 'compositing', note: words ? `${words[0].toUpperCase()}${words.slice(1)}` : 'Every frame kept its pose' }))
}

type RedrawCtx = { preset: Preset; crop: Crop; grids: GridItem[][]; progress: () => void; light: string }

/**
 * The drawing the other grids are drawn to match: the first frame of the first grid that the plan drew and that kept
 * its pose. None when that grid gave nothing usable; the others then go alone.
 */
async function anchorDrawing(id: string, grid: GridItem[]): Promise<{ ref: string; file: string } | undefined> {
  for (const ref of anchorRefs(grid, getShot(id)!.drawings)) {
    const file = await celFile(id, ref)
    if (file) return { ref, file }
  }
  return undefined
}

async function redrawGrid(id: string, g: number, ctx: RedrawCtx, signal: AbortSignal) {
  const items = ctx.grids[g]
  const frames = items.flatMap(it => it.kind === 'frame' ? [it] : [])
  const blank = (f: number): DrawingRecord => ({ frame: f, jobs: [], candidates: [] })
  const rec = (f: number) => getShot(id)!.drawings[String(f)] ?? blank(f)
  const put = (f: number, fn: (r: DrawingRecord) => Partial<DrawingRecord>) => patchShot(id, x => {
    const r = x.drawings[String(f)] ?? blank(f)
    return { drawings: { ...x.drawings, [String(f)]: { ...r, ...fn(r) } } }
  })
  const missing = () => frames.filter(it => !rec(it.frame).chosen)
  /** A failed round, written on every frame still missing so the shot can say why. */
  const missed = (ref: string, why: string) => { for (const it of missing()) put(it.frame, x => x.candidates.some(c => c.ref === ref) ? {} : { candidates: [...x.candidates, { ref, fails: [why] }] }) }
  if (!missing().length) return
  const anchor = g > 0 ? await anchorDrawing(id, ctx.grids[0]) : undefined
  // The anchor is in the file name: a grid built around another drawing (the first grid drawn again) is a new picture.
  const name = anchor ? `in-${g}-${anchor.ref.slice('drawn:'.length)}` : `in-${g}.png`
  const gridIn = path.join(mediaDir(id), 'grid', name)
  if (!(await exists(gridIn))) await buildGrid(items, gridIn, anchor?.file)
  const attempt = Math.max(0, ...frames.map(it => rec(it.frame).attempt ?? 0))
  const plan = (f: number) => ctx.preset.sheet.drawings.find(d => d.frame === f)!
  const prop = ACTIONS.find(a => a.id === getShot(id)!.brief.action)?.prop ?? 'prop'
  for (let round = 0; round < REDRAW_ROUNDS && missing().length; round++) {
    if (signal.aborted) throw canceled()
    // The run's key finds a picture already sent (a restart never sends twice); a new attempt is a new key.
    // A grid drawn to match another anchor is another picture.
    const runKey = `motion:${id}:grid${g}${anchor ? `-${anchor.ref.slice('drawn:'.length, -'.png'.length)}` : ''}:${attempt ? `${attempt}.` : ''}${round}`
    const prompt = redrawPrompt({ character: getShot(id)!.brief.character, items, prop, anchored: !!anchor, light: ctx.light })
    let job: Job
    try {
      job = await gates.plan.run(() => planImage(runKey, prompt, { aspect_ratio: '3:2', num_images: 1, input_references: [mediaUrl(id, 'grid', name)] }, undefined,
        jid => {
          // Counted when sent, once: whatever happens to the picture after, the plan made it.
          patchShot(id, x => ranOne(x, 1))
          for (const it of missing()) put(it.frame, x => x.jobs.includes(jid) ? {} : { jobs: [...x.jobs, jid] })
        }, signal))
    } catch (e) {
      if (e instanceof PlanLimitError || e instanceof PlanUnavailableError || signal.aborted) throw e
      // A picture that failed (refused, timed out) is a missed round: the next round sends the grid again.
      const why = (e as Error).message
      console.warn(`[motion] ${id}: grid ${g + 1} round ${round + 1} failed: ${why}`)
      missed(`run:${runKey}`, `picture failed: ${why.slice(0, 200)}`)
      continue
    }
    const tag = `drawn:${job.id}-`
    try {
      const file = await jobFile(job, 0)
      if (!file) throw new Error('the picture’s file is missing')
      const grid = await readGrid(file)
      const { boxes, found } = findCells(grid.rgb, grid.w, grid.h)
      if (!found) console.warn(`[motion] ${id}: grid ${g + 1} lost its gutters; cutting it by the layout that was sent`)
      await fs.mkdir(path.join(mediaDir(id), 'drawn'), { recursive: true })
      let passedFirst = 0
      for (let i = 0; i < items.length; i++) {
        const it = items[i]
        if (signal.aborted) throw canceled()
        // Cutting is synchronous pixel work (about a fifth of a second a cell): let the server answer between cells.
        await new Promise(r => setImmediate(r))
        if (it.kind === 'prop') {
          if (getShot(id)!.assets.prop?.includes('/drawn/')) continue
          const buf = await cutCell(grid, boxes[i], it)
          // Kept only when it has the shape of Blender's prop (a model sometimes draws the character in that cell too).
          const match = buf ? await shapeMatch(buf, it.file) : null
          if (!buf || !match?.ok) { console.warn(`[motion] ${id}: the redrawn prop didn't come back usable${match ? ` (${match.why})` : ''}; keeping Blender's`); continue }
          const propName = `${job.id}-prop.png`
          await fs.writeFile(path.join(mediaDir(id), 'drawn', propName), buf)
          patchShot(id, x => ({ assets: { ...x.assets, prop: mediaUrl(id, 'drawn', propName) } }))
          continue
        }
        if (it.kind !== 'frame') continue
        const ref = `${tag}${i}.png`
        if (rec(it.frame).chosen || rec(it.frame).candidates.some(c => c.ref === ref)) continue
        const buf = await cutCell(grid, boxes[i], it)
        let cand: Candidate
        if (!buf) cand = { ref, fails: ['empty cell'] }
        else if (await opaqueCut(buf)) cand = { ref, fails: ['no transparent background'] }
        else {
          await fs.writeFile(path.join(mediaDir(id), 'drawn', ref.slice('drawn:'.length)), buf)
          const r = await register(buf, path.join(workDir(id), 'guides', 'cel', frameName(it.frame)), ctx.crop)
          cand = r
            ? { ref, iou: +r.iou.toFixed(3), lowerIou: +r.lowerIou.toFixed(3), soleFront: r.soleFront, soleRear: r.soleRear, floorGap: r.floorGap, place: r.place, fails: gate(r, plan(it.frame).smear) }
            : { ref, fails: ['empty cell'] }
        }
        const pass = !cand.fails.length
        if (pass && round === 0) passedFirst++
        put(it.frame, x => ({ candidates: [...x.candidates, cand], ...(pass ? { chosen: ref, escalated: undefined, error: undefined } : {}) }))
      }
      if (passedFirst) patchShot(id, x => ({ usage: { ...x.usage, firstTry: x.usage.firstTry + passedFirst } }))
    } catch (e) {
      if (signal.aborted) throw e
      // A picture that can't be read or cut is a missed round too, never a shot that fails the same way on every Try again.
      const why = (e as Error).message
      console.warn(`[motion] ${id}: grid ${g + 1} round ${round + 1} couldn't be cut: ${why}`)
      missed(`${tag}cut`, `couldn’t cut the picture: ${why.slice(0, 200)}`)
    }
    ctx.progress()
  }
  // Frames that missed in every round: the closest redraw when it is near Blender's pose and still on disk, otherwise
  // Blender's own frame (the pose is exact; the look is Blender's, and the shot says so).
  for (const it of missing()) {
    const best = closestRedraw(rec(it.frame).candidates)
    if (best && await celFile(id, best.ref)) { put(it.frame, () => ({ chosen: best.ref, escalated: true })); continue }
    const ref = `cel:${frameName(it.frame)}`
    put(it.frame, x => ({ candidates: [...x.candidates.filter(c => c.ref !== ref), { ref, place: { left: ctx.crop.left, top: ctx.crop.top, width: ctx.crop.size }, fails: [] }], chosen: ref, escalated: true }))
  }
  ctx.progress()
}

/** A cut frame that is still solid at its edges: the model painted a background the keyer couldn't take out. */
async function opaqueCut(buf: Buffer): Promise<boolean> {
  const { data, info } = await sharp(buf).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true })
  return opaqueEdges({ a: data, w: info.width, h: info.height })
}

// ---------- Compositing ----------

async function finish(s: ActionShot, preset: Preset, signal: AbortSignal) {
  if (await assetsGone(s)) return
  const where = await placement(s, preset)
  if (!where) return
  if (await dropDeleted(s.id)) { patchShot(s.id, () => ({ stage: 'drawings' })); return }
  const guided = s.brief.poseGuides === 'blender'
  const cur = getShot(s.id)!
  const cels: Record<string, { file: string; place?: { left: number; top: number; width: number } }> = {}
  for (const d of preset.sheet.drawings) {
    const r = cur.drawings[String(d.frame)]
    if (!r?.chosen) { patchShot(s.id, () => ({ stage: 'drawings' })); return } // a drawing is missing: draw it
    const c = r.candidates.find(x => x.ref === r.chosen)
    const file = LOCAL_REF.test(r.chosen) ? await celFile(s.id, r.chosen) : await refFile(r.chosen)
    if (!file) { patchShot(s.id, () => ({ stage: 'drawings' })); return }
    if (guided && !c?.place) {
      // Its record lost the placement: draw it again rather than fail the shot for good.
      patchShot(s.id, x => ({ stage: 'drawings', drawings: { ...x.drawings, [String(d.frame)]: { ...r, chosen: undefined, escalated: undefined, jobs: [], attempt: (r.attempt ?? 0) + 1 } } }))
      return
    }
    cels[String(d.frame)] = { file, place: guided ? c!.place : undefined }
  }
  const [background, prop] = await Promise.all([localMedia(s.assets.background), localMedia(s.assets.prop)])
  const ground = await groundFor(s, preset, signal)
  if (signal.aborted) throw canceled()
  // The worker writes its job, sound, picture and report next to the video in the shot's private folder; only the
  // finished video moves into the library folder.
  const work = workDir(s.id)
  const out = path.join(work, 'shot.mp4')
  note(s.id, 'Waiting to film the shot')
  const report = await gates.render.run(() => composite({
    out, layout: where.layout, cels, placement: guided ? 'guide' : 'feet', sizeFrom: preset.sheet.heroes[0],
    contact: preset.sheet.contact, exposure: preset.sheet.exposure, shot: preset.sheet.shot, background, prop, lit: drawnBy(s.brief) === 'blender',
    ground: ground ?? undefined,
  }, { signal, onFrame: (i, n) => { if (i === 1 || i % 6 === 0 || i === n) note(s.id, `Filming frame ${i} of ${n}`) } }))
  if (signal.aborted) throw canceled()
  await fs.mkdir(mediaDir(s.id), { recursive: true })
  await fs.rename(out, path.join(mediaDir(s.id), 'shot.mp4'))
  const url = mediaUrl(s.id, 'shot.mp4')
  const job: Job = {
    id: `motion-${s.id}`, batchId: `motion:${s.id}`, endpoint: 'take-one/action-shot', modelTitle: 'Action shot', mode: 'video',
    prompt: s.title, input: { action: s.brief.action, character: s.brief.character, setting: s.brief.setting, poseGuides: s.brief.poseGuides, drawnBy: drawnBy(s.brief) },
    status: 'done', source: 'film', createdAt: s.createdAt, finishedAt: Date.now(), estCost: 0,
    outputs: [{ kind: 'video', url, contentType: 'video/mp4', width: 1080, height: 1920, fileName: `${slug(s.title)}.mp4` }],
  }
  await saveJob(job)
  patchShot(s.id, x => ({
    status: 'done', stage: 'done', note: 'Done', output: { url, jobId: job.id, seconds: report.seconds },
    usage: { ...x.usage, ms: Date.now() - x.createdAt },
  }))
}

/** The file behind a library media link, or null when it is gone. */
async function mediaPath(url: string): Promise<string | null> {
  if (!url.startsWith('/api/media/')) return null
  let parts: string[]
  try { parts = url.slice('/api/media/'.length).split('/').map(decodeURIComponent) } catch { return null } // a malformed link names no file
  return mediaFile(parts)
}

async function localMedia(url: string | undefined): Promise<string> {
  const file = url ? await mediaPath(url) : null
  if (!file) throw new Error('A picture this shot needs was deleted from the library. Press Try again to draw it again.')
  return file
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'action-shot'
