import { fail } from '@/lib/server/http'
import { removeProvider, saveProvider } from '@/lib/server/custom'

/** PUT { name?, baseUrl?, key?, models? } changes a provider; an empty key keeps the saved one. */
export async function PUT(request: Request, ctx: RouteContext<'/api/providers/[id]'>) {
  const { id } = await ctx.params
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return Response.json({ error: 'Send what to change.' }, { status: 400 })
  try { return Response.json(await saveProvider({ id, name: body.name, kind: body.kind, baseUrl: body.baseUrl, key: body.key, models: body.models })) } catch (e) { return fail(e) }
}

export async function DELETE(_: Request, ctx: RouteContext<'/api/providers/[id]'>) {
  const { id } = await ctx.params
  try { await removeProvider(id); return Response.json({ ok: true }) } catch (e) { return fail(e) }
}
