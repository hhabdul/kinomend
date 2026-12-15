import 'server-only'
import type { Candidate } from '@/lib/motion'
import type { Job } from '@/lib/types'
import { estimateFor } from '../estimate'
import { jobFile, waitJob } from '../films/ff'
import { limitWords, picturePause } from '../codex/pictureLimit'
import { startGeneration } from '../generate'
import { getJob, listJobs } from '../store'
import { alphaOf, bounds, type Crop } from './guides'
import type { DrawingPlan } from './presets'
import { gate, rank, register } from './register'

/**
 * The drawing stage: prompts for the character sheet, the background, the prop and every cel, sent only as runs the
 * studio prices at exactly $0 (the ChatGPT plan), then each cel scored against its pose guide.
 */

export const PLAN_IMAGE = 'codex:gpt-image'

/** The house look for action shots. */
export const LOOK = 'TV-anime key animation cel: clean black ink line with line-weight variation, flat colour with one hard shadow tone'

/** The plan's picture limit ran out: the shot waits and tries again rather than failing. */
export class PlanLimitError extends Error {
  /**
   * stalled: the plan didn't answer at all (the run hung until the studio stopped it) rather than saying no.
   * retryAt: when the plan said its picture limit resets (ms), so the shot waits exactly that long.
   */
  constructor(message: string, readonly stalled = false, readonly retryAt?: number) { super(message) }
}
// The wording comes from the model that ran the tool ("usage limit was reached", "hit its usage limit", "generation
// quota was reached"), so match the phrases, not one sentence. A bare "quota" would also match "Disk quota exceeded".
const LIMIT = /usage limit|limit (?:was|has been|is) reached|(?:generation|image|picture|plan|usage) quota|rate.?limit|too many requests/i
/** The plan isn't connected (or a run wouldn't be free): the whole shot stops, it isn't a missed drawing. */
export class PlanUnavailableError extends Error {}
export const isPlanLimit = (why: string) => LIMIT.test(why)
// A run that was lost rather than refused: the studio restarted while Codex worked on it (codex/runs.ts), or it was
// saved but never sent (jobs.ts). Sending it again is safe; it is free on the plan.
const LOST = /studio restarted while Codex was working|never reached the provider/i
export const isLostRun = (why: string) => LOST.test(why)
// A run Codex never finished (codex/turn.ts stops it after its time). Seen when the plan's picture limit is reached
// and the image tool hangs instead of refusing, so it is waited out like the limit, never counted as a bad drawing.
const STALLED = /Codex took longer than \d+ minutes/i
export const isStalled = (why: string) => STALLED.test(why)
const RESENDS = 2

export function sheetPrompt(character: string) {
  return [
    'Anime character model sheet for an original TV anime, 2D cel animation style: clean confident ink linework with line-weight variation, flat colour fills with exactly one hard-edged shadow tone, no gradients, no 3D rendering, no painterly texture.',
    `The character: ${character.trim()}`,
    'Layout on a plain flat light-grey background: top row, the full body in a neutral A-pose four times (front, three-quarter, side profile facing right, back), identical height and scale. Bottom row: four head close-ups: calm focus, fierce shout mid-strike, exhausted exhale with sweat, small confident smile. No text, no labels, no watermark.',
  ].join(' ')
}

export function backgroundPrompt(setting: string) {
  return [
    'Anime background art (bijutsu) for a TV-anime action scene, painted like a high-end studio background.',
    `The place: ${setting.trim()}`,
    'Camera at standing eye level looking straight ahead, so the HORIZON LINE sits EXACTLY at the vertical middle of the image. Lower half: a wide, flat floor seen in gentle perspective, empty and uncluttered in the centre where the characters will stand.',
    'One clear light: the sun or its glow plainly placed, so the direction of the light is obvious.',
    'The floor is completely empty: no posts, poles, frames, beams, hooks, stands, bags or gym equipment anywhere in the picture (the props are added later).',
    'Hand-painted gouache texture, soft atmospheric perspective, no characters, no people, no text.',
  ].join(' ')
}

export function propPrompt(prop: string) {
  return `${prop} For a 2D cel-shaded TV anime: clean ink outline with line-weight variation, flat colour with one hard shadow tone, matching the colours and light of the reference background.`
}

/**
 * A cel: traced over the pose guide when there is one, otherwise drawn from the words alone at the size and place
 * of the first key drawing. `keyRef` is false only for the first key drawing (there is nothing approved yet).
 */
export function drawingPrompt(d: DrawingPlan, o: { guided: boolean; keyRef: boolean; feet: string; light?: string }) {
  const images: string[] = []
  if (o.guided) images.push('a POSE GUIDE (grey 3D wooden mannequin with shoes)')
  images.push('the CHARACTER MODEL SHEET')
  if (o.keyRef) images.push('an APPROVED KEY DRAWING of the same character in this same shot: copy its design, proportions, line weight, colours and shading style, NOT its pose')
  const parts = [images.map((t, i) => `Image ${i + 1} is ${t}.`).join(' ')]
  if (o.guided) {
    parts.push('Draw the character in EXACTLY the pose of the mannequin in Image 1, as a trace over it: same position in the square, same size, same angle of every limb, same head height. Do not redesign anything.')
    parts.push('Strict side view facing RIGHT; the camera sees the character’s RIGHT side. Anatomical sides, no mirroring: LIGHTER grey limbs = their right arm and right leg (near the viewer); DARKER grey limbs = their left arm and left leg (far side, partly hidden); the dark bump on the head is the nose.')
    parts.push(`LOWER BODY IS CRITICAL: hips, legs and feet in the same strict side view as the torso, never turned toward the viewer; knees bent exactly like the mannequin; nothing floats. ${o.feet}`)
    parts.push(`Pose: ${d.pose}`)
  } else {
    parts.push(o.keyRef
      ? `Draw the character at the same size and position in the square as Image ${images.length}, standing on the same floor line. Do not redesign anything.`
      : 'Draw the character full body, centred in the square, the whole figure about 80% of the square tall, soles near the bottom with a small margin. Do not redesign anything.')
    parts.push('Strict side view facing RIGHT; the camera sees the character’s RIGHT side. Anatomical sides, no mirroring: their right arm and right leg are nearest the viewer; their left arm and left leg are on the far side, partly hidden.')
    parts.push(`LOWER BODY IS CRITICAL: hips, legs and feet in the same strict side view as the torso, never turned toward the viewer; knees bent in a fighting stance; nothing floats. ${o.feet}`)
    parts.push(`Pose: ${d.pose.replace(/exactly as the mannequin/g, 'in a deep forward lunge')}`)
  }
  parts.push(`${LOOK}, ${o.light ?? 'light from the left'}.`)
  parts.push(`Output: character only on a fully transparent background — ${o.guided ? 'no mannequin, ' : ''}no grey, no ground line, no shadow, no text.`)
  return parts.join(' ')
}

/**
 * One picture run on the ChatGPT plan, or the one already sent under this key (so a restart never sends twice).
 * Fails closed: a run the studio doesn't price at exactly $0 is never started. A run lost to a restart is sent again
 * (at most twice); a refused one throws, as PlanLimitError when the plan's picture limit is the reason.
 */
export async function planImage(key: string, prompt: string, input: Record<string, unknown>, existing: string | undefined, onSent: (id: string) => void, signal: AbortSignal): Promise<Job> {
  let id = existing
  for (let resend = 0; ; resend++) {
    if (id) {
      const j = await getJob(id)
      if (!j || j.status === 'failed' || j.status === 'canceled' || j.trashedAt) id = undefined
    }
    if (!id) id = (await listJobs()).find(j => j.batchId === key && j.status !== 'failed' && j.status !== 'canceled' && !j.trashedAt)?.id
    if (!id) {
      const body = { prompt, ...input }
      const usd = await estimateFor(PLAN_IMAGE, body)
      if (usd !== 0) throw new PlanUnavailableError('Pictures for action shots are made on your ChatGPT plan, and it isn’t available right now. Connect ChatGPT in Settings, then press Try again.')
      // The plan already said no: don't spend a run (and Codex allowance) hearing it again before it resets.
      const paused = picturePause()
      if (paused) throw new PlanLimitError(limitWords(paused), false, paused.known ? paused.until : undefined)
      if (signal.aborted) throw new Error('Canceled.')
      const job = await startGeneration({ endpoint: PLAN_IMAGE, modelTitle: 'GPT Image on ChatGPT', mode: 'image', prompt, input: body, estCost: 0, batchId: key, source: 'film' })
      id = job.id
      onSent(id)
    }
    const done = await waitJob(id, signal, 15 * 60_000)
    if (done.status === 'done') return done
    const why = done.error || 'The picture didn’t finish.'
    if (done.retryAt) throw new PlanLimitError(why, false, done.retryAt)
    if (isPlanLimit(why)) throw new PlanLimitError(why)
    if (isStalled(why)) throw new PlanLimitError(why, true)
    if (isLostRun(why) && resend < RESENDS) { id = undefined; continue }
    throw new Error(why)
  }
}

/**
 * Scores every picture of a cel run against its guide (or, without one, measures it for the size pick). A picture
 * whose file is gone, that is empty, or that came back on an opaque background is kept as a failed candidate.
 */
export async function scoreRun(job: Job, guide: { file: string; crop: Crop } | null, smear = false): Promise<Candidate[]> {
  const out: Candidate[] = []
  for (let i = 0; i < job.outputs.length; i++) {
    const ref = `job:${job.id}#${i + 1}`
    const file = await jobFile(job, i)
    if (!file) { out.push({ ref, fails: ['file missing'] }); continue }
    const m = await alphaOf(file)
    if (opaqueEdges(m)) { out.push({ ref, fails: ['no transparent background'] }); continue }
    if (!guide) {
      const height = figureHeight(m)
      out.push({ ref, height, fails: height === undefined ? ['empty picture'] : [] })
      continue
    }
    const r = await register(file, guide.file, guide.crop)
    if (!r) { out.push({ ref, fails: ['empty picture'] }); continue }
    out.push({
      ref, iou: +r.iou.toFixed(3), lowerIou: +r.lowerIou.toFixed(3), soleFront: r.soleFront, soleRear: r.soleRear,
      floorGap: r.floorGap, place: r.place, fails: gate(r, smear),
    })
  }
  return out
}

/** True when most of the picture's border is opaque: the model ignored "transparent background" (a cel can't be composited). */
export function opaqueEdges(m: { a: Uint8Array | Buffer; w: number; h: number }): boolean {
  let solid = 0, total = 0
  const at = (x: number, y: number) => { total++; if (m.a[y * m.w + x] > 100) solid++ }
  for (let x = 0; x < m.w; x += 4) { at(x, 0); at(x, m.h - 1) }
  for (let y = 0; y < m.h; y += 4) { at(0, y); at(m.w - 1, y) }
  return total > 0 && solid / total > 0.5
}

const score = (c: Candidate) => rank({ iou: c.iou ?? 0, lowerIou: c.lowerIou ?? 0, soleFront: c.soleFront ?? 0 })

/** The best candidate that passed the gate, if any. */
export function bestPassing<T extends Candidate>(cands: T[]): T | undefined {
  return cands.filter(c => !c.fails.length && c.iou !== undefined).sort((a, b) => score(b) - score(a))[0]
}

/** The closest miss, used when no candidate passes after every round (the shot says so). */
export function bestOverall<T extends Candidate>(cands: T[]): T | undefined {
  return cands.filter(c => c.iou !== undefined).sort((a, b) => score(b) - score(a))[0]
}

/**
 * Without guides nothing says where the pose should be, so the pick keeps the character's size steady: the picture
 * whose figure fills the square most like the first key drawing's.
 */
export function closestInSize<T extends Candidate>(cands: T[], keyHeight: number | undefined): T | undefined {
  if (keyHeight === undefined) return cands.find(c => c.height !== undefined)
  return cands.filter(c => c.height !== undefined).sort((a, b) => Math.abs(a.height! - keyHeight) - Math.abs(b.height! - keyHeight))[0]
}

/** How much of the square's height the drawn figure fills (0..1), or undefined for an empty picture. */
export function figureHeight(m: { a: Uint8Array | Buffer; w: number; h: number }): number | undefined {
  const b = bounds(m)
  return b.y1 < 0 ? undefined : +((b.y1 - b.y0 + 1) / m.h).toFixed(3)
}
