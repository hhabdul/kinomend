import { fail } from '@/lib/server/http'
import { discoverModels } from '@/lib/server/custom'

/** The models the provider lists itself, with a guess at what each one makes. */
export async function GET(_: Request, ctx: RouteContext<'/api/providers/[id]/models'>) {
  const { id } = await ctx.params
  try { return Response.json({ models: await discoverModels(id) }) } catch (e) { return fail(e) }
}
