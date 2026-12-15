import { DEFS, autoUpdate, toolStatus } from '@/lib/server/assistants/tools'
import { busyAssistants } from '@/lib/server/codex/chat'
import { fail } from '@/lib/server/http'

export const dynamic = 'force-dynamic'

/** Claude, Gemini, Copilot and Grok Build: installed, version, newest version, signed in. (ChatGPT is /api/codex/status.) */
export async function GET(request: Request) {
  try {
    const fresh = new URL(request.url).searchParams.has('fresh')
    const assistants = await Promise.all(DEFS.map(d => toolStatus(d, { fresh })))
    const busy = busyAssistants()
    void autoUpdate(id => !busy.has(id)).catch(e => console.error('[assistants] auto-update', e))
    return Response.json({ assistants })
  } catch (e) { return fail(e) }
}
