import { bad, fail } from '@/lib/server/http'
import { cleanRecording } from '@/lib/server/audio'

/** Cleans up a voice recorded in the browser (already uploaded) and keeps it: { url } → { job, ref }. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { url?: unknown } | null
  if (!body?.url) return bad('Send the uploaded recording as "url".')
  try {
    const job = await cleanRecording(body.url, request.signal)
    return Response.json({ job, ref: `job:${job.id}#1` })
  } catch (error) {
    return fail(error)
  }
}
