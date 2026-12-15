import { bad, fail } from '@/lib/server/http'
import { LED_SIZES, ledExport, type LedFit, type LedSize } from '@/lib/server/led'
import { getJob } from '@/lib/server/store'

/** LED-safe copy of one of a job's videos: POST { index, size: "3840x1160" | "2080x624", fit: "fill" | "fit" }. */
export async function POST(request: Request, ctx: RouteContext<'/api/jobs/[id]/led'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { index?: number; size?: string; fit?: string } | null
  const job = await getJob(id)
  if (!job) return bad('That creation no longer exists.', 404)
  const o = job.outputs[Number(body?.index ?? 0)]
  if (!o || o.kind !== 'video') return bad('Only videos can be exported for LED screens.')
  if (!body?.size || !(body.size in LED_SIZES)) return bad(`Choose a size: ${Object.keys(LED_SIZES).join(' or ')}.`)
  const fit: LedFit = body.fit === 'fit' ? 'fit' : 'fill'
  try {
    return Response.json(await ledExport(job.id, o.fileName, body.size as LedSize, fit))
  } catch (error) {
    return fail(error)
  }
}
