import { bad, fail } from '@/lib/server/http'
import { makeBeat } from '@/lib/server/audio'

/** Saves a beat from the music maker to the library: { spec, seconds } → { job, ref }. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { spec?: unknown; seconds?: unknown } | null
  if (!body?.spec) return bad('Send the music maker’s settings as "spec".')
  try {
    const job = await makeBeat(body.spec, Number(body.seconds), request.signal)
    return Response.json({ job, ref: `job:${job.id}#1` })
  } catch (error) {
    return fail(error)
  }
}
