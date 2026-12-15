import { fail } from '@/lib/server/http'
import { orBalance } from '@/lib/server/openrouter'

/** What's left to spend on connected services that say (OpenRouter today). `?fresh=1` skips the 30-second cache. */
export async function GET(request: Request) {
  try {
    const fresh = new URL(request.url).searchParams.has('fresh')
    return Response.json({ openrouter: await orBalance({ fresh }) })
  } catch (error) {
    return fail(error)
  }
}
