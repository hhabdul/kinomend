import { changeCollection, deleteCollection } from '@/lib/server/collections'
import { fail } from '@/lib/server/http'

/** PATCH { name?, add?: ids, remove?: ids } renames a collection or changes what's in it. */
export async function PATCH(request: Request, ctx: RouteContext<'/api/collections/[id]'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { name?: unknown; add?: unknown; remove?: unknown } | null
  try { return Response.json(await changeCollection(id, body ?? {})) } catch (e) { return fail(e) }
}

/** Deletes the collection only; the creations in it stay in the library. */
export async function DELETE(_req: Request, ctx: RouteContext<'/api/collections/[id]'>) {
  const { id } = await ctx.params
  try { await deleteCollection(id); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
