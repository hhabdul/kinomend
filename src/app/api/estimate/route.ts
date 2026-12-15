import { estimateFor } from '@/lib/server/estimate'
import { bad, fail, isEndpointId } from '@/lib/server/http'

/** POST { endpoint, input } → { usd } (null when the price can't be estimated). */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { endpoint?: string; input?: Record<string, unknown> } | null
  if (!isEndpointId(body?.endpoint)) return bad('Missing or invalid model id.')
  try {
    return Response.json({ usd: await estimateFor(body.endpoint, body.input ?? {}) })
  } catch (error) {
    return fail(error)
  }
}
