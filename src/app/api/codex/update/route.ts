import { status, update } from '@/lib/server/codex/account'
import { fail } from '@/lib/server/http'

/** Installs Codex when it's missing, or updates it to the newest version. */
export async function POST() {
  try { await update(); return Response.json(await status({ fresh: true })) } catch (e) { return fail(e) }
}
