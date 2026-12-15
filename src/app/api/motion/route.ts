import { signedIn } from '@/lib/server/codex/account'
import { bad, fail } from '@/lib/server/http'
import { checkBriefMedia, jobIndex, parseActionBrief, publicShot, titleFor } from '@/lib/server/motion/api'
import { blenderStatus } from '@/lib/server/motion/blender'
import { listShots } from '@/lib/server/motion/db'
import { newShot, resumeAll } from '@/lib/server/motion/engine'
import type { MotionAbilities } from '@/lib/motion'

/** Every action shot, newest first, and what this computer can make them with right now. */
export async function GET() {
  try {
    resumeAll()
    const [blender, plan] = await Promise.all([
      blenderStatus(),
      signedIn().then(v => ({ v }), (e: Error) => ({ v: 'unknown' as const, why: e.message })),
    ])
    const can: MotionAbilities = {
      blender: blender.info ? { found: true, version: blender.info.version } : { found: false, reason: blender.reason },
      plan: plan.v, ...('why' in plan ? { planError: 'Couldn’t check your ChatGPT plan just now.' } : {}),
    }
    if ('why' in plan) console.warn('[motion] plan check failed:', plan.why)
    const jobs = await jobIndex()
    return Response.json({ shots: await Promise.all(listShots().map(s => publicShot(s, jobs))), can })
  } catch (e) { return fail(e) }
}

/** Starts an action shot. Every picture is made on the ChatGPT plan, so it needs the plan connected. */
export async function POST(request: Request) {
  try {
    let raw: unknown
    try { raw = await request.json() } catch { return bad('That request wasn’t valid JSON.') }
    const brief = parseActionBrief(raw)
    await checkBriefMedia(brief)
    let plan: boolean
    try { plan = await signedIn() } catch (e) {
      console.warn('[motion] plan check failed:', e)
      return bad('Couldn’t check your ChatGPT plan just now. Try again in a moment.', 503)
    }
    if (!plan) return bad('Action shots are drawn on your ChatGPT plan. Connect ChatGPT in Settings first.', 409)
    if (brief.poseGuides === 'blender') {
      const b = await blenderStatus()
      if (!b.info) return bad(`${b.reason} Install Blender 3.6 or newer, or ${brief.drawnBy === 'blender' || brief.drawnBy === 'redraw' ? 'choose ChatGPT under Drawn by' : 'turn pose guides off'}.`, 409)
    }
    const shot = newShot(brief, titleFor(brief))
    return Response.json(await publicShot(shot), { status: 201 })
  } catch (e) { return fail(e) }
}
