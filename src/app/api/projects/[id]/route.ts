import { bad, fail } from '@/lib/server/http'
import { deleteProject, getProject, setTrashed } from '@/lib/server/projects'
import { resumeTakes } from '@/lib/server/redo'

export async function GET(_: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  try {
    const v = await getProject(id)
    // Takes still being made when the server last stopped carry on.
    void resumeTakes(id)
    return Response.json(v)
  } catch (e) { return fail(e) }
}

/** PATCH { trashed: boolean } moves a project to the trash or back. */
export async function PATCH(request: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { trashed?: unknown } | null
  if (typeof body?.trashed !== 'boolean') return bad('Send { trashed: true } or { trashed: false }.')
  try { await setTrashed(id, body.trashed); return Response.json(await getProject(id)) } catch (e) { return fail(e) }
}

/** Deletes a project for good (it must be in the trash first). The videos it used stay in the library. */
export async function DELETE(_: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  const { id } = await ctx.params
  try { await deleteProject(id); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
