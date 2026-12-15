import { bad, fail } from '@/lib/server/http'
import { publicShot } from '@/lib/server/motion/api'
import { getShot } from '@/lib/server/motion/db'
import { isShotId, kick, removeShot, retry, stop } from '@/lib/server/motion/engine'

type Ctx = RouteContext<'/api/motion/[id]'>
const gone = () => bad('That shot isn’t here any more.', 404)

/** One action shot with its drawings. Also picks the shot's work back up if it should be running and isn't. */
export async function GET(_: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const s = isShotId(id) ? getShot(id) : null
    if (!s) return gone()
    kick(id)
    return Response.json(await publicShot(s))
  } catch (e) { return fail(e) }
}

/** PATCH { action: "stop" | "retry" }. */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const s = isShotId(id) ? getShot(id) : null
    if (!s) return gone()
    let body: { action?: unknown } | null
    try { body = await request.json() } catch { return bad('That request wasn’t valid JSON.') }
    if (body?.action === 'stop') stop(id)
    else if (body?.action === 'retry') {
      if (s.status === 'done') return bad('This shot is finished. Make a new one to change it.', 409)
      retry(id)
    } else return bad('Unknown action. Use "stop" or "retry".')
    const now = getShot(id)
    return now ? Response.json(await publicShot(now)) : gone()
  } catch (e) { return fail(e) }
}

/** Deletes a shot and its working files. Its finished video stays in the library. */
export async function DELETE(_: Request, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    if (!isShotId(id) || !getShot(id)) return gone()
    await removeShot(id)
    return Response.json({ ok: true })
  } catch (e) { return fail(e) }
}
