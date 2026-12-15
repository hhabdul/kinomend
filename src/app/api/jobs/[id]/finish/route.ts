import { cleanSettings } from '@/lib/finish'
import { finishVideo } from '@/lib/server/finish'
import { bad, fail } from '@/lib/server/http'
import { getJob } from '@/lib/server/store'

const MAX_TEXT_PNG = 30 * 1024 * 1024

/**
 * Finishes one of a job's videos: POST { index, settings, textPng? }. settings.lock puts the real dish
 * back on top; textPng is the name and price, drawn by the browser at the video's exact size.
 * Returns the new library item.
 */
export async function POST(request: Request, ctx: RouteContext<'/api/jobs/[id]/finish'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { index?: unknown; settings?: unknown; textPng?: unknown } | null
  const job = await getJob(id)
  if (!job) return bad('That creation no longer exists.', 404)
  const settings = cleanSettings(body?.settings)
  let png: Buffer | null = null
  if (settings.text) {
    const m = typeof body?.textPng === 'string' ? body.textPng.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/) : null
    if (!m) return bad('The text layer is missing. Try again.')
    png = Buffer.from(m[1], 'base64')
    if (png.length > MAX_TEXT_PNG || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return bad('The text layer isn’t a valid image. Try again.')
  }
  try {
    return Response.json(await finishVideo(job, Number(body?.index ?? 0) || 0, settings, png))
  } catch (error) {
    return fail(error)
  }
}
