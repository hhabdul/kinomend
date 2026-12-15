import { motionBy, SHOT_MOVES, type Shot, type ShotMove } from '@/lib/films'
import { getFilm, getShots, note, patchFilm, patchShot, setShots } from '@/lib/server/films/db'
import { kick } from '@/lib/server/films/engine'
import { publicShot } from '@/lib/server/films/api'
import { bad, fail } from '@/lib/server/http'

type Ctx = RouteContext<'/api/films/[id]/shots/[shotId]'>
type Edit = { line?: unknown; picture?: unknown; action?: unknown; move?: unknown; video?: unknown; redo?: unknown; drop?: unknown }

/**
 * Changes one shot. Words, picture or motion edits clear only what depends on them (new words:
 * a new voice; a new picture: a new picture and motion), and a finished film goes back to be
 * rebuilt with the change. { redo: "picture" | "voice" | "motion" | "all" } makes a part again as it is.
 * { drop: true } removes the shot.
 */
export async function PATCH(request: Request, ctx: Ctx) {
  const { id, shotId } = await ctx.params
  const body = (await request.json().catch(() => null)) as Edit | null
  if (!body) return bad('The request was not valid JSON.')
  try {
    const f = getFilm(id)
    if (!f) return bad('That film isn’t here any more.', 404)
    if (f.status === 'planning') return bad('Wait for the plan to finish before changing shots.', 409)
    const shots = getShots(id)
    const s = shots.find(x => x.id === shotId)
    if (!s) return bad('That shot isn’t in the film any more.', 404)

    if (body.drop === true) {
      if (shots.length <= 1) return bad('A film needs at least one shot.')
      setShots(id, shots.filter(x => x.id !== shotId).map((x, n) => ({ ...x, order: n })))
      note(id, `Dropped shot ${s.order + 1}.`)
      reopen(id, f.status, shots.length - 1)
      return Response.json({ ok: true })
    }

    const text = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : undefined
    const line = text(body.line, 600), picture = text(body.picture, 900), action = text(body.action, 400)
    const move = typeof body.move === 'string' && (SHOT_MOVES as readonly string[]).includes(body.move) ? body.move as ShotMove : undefined
    const video = typeof body.video === 'boolean' ? body.video : undefined
    const redo = typeof body.redo === 'string' ? body.redo : undefined
    if (picture !== undefined && !picture) return bad('Describe what the picture shows.')

    const clear: Partial<Shot> = {}
    const changed = (a: unknown, b: unknown) => a !== undefined && a !== b
    const newVoice = changed(line, s.line) || redo === 'voice' || redo === 'all'
    const newPicture = changed(picture, s.picture) || redo === 'picture' || redo === 'all'
    // A 3D scene's camera is part of the scene, so a new camera move is a new scene too.
    const threeD = motionBy(f.brief, { video: video ?? s.video }) === '3d'
    const newMotion = newPicture || changed(action, s.action) || changed(video, s.video) || redo === 'motion' || (threeD && changed(move, s.move))
    if (newVoice) Object.assign(clear, { voice: undefined, voiceJob: undefined, voiceSeconds: undefined })
    // A 3D shot's picture is a frame of its render: it goes with the motion, so a still never shows the old scene.
    const posterOnly = !!s.keyframe && s.keyframe.includes('/scenes/') && !s.keyframeJob
    if (newPicture || (posterOnly && newMotion)) Object.assign(clear, { keyframe: undefined, keyframeJob: undefined })
    if (newMotion || newVoice) Object.assign(clear, { clip: undefined, clipJob: undefined })
    const rerender = newVoice || newPicture || newMotion || changed(move, s.move)
    if (rerender) Object.assign(clear, { segment: undefined, sound: undefined, frames: undefined, status: 'pending', tries: 0, error: undefined, step: undefined })
    // Asking again for a 3D shot's picture or motion means a new scene, not the saved script rendered again.
    const newTake = threeD && (redo === 'picture' || redo === 'motion' || redo === 'all')
    const next = patchShot(id, shotId, x => ({
      ...clear, ...(newTake ? { take: (x.take ?? 0) + 1 } : {}),
      ...(line !== undefined ? { line } : {}), ...(picture !== undefined ? { picture } : {}), ...(action !== undefined ? { action } : {}),
      ...(move ? { move } : {}), ...(video !== undefined ? { video } : {}),
    }))
    if (rerender) {
      note(id, `Changed shot ${s.order + 1}${redo ? ` (redo ${redo})` : ''}.`)
      reopen(id, f.status, shots.length)
    }
    return Response.json(next ? publicShot(next) : null)
  } catch (e) { return fail(e) }
}

/** A film past its plan goes back to making so the change is built in; a plan under review stays there. */
function reopen(id: string, status: string, total: number) {
  if (status === 'review') return
  const done = getShots(id).filter(s => s.status === 'ready').length
  patchFilm(id, f => ({ status: 'making', paused: f.status === 'making' ? f.paused : false, error: undefined, stage: 'Remaking changed shots', progress: { done, total } }))
  kick(id)
}
