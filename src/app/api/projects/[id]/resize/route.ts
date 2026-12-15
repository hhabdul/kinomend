import { fail } from '@/lib/server/http'
import { resizedCopy } from '@/lib/server/projects'

/** POST { width, height, name? } makes a copy of the project laid out for another size, and returns it. */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/resize'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { width?: unknown; height?: unknown; name?: unknown } | null
  const w = Number(body?.width)
  const h = Number(body?.height)
  try {
    if (!(w >= 64 && h >= 64)) throw Object.assign(new Error('Choose a width and height of at least 64 pixels.'), { status: 400 })
    return Response.json(await resizedCopy(id, w, h, typeof body?.name === 'string' ? body.name : undefined))
  } catch (e) { return fail(e) }
}
