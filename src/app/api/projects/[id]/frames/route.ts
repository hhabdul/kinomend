import { fail } from '@/lib/server/http'
import { canvasFrames } from '@/lib/server/projects'

/** The finished canvas at the given timeline times (?t=1.5,3), as JPEGs in base64: what the export would show. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/frames'>) {
  const { id } = await ctx.params
  const url = new URL(req.url)
  const times = (url.searchParams.get('t') ?? '0').split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0).slice(0, 12)
  const max = Math.max(160, Math.min(1920, Number(url.searchParams.get('max')) || 960))
  try {
    const out = await canvasFrames(id, times.length ? times : [0], max)
    return Response.json(out.map(f => ({ t: f.t, jpeg: f.jpg.toString('base64') })))
  } catch (e) { return fail(e) }
}
