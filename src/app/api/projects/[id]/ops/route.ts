import { fail } from '@/lib/server/http'
import { editProject, opsFromWire } from '@/lib/server/projects'

/**
 * POST { ops: [...] | op: {...}, baseVersion?, author?: "you" | "claude", label? } applies edits as one
 * undoable step. With baseVersion, a project changed in between answers 409 with the latest { view }.
 */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/ops'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { ops?: unknown; op?: unknown; baseVersion?: unknown; author?: unknown; label?: unknown } | null
  try {
    const ops = await opsFromWire(body?.ops ?? body?.op, id)
    const author = body?.author === 'claude' ? 'claude' : 'you'
    const baseVersion = typeof body?.baseVersion === 'number' ? body.baseVersion : undefined
    const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : undefined
    return Response.json(await editProject(id, ops, { author, baseVersion, label }))
  } catch (e) {
    const v = (e as { view?: unknown }).view
    if (v) return Response.json({ error: (e as Error).message, view: v }, { status: 409 })
    return fail(e)
  }
}
