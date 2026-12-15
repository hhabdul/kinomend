import { isSoundEffect } from '@/lib/audio/synth'
import { bad, fail } from '@/lib/server/http'
import { makeEffect } from '@/lib/server/audio'

/** Saves one of the ready sound effects to the library: { effect } → { job, ref }. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { effect?: unknown } | null
  if (!isSoundEffect(body?.effect)) return bad('Choose a sound effect.')
  try {
    const job = await makeEffect(body.effect, request.signal)
    return Response.json({ job, ref: `job:${job.id}#1` })
  } catch (error) {
    return fail(error)
  }
}
