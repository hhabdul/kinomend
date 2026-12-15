import { localVoice } from '@/lib/server/films/voice'
import { sceneBlender } from '@/lib/server/films/scene3d'
import { signedIn } from '@/lib/server/codex/account'
import { listFilms, saveFilm, note } from '@/lib/server/films/db'
import { kick, newFilm, resumeAll } from '@/lib/server/films/engine'
import { parseBrief, publicFilm } from '@/lib/server/films/api'
import { writerReady } from '@/lib/server/films/planner'
import { fail } from '@/lib/server/http'
import { planOnly } from '@/lib/server/planOnly'
import { inWords, paidSteps } from '@/lib/films'

/** Every film, newest first, and what this studio can make films with right now. */
export async function GET() {
  try {
    resumeAll()
    const [writer, plan, voice, blender] = await Promise.all([writerReady(), signedIn().catch(() => false), localVoice(), sceneBlender().catch(() => null)])
    return Response.json({ films: listFilms().map(publicFilm), can: { writer, plan, macVoice: voice, blender: !!blender && !('why' in blender), scenes3d: !blender ? 'Couldn’t check Blender just now.' : 'why' in blender ? blender.why : null } })
  } catch (e) { return fail(e) }
}

/** Starts a film from a brief: it plans first and waits for you to approve the plan before making anything. */
export async function POST(request: Request) {
  try {
    const brief = parseBrief(await request.json().catch(() => null))
    const paid = paidSteps(brief)
    if (paid.length && await planOnly()) {
      const words = inWords(paid)
      return Response.json({ error: `${words[0].toUpperCase()}${words.slice(1)} ${paid.length > 1 ? 'are' : 'is'} charged per run, and Kinomend is set to use your plans only. Choose “Included in plan”, the computer’s narrator and no composed music, or change that in Settings.` }, { status: 403 })
    }
    if (!(await writerReady())) return Response.json({ error: await planOnly() ? 'Connect your ChatGPT plan in Settings so the studio can write the film.' : 'Connect your ChatGPT plan or add an OpenRouter or fal key in Settings so the studio can write the film.' }, { status: 400 })
    const film = newFilm(brief)
    saveFilm(film)
    note(film.id, `Started: ${brief.minutes} min ${brief.style} film, ${brief.pay === 'plan' ? 'pictures from your plan' : brief.pay === 'mix' ? 'smart mix' : 'full video'}, budget $${brief.budget}.`)
    kick(film.id)
    return Response.json(publicFilm(film), { status: 201 })
  } catch (e) { return fail(e) }
}
