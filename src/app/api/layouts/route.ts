import { fail } from '@/lib/server/http'
import { listLayouts, saveLayout } from '@/lib/server/brand'

/** Your own layouts, newest first. */
export async function GET() {
  return Response.json(await listLayouts())
}

/** POST { name, boxes: [{ x, y, w, h } as fractions of the frame] } saves a layout. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { name?: unknown; boxes?: unknown } | null
  try { return Response.json(await saveLayout(typeof body?.name === 'string' ? body.name : '', body?.boxes)) } catch (e) { return fail(e) }
}
