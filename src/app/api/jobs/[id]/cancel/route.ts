import { cancel } from '@/lib/server/providers'
import { bad } from '@/lib/server/http'
import { getJob, patchJob } from '@/lib/server/store'

export async function POST(_req: Request, ctx: RouteContext<'/api/jobs/[id]/cancel'>) {
  const { id } = await ctx.params
  const job = await getJob(id)
  if (!job) return bad('That creation no longer exists.', 404)
  if (job.status !== 'queued' && job.status !== 'running') return Response.json(job)
  await cancel(job)
  return Response.json(await patchJob(id, { status: 'canceled', finishedAt: Date.now() }, j => j.status === 'queued' || j.status === 'running'))
}
