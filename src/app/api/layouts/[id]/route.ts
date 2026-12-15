import { fail } from '@/lib/server/http'
import { changeLayout, removeLayout } from '@/lib/server/brand'

/** PATCH { name } renames a layout of yours. */
export async function PATCH(request: Request, ctx: RouteContext<'/api/layouts/[id]'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null
  try { return Response.json(await changeLayout(id, { name: typeof body?.name === 'string' ? body.name : undefined })) } catch (e) { return fail(e) }
}

export async function DELETE(_: Request, ctx: RouteContext<'/api/layouts/[id]'>) {
  const { id } = await ctx.params
  try { await removeLayout(id); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
