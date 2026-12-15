import { bad } from '@/lib/server/http'
import { deleteMedia, refreshJob } from '@/lib/server/jobs'
import { getJob, patchJob, removeJobs } from '@/lib/server/store'

export async function GET(_req: Request, ctx: RouteContext<'/api/jobs/[id]'>) {
  const { id } = await ctx.params
  const job = await refreshJob(id)
  return job ? Response.json(job) : bad('That creation no longer exists.', 404)
}

/** Favourite, or move to / restore from the trash (reversible). */
export async function PATCH(request: Request, ctx: RouteContext<'/api/jobs/[id]'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => ({}))) as { favorite?: boolean; trashed?: boolean }
  const patch: Record<string, unknown> = {}
  if (typeof body.favorite === 'boolean') patch.favorite = body.favorite
  if (typeof body.trashed === 'boolean') patch.trashedAt = body.trashed ? Date.now() : undefined
  const job = await patchJob(id, patch)
  return job ? Response.json(job) : bad('That creation no longer exists.', 404)
}

/** Delete for good: only allowed for items already in the trash. */
export async function DELETE(_req: Request, ctx: RouteContext<'/api/jobs/[id]'>) {
  const { id } = await ctx.params
  const job = await getJob(id)
  if (!job) return bad('That creation no longer exists.', 404)
  if (!job.trashedAt) return bad('Move it to the trash first.', 409)
  await deleteMedia(await removeJobs([id]))
  return Response.json({ ok: true })
}
