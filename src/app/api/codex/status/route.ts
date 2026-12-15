import { status } from '@/lib/server/codex/account'
import { fail } from '@/lib/server/http'

export const dynamic = 'force-dynamic'

/** Everything about the ChatGPT connection: installed, version, signed in, plan, usage, models. */
export async function GET(request: Request) {
  try { return Response.json(await status({ fresh: new URL(request.url).searchParams.has('fresh') })) } catch (e) { return fail(e) }
}
