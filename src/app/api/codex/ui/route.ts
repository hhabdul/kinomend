import { events, sendUi } from '@/lib/server/codex/chat'
import { bad } from '@/lib/server/http'
import type { Mode, UiCommand } from '@/lib/types'
import { STUDIO_PATH } from '@/lib/studio-paths'

const MODES = new Set<Mode>(['image', 'video', 'edit', 'audio'])
const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : undefined)

/** Rebuilds the command from known fields only, so nothing unexpected reaches the window. */
function clean(c: Record<string, unknown>): UiCommand | null {
  switch (c.type) {
    case 'navigate': { const path = str(c.path, 64); return path && STUDIO_PATH.test(path) ? { type: 'navigate', path } : null }
    case 'open': { const jobId = str(c.jobId, 64); return jobId && /^(j\w+|motion-a[a-z0-9]{6,40})$/.test(jobId) ? { type: 'open', jobId } : null }
    case 'editor': { const projectId = str(c.projectId, 64); return projectId && /^p\w+$/.test(projectId) ? { type: 'editor', projectId } : null }
    case 'toast': { const text = typeof c.text === 'string' ? c.text.trim().slice(0, 240) : ''; return text ? { type: 'toast', text } : null }
    case 'prefill': {
      if (!MODES.has(c.mode as Mode)) return null
      const media = Array.isArray(c.media) ? c.media.filter((u): u is string => typeof u === 'string' && (u.startsWith('/api/media/') || /^https:\/\//.test(u))).slice(0, 8) : undefined
      return { type: 'prefill', mode: c.mode as Mode, endpoint: str(c.endpoint, 200), prompt: str(c.prompt, 8000), media }
    }
    default: return null
  }
}

/** The Director (through the MCP server) asks the open studio window to show something. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const c = body && typeof body === 'object' ? clean(body) : null
  if (!c) return bad('Not a studio command.')
  // Said plainly, so the Director tells the person instead of believing the window changed.
  if (!events.listenerCount('ui')) return Response.json({ error: 'No studio window is open to show this. Open Kinomend in the browser and try again.' }, { status: 409 })
  sendUi(c)
  return Response.json({ ok: true })
}
