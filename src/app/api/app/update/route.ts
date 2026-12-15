import { bad, fail } from '@/lib/server/http'
import { saveSettings } from '@/lib/server/store'
import { checkForUpdate, goBack, prepareUpdate, restartForUpdate, updateStatus } from '@/lib/server/update'

/** Kinomend's own update: where it stands. ?fresh=1 asks for the newest release now. */
export async function GET(request: Request) {
  try { return Response.json(await (new URL(request.url).searchParams.has('fresh') ? checkForUpdate(true) : updateStatus())) } catch (e) { return fail(e) }
}

/**
 * POST { action }: "prepare" gets the newest release ready in the background, "restart" lets a ready update
 * take over, "back" returns to the previous version, and "auto" with { on } turns background updates on or off.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { action?: unknown; on?: unknown } | null
  try {
    switch (body?.action) {
      case 'prepare': return Response.json(await prepareUpdate())
      case 'restart': await restartForUpdate(); return Response.json({ ok: true })
      case 'back': await goBack(); return Response.json({ ok: true })
      case 'auto':
        if (typeof body.on !== 'boolean') return bad('Send { on: true } or { on: false }.')
        await saveSettings({ appAutoUpdate: body.on })
        return Response.json(await updateStatus())
      default: return bad('Send an action: prepare, restart, back or auto.')
    }
  } catch (e) { return fail(e, 409) }
}
