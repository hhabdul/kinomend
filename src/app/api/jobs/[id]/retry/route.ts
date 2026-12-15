import { canRetry } from '@/lib/library/sets'
import { retryJob } from '@/lib/server/generate'
import { bad, fail } from '@/lib/server/http'
import { patchJob } from '@/lib/server/store'

/**
 * Sends a run that didn't finish again, as it was. The new run takes its place: the old one moves to the trash first,
 * in one step with the check, so a second press (or another window) can't send it, and pay for it, twice.
 */
export async function POST(_req: Request, ctx: RouteContext<'/api/jobs/[id]/retry'>) {
  const { id } = await ctx.params
  const at = Date.now()
  const job = await patchJob(id, { trashedAt: at }, j => !j.trashedAt && canRetry(j))
  if (!job) return bad('That creation no longer exists.', 404)
  if (job.trashedAt !== at) return bad('This one was already tried again, or can’t be.', 409)
  try {
    return Response.json(await retryJob(job))
  } catch (e) {
    await patchJob(id, { trashedAt: undefined }).catch(err => console.error('[retry] couldn’t put the job back', id, err))
    return fail(e)
  }
}
