import { bad } from '@/lib/server/http'
import { listCast, newId, saveCast } from '@/lib/server/store'
import type { CastMember } from '@/lib/types'

/** Saved characters: a name plus reference images, reused across images and videos. */
export async function GET() {
  return Response.json(await listCast())
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { id?: string; name?: string; images?: string[] } | null
  const name = body?.name?.trim()
  const images = (body?.images ?? []).filter(u => typeof u === 'string' && u.startsWith('/api/media/')).slice(0, 8)
  if (!name) return bad('Give the character a name.')
  if (!images.length) return bad('Add at least one reference image.')
  let saved: CastMember | undefined
  await saveCast(cast => {
    const existing = body?.id ? cast.find(c => c.id === body.id) : undefined
    if (existing) { existing.name = name; existing.images = images; saved = existing }
    else { saved = { id: newId('c'), name, images, createdAt: Date.now() }; cast.unshift(saved) }
  })
  return Response.json(saved)
}

export async function DELETE(request: Request) {
  const id = new URL(request.url).searchParams.get('id')
  if (!id) return bad('Missing character id.')
  await saveCast(cast => cast.filter(c => c.id !== id))
  return Response.json({ ok: true })
}
