import { defOf, DEFS, installOrUpdate, login, logout, toolStatus } from '@/lib/server/assistants/tools'
import { busyAssistants } from '@/lib/server/codex/chat'
import { bad, fail } from '@/lib/server/http'
import { saveSettings, getSettings } from '@/lib/server/store'
import type { AssistantId } from '@/lib/types'

/**
 * POST { action }: "install", "update", "login" (opens the maker's sign-in in Terminal), "logout",
 * or "autoUpdate" with { on }. Answers with the assistant's status after the change.
 */
export async function POST(request: Request, ctx: RouteContext<'/api/assistants/[id]'>) {
  const { id } = await ctx.params
  const def = DEFS.find(d => d.id === id)
  if (!def) return bad('Unknown assistant.', 404)
  const body = (await request.json().catch(() => null)) as { action?: unknown; on?: unknown } | null
  try {
    switch (body?.action) {
      case 'install': installOrUpdate(def.id, 'install'); break
      case 'update':
        if (busyAssistants().has(def.id)) return bad(`${def.name} is answering in the Director. Update when it’s done.`, 409)
        installOrUpdate(def.id, 'update'); break
      case 'login': login(def.id); break
      case 'logout': await logout(def.id); break
      case 'autoUpdate': {
        if (typeof body.on !== 'boolean') return bad('Send { on: true } or { on: false }.')
        const current = (await getSettings()).assistantAutoUpdate ?? {}
        await saveSettings({ assistantAutoUpdate: { ...current, [def.id]: body.on } as Partial<Record<AssistantId, boolean>> })
        break
      }
      default: return bad('Send an action: install, update, login, logout or autoUpdate.')
    }
    return Response.json(await toolStatus(defOf(def.id)!, { fresh: body.action === 'logout' }))
  } catch (e) { return fail(e) }
}
