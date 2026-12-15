import { createCollection, listCollections } from '@/lib/server/collections'
import { fail } from '@/lib/server/http'

/** Every collection, newest first. */
export async function GET() {
  try { return Response.json(await listCollections()) } catch (e) { return fail(e) }
}

/** POST { name, jobIds? } makes a collection. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { name?: unknown; jobIds?: unknown } | null
  try { return Response.json(await createCollection(body?.name, body?.jobIds ?? []), { status: 201 }) } catch (e) { return fail(e) }
}
