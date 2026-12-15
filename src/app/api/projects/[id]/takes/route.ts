import { fail } from '@/lib/server/http'
import { makeTake } from '@/lib/server/redo'

/**
 * POST { clipId, from?, to?, engine, endpoint?, resolution?, change?, author?, maxCost? } starts a paid take of
 * those seconds (timeline seconds). The cost comes from POST …/redo first; with endpoint, it runs on the service quoted
 * or not at all, and with maxCost, a take that would cost more isn't started. The daily limit in Settings applies.
 */
export async function POST(request: Request, ctx: RouteContext<'/api/projects/[id]/takes'>) {
  const { id } = await ctx.params
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (typeof b?.clipId !== 'string' || typeof b.engine !== 'string') return Response.json({ error: 'Choose a clip and how to redo it.' }, { status: 400 })
  try {
    return Response.json(await makeTake(id, {
      clipId: b.clipId, engine: b.engine, from: num(b.from), to: num(b.to),
      resolution: typeof b.resolution === 'string' ? b.resolution : undefined,
      change: typeof b.change === 'string' ? b.change : undefined,
      endpoint: typeof b.endpoint === 'string' ? b.endpoint : undefined,
      author: b.author === 'claude' ? 'claude' : 'you',
      maxCost: num(b.maxCost),
    }))
  } catch (e) {
    const q = (e as { quote?: unknown }).quote
    if (q) return Response.json({ error: (e as Error).message, quote: q }, { status: (e as { status?: number }).status ?? 402 })
    return fail(e)
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
