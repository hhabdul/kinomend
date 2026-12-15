import { bad, fail } from '@/lib/server/http'
import { cutout } from '@/lib/server/finish'

/** POST { url: "/api/media/…" } → the dish cut out of that library photo, as a transparent PNG. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { url?: unknown } | null
  if (typeof body?.url !== 'string' || !body.url) return bad('Choose a photo first.')
  try {
    return Response.json(await cutout(body.url))
  } catch (error) {
    return fail(error)
  }
}
