import { listChats, send } from '@/lib/server/codex/chat'
import { bad, fail } from '@/lib/server/http'
import type { AssistantId } from '@/lib/types'

const ASSISTANTS = new Set<AssistantId>(['chatgpt', 'claude', 'gemini', 'copilot', 'grok'])

export const dynamic = 'force-dynamic'

export async function GET() {
  try { return Response.json(await listChats()) } catch (e) { return fail(e) }
}

/** Starts a new Director chat with its first message. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; images?: unknown; context?: unknown; model?: unknown; effort?: unknown; assistant?: unknown } | null
  if (!body || typeof body.text !== 'string') return bad('Write a message first.')
  try {
    return Response.json(await send(null, {
      text: body.text, images: Array.isArray(body.images) ? body.images.filter((x): x is string => typeof x === 'string') : [],
      context: typeof body.context === 'string' ? body.context : undefined,
      model: typeof body.model === 'string' && /^[\w.:-]{0,80}$/.test(body.model) && !body.model.startsWith('-') ? body.model : undefined,
      effort: typeof body.effort === 'string' ? body.effort : undefined,
      assistant: ASSISTANTS.has(body.assistant as AssistantId) ? body.assistant as AssistantId : undefined,
    }))
  } catch (e) { return fail(e) }
}
