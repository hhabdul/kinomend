import { bad, fail } from '@/lib/server/http'
import { macSetup } from '@/lib/server/setup/status'
import { studioMaking, updateTool } from '@/lib/server/setup/tools'
import { saveSettings } from '@/lib/server/store'

/** What this computer has for Kinomend: the version, its tools and their updates, and how to connect an AI. ?fresh=1 checks again now. */
export async function GET(request: Request) {
  try { return Response.json(await macSetup(new URL(request.url).searchParams.has('fresh'))) } catch (e) { return fail(e) }
}

/** POST { action: "update", tool: "blender" | "ffmpeg" } updates a tool; { action: "autoUpdate", on } turns automatic updates on or off. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { action?: unknown; tool?: unknown; on?: unknown } | null
  try {
    if (body?.action === 'update') {
      if (body.tool !== 'blender' && body.tool !== 'ffmpeg') return bad('Send tool: blender or ffmpeg.')
      if (await studioMaking()) return bad('Something is being made. Update when it finishes, so it isn’t interrupted.', 409)
      updateTool(body.tool)
    } else if (body?.action === 'autoUpdate') {
      if (typeof body.on !== 'boolean') return bad('Send { on: true } or { on: false }.')
      await saveSettings({ toolsAutoUpdate: body.on })
    } else return bad('Send an action: update or autoUpdate.')
    return Response.json(await macSetup())
  } catch (e) { return fail(e, 409) }
}
