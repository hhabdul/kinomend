import { bad, fail } from '@/lib/server/http'
import { stepHistory } from '@/lib/server/projects'

/** POST { step: "undo" | "redo", expect?: <the step's "at"> }. Answers with the project and the label of what was undone. */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/history'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { step?: unknown; expect?: unknown } | null
  if (body?.step !== 'undo' && body?.step !== 'redo') return bad('Send { step: "undo" } or { step: "redo" }.')
  try {
    return Response.json(await stepHistory(id, body.step, typeof body.expect === 'number' ? body.expect : undefined))
  } catch (e) {
    const v = (e as { view?: unknown }).view
    if (v) return Response.json({ error: (e as Error).message, view: v }, { status: 409 })
    return fail(e)
  }
}
