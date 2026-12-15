import { fail } from '@/lib/server/http'
import { getProject } from '@/lib/server/projects'
import { check, stopTake } from '@/lib/server/redo'

/** POST { action: "stop" } stops a take still being made; { action: "check" } looks at its seams again (free). */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/takes/[takeId]'>) {
  const { id, takeId } = await ctx.params
  const b = (await request.json().catch(() => null)) as { action?: unknown } | null
  try {
    if (b?.action === 'stop') return Response.json(await stopTake(id, takeId))
    if (b?.action === 'check') { void check(id, takeId); return Response.json(await getProject(id)) }
    return Response.json({ error: 'Say what to do: stop or check.' }, { status: 400 })
  } catch (e) { return fail(e) }
}
