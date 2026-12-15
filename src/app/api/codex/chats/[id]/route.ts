import { getChat, interrupt, removeChat, send } from '@/lib/server/codex/chat'
import { bad, fail } from '@/lib/server/http'

export const dynamic = 'force-dynamic'
type Ctx = { params: Promise<{ id: string }> }

export async function GET(_: Request, { params }: Ctx) {
  const chat = await getChat((await params).id)
  return chat ? Response.json(chat) : bad('That chat no longer exists.', 404)
}

/** Sends the next message in this chat. */
export async function POST(request: Request, { params }: Ctx) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; images?: unknown; context?: unknown; model?: unknown; effort?: unknown } | null
  if (!body || typeof body.text !== 'string') return bad('Write a message first.')
  try {
    return Response.json(await send((await params).id, {
      text: body.text, images: Array.isArray(body.images) ? body.images.filter((x): x is string => typeof x === 'string') : [],
      context: typeof body.context === 'string' ? body.context : undefined,
      model: typeof body.model === 'string' ? body.model : undefined, effort: typeof body.effort === 'string' ? body.effort : undefined,
    }))
  } catch (e) { return fail(e) }
}

/** ?stop stops the reply in progress; otherwise the chat is deleted. */
export async function DELETE(request: Request, { params }: Ctx) {
  const id = (await params).id
  try {
    if (new URL(request.url).searchParams.has('stop')) await interrupt(id)
    else await removeChat(id)
    return Response.json({ ok: true })
  } catch (e) { return fail(e) }
}
