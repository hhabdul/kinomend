import { fail } from '@/lib/server/http'
import { quote } from '@/lib/server/redo'

/**
 * POST { clipId, from?, to? } (timeline seconds; not needed for a clip that already has takes):
 * the ways to redo those seconds, what each would replace, and what each costs. Nothing is spent.
 */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/redo'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { clipId?: unknown; from?: unknown; to?: unknown } | null
  if (typeof body?.clipId !== 'string') return Response.json({ error: 'Choose a clip first.' }, { status: 400 })
  try {
    return Response.json(await quote(id, { clipId: body.clipId, from: num(body.from), to: num(body.to) }))
  } catch (e) { return fail(e) }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
