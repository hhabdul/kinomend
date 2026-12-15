import { bad, fail } from '@/lib/server/http'
import { blenderSetup, installBlender, testBlender } from '@/lib/server/setup/blender'

/** Blender on this computer: found, installing, and the last test render. ?fresh=1 looks again now. */
export async function GET(request: Request) {
  try {
    return Response.json(await blenderSetup(new URL(request.url).searchParams.has('fresh')))
  } catch (e) { return fail(e) }
}

/** POST { action: "install" } installs Blender (Homebrew on a Mac, blender.org elsewhere); { action: "test" } runs a tiny test render. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { action?: unknown } | null
  try {
    if (body?.action === 'install') { installBlender(); return Response.json(await blenderSetup()) }
    if (body?.action === 'test') { await testBlender(); return Response.json(await blenderSetup()) }
    return bad('Send an action: install or test.')
  } catch (e) { return fail(e, 409) }
}
