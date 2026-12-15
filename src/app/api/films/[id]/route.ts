import { promises as fs } from 'node:fs'
import { getFilm, getFilmWithShots, deleteFilm, ledger, note, patchFilm, getShots, patchShot, setShots } from '@/lib/server/films/db'
import { estimateFilm, halt, isFilmId, kick, outDir, workDir } from '@/lib/server/films/engine'
import { publicFilm } from '@/lib/server/films/api'
import { bad, fail } from '@/lib/server/http'
import { onPlan } from '@/lib/server/codex/account'
import { planOnly } from '@/lib/server/planOnly'
import { removeJobs } from '@/lib/server/store'
import { chargedMotion, inWords, motionBy, paidSteps, type FilmWithShots } from '@/lib/films'
import { sceneBlender } from '@/lib/server/films/scene3d'

type Ctx = RouteContext<'/api/films/[id]'>
const money = (n: number) => `$${n.toFixed(2)}`

/**
 * A film with paid steps doesn't start (or carry on) while Take One is set to use plans only: steps chosen in the
 * brief, and any still-to-make work that would be charged (a shot switched to real motion, or pictures while
 * ChatGPT isn't connected).
 */
async function paidRefusal(f: FilmWithShots): Promise<Response | null> {
  if (!(await planOnly())) return null
  const paid = paidSteps(f.brief)
  if (paid.length) return bad(`This film was planned with ${inWords(paid)}, which ${paid.length > 1 ? 'are' : 'is'} charged per run, and Take One is set to use your plans only. Turn that off in Settings to make it, or start a new film included in your plan.`, 403)
  const left = f.shots.filter(s => s.status !== 'ready')
  // A plan film's moving shots are 3D scenes made on this computer: only paid clips count here.
  const motion = chargedMotion(f.brief, f.shots).length > 0
  const stills = (left.some(s => !s.keyframe && motionBy(f.brief, s) !== '3d') || f.characters.some(c => c.status !== 'ready')) && !(await onPlan())
  if (motion || stills) return bad('Part of this film is now charged per run (a shot set to real motion, or pictures while your ChatGPT plan isn’t connected), and Take One is set to use your plans only. Change those shots, connect ChatGPT, or turn off plans only in Settings.', 403)
  return null
}

/** A plan film with 3D scenes still to make needs a Blender that can render them: say so before it starts. */
async function stageRefusal(f: FilmWithShots): Promise<Response | null> {
  if (!f.shots.some(s => s.status !== 'ready' && !s.clip && motionBy(f.brief, s) === '3d')) return null
  const blender = await sceneBlender()
  return 'why' in blender ? bad(`${blender.why} Then make the film.`, 409) : null
}

/** A film with its shots and its diary. */
export async function GET(_: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const f = getFilmWithShots(id)
  if (!f) return bad('That film isn’t here any more.', 404)
  kick(id)
  return Response.json({ ...publicFilm(f), ledger: ledger(id, 80) })
}

/**
 * PATCH { action } runs the film: "make" (approve the plan and start), "pause", "resume", "stop",
 * "retry" (failed shots and a stopped film), "replan" (write the plan again). Also { budget }, { title }.
 */
export async function PATCH(request: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { action?: string; budget?: unknown; title?: unknown } | null
  if (!body) return bad('The request was not valid JSON.')
  try {
    const f = getFilmWithShots(id)
    if (!f) return bad('That film isn’t here any more.', 404)
    if (body.budget !== undefined) {
      const budget = Number(body.budget)
      if (!Number.isFinite(budget) || budget < 0 || budget > 5000) return bad('Set a budget between $0 and $5,000.')
      patchFilm(id, x => ({ brief: { ...x.brief, budget: Math.round(budget * 100) / 100 } }))
      note(id, `Budget set to ${money(budget)}.`)
    }
    if (typeof body.title === 'string' && body.title.trim()) patchFilm(id, () => ({ title: body.title as string }))
    switch (body.action) {
      case undefined: break
      case 'make': {
        if (f.status !== 'review') return bad('The plan isn’t ready to approve yet.', 409)
        if (!f.shots.length) return bad('The plan has no shots. Write it again.', 409)
        const refused = await paidRefusal(f) ?? await stageRefusal(f)
        if (refused) return refused
        const estimate = await estimateFilm(f)
        const budget = getFilmWithShots(id)!.brief.budget
        if (estimate.low > budget + 1e-6) return bad(`This plan should cost about ${money(estimate.low)} and your budget is ${money(budget)}. Raise the budget, or switch shots to pictures from your plan.`, 402)
        patchFilm(id, () => ({ status: 'making', paused: false, estimate, stage: 'Starting', progress: { done: 0, total: f.shots.length } }))
        note(id, 'Plan approved. Making the film.')
        break
      }
      case 'pause':
        halt(id)
        patchFilm(id, () => ({ paused: true, stage: 'Paused' }))
        note(id, 'Paused.')
        break
      case 'resume':
      case 'retry': {
        const refused = await paidRefusal(f) ?? await stageRefusal(f)
        if (refused) return refused
        for (const s of getShots(id)) if (s.status === 'failed' || s.status === 'working') patchShot(id, s.id, () => ({ status: 'pending', tries: 0, error: undefined, step: undefined }))
        const back = f.status === 'failed' || f.status === 'stopped' ? (f.scenes.length && f.shots.length ? 'making' : 'planning') : f.status
        if (back === 'review') return bad('Approve the plan to start making it.', 409)
        if (back === 'done') return bad('This film is finished. Change a shot to remake part of it.', 409)
        patchFilm(id, () => ({ status: back, paused: false, error: undefined, stage: 'Resuming' }))
        note(id, 'Resumed.')
        break
      }
      case 'stop':
        halt(id)
        patchFilm(id, () => ({ status: 'stopped', paused: false, stage: 'Stopped' }))
        note(id, 'Stopped. Runs already sent finish in the library.')
        break
      case 'replan':
        if (f.status !== 'review' && f.status !== 'failed') return bad('Only a plan that hasn’t started making can be rewritten.', 409)
        halt(id)
        setShots(id, [])
        patchFilm(id, () => ({ status: 'planning', paused: false, scenes: [], characters: [], bible: '', estimate: undefined, error: undefined, stage: 'Writing the plan again' }))
        note(id, 'Writing the plan again.')
        break
      default: return bad('Unknown action.')
    }
    kick(id)
    return Response.json(publicFilm(getFilmWithShots(id)!))
  } catch (e) { return fail(e) }
}

/** Deletes a film and its working files. Its finished video and the shots' pictures stay in the library unless { library: true }. */
export async function DELETE(request: Request, ctx: Ctx) {
  const { id } = await ctx.params
  const url = new URL(request.url)
  if (!isFilmId(id) || !getFilm(id)) return bad('That film isn’t here any more.', 404)
  try {
    halt(id)
    deleteFilm(id)
    await fs.rm(workDir(id), { recursive: true, force: true })
    if (url.searchParams.get('library') === '1') {
      await removeJobs([`film-${id}`])
      await fs.rm(outDir(id), { recursive: true, force: true })
    }
    return Response.json({ ok: true })
  } catch (e) { return fail(e) }
}
